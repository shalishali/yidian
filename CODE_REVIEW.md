# yidian（易店复刻版）代码审查报告

> 审查对象：`D:\zaqizaba\yidian\`（pnpm workspace：server = NestJS 10 + TypeORM + better-sqlite3，web = Vue3 + Vite + Element Plus + ECharts）
> 审查方式：逐文件人工读码（后端 13 模块全部读完）+ `tsc --noEmit` + 对运行中实例(127.0.0.1:3001)做只读冒烟测试
> 审查日期：2026-11-15

---

## 〇、总评

**整体质量：良好，可作为可用的本地系统跑起来。** 需求覆盖对照开发包 P0 清单全部落地，分层清晰、包络/鉴权头/路由命名与原型一致、模拟边界标注诚实；`tsc --noEmit` 0 错误；运行实例冒烟全部通过。存在 **1 个必现业务逻辑错误（黑名单落穿）**、**1 个并发一致性隐患（取卡非原子）**、**1 个真实攻击面（上传无白名单）**，以及一批「字段存了但引擎不执行」的功能缺口。上线接真闲鱼前应先修高危项。

---

## 一、高危问题（应尽快修）

### H1. 黑名单买家在默认配置下照常发货 🐞 必现逻辑错误
- 位置：`server/src/modules/engine.module.ts:86`
- 代码：`if (bl && (bl.autoClose || shield.auto_close_order))` —— 判定的是**「要不要关单」**，而不是**「要不要拦截」**。
- 后果：买家命中黑名单，但该记录 `autoClose=0` 且全局 `shield.auto_close_order=0`（均为默认值）时，代码**落穿继续走正常发货流程**，把卡密/网盘发给被拉黑的买家。黑名单形同虚设。
- 修复（一句话）：命中黑名单一律不发货；`autoClose`/`shield` 只决定「拦截后是否顺带关单」：
  ```ts
  if (bl) {
    if (bl.autoClose || shield.auto_close_order) { order.orderStatus = 4; await save; }
    await orderLog(orderId, '黑名单拦截', true, '未发货');
    return { ok: false, reason: '买家命中黑名单' };
  }
  ```

### H2. `takeCards` 并非原子扣减，并发可重复分卡 / README 与实现不符
- 位置：`server/src/modules/cdk.module.ts:159-169`
- 现状：`find({ status:0, take:num })` 取出后逐张 `await save()`。两次 `save` 之间存在 await 让出点，两个并发 `ship()`（如 WS 事件重投递、手动+自动同时触发）会 `find` 到**同一批 status=0 的卡**，造成一卡两发。
- 附带：`server/src/modules/engine.module.ts:72` `ship()` 的 `orderStatus===1` 检查也在取卡**之前**，同样不防并发重入；崩溃窗口（卡已标 used、订单未置 2）会导致卡密挂在订单上但未发货，无自动恢复。
- 修复：
  - 取卡改为条件更新并校验影响行数（better-sqlite3 同步事务内天然安全）：
    `UPDATE cdk_card SET status=1, usedOrderId=?, usedAt=? WHERE id IN (...) AND status=0`，affected != num 则回滚；
  - 订单状态原子迁移：`UPDATE xy_order SET orderStatus=2 WHERE orderId=? AND orderStatus=1`，affected=0 视为已处理（幂等）。

### H3. 素材上传无类型/大小白名单 → 同源存储型 XSS 可偷 JWT 🔓
- 位置：`server/src/modules/file.module.ts:65-76`
- 现状：任意扩展名、任意大小直接落盘 `uploads/` 并被 `main.ts:12` 静态服务到**与后台 API 同源**。上传一个 `.html`（或含脚本的 `.svg`）再访问 `/uploads/xxx.html`，即可在登录管理员浏览器里执行脚本，偷 `localStorage` 的 token（guard 只保护 `/adminapi`，不保护 `/uploads`）。
- 修复：扩展名白名单（jpg/png/webp/gif/mp4…）+ 大小上限 + SVG 消毒或禁传；`Content-Disposition: attachment` 或独立无脚本域名亦可兜底。

---

## 二、功能缺口：字段存了，引擎不执行（对照原型）

这些是「界面/数据库有、执行链路没有」的半实现，接真闲鱼前要补齐：

| # | 功能 | 存在哪 | 缺什么 |
|---|------|--------|--------|
| G1 | **限购** `purchase_limit{quantity,time_limit,auto_close}` | `delivery_config` 有字段、配置页可存 | `engine.ship()` 完全不检查——超量购买照样发货；也不统计买家历史购买量 |
| G2 | 定时发布 `dsfabu_open/dsfabu_time` | product 有字段 | 无调度器，到点不发布 |
| G3 | 自动擦亮 `polishing_open/polishing_time` | 同上 | 无定时任务（手动擦亮=只摸 `updatedAt`） |
| G4 | 待更新自动关单 `close_pending_update`、`auto_close_pending{enabled,minutes}` | 配置可存 | 无执行 |
| G5 | `senior_open/senior_state`（高级功能位） | 字段在 | 未消费（占位可接受） |
| G6 | 卡密卡片 `card_mode`（password_only 等语义） | 存在 | `composeMessage` 只做简化包装，未实现列模式 |
| G7 | 发货声明链接 | 模板可配 | `renderDeclaration` 硬编码 `https://declaration.local/{orderId}.html` 占位（engine.module.ts:50） |
| G8 | 商品采集/草稿、社区、VIP 支付 | 菜单里有(原型)/实体无 | P2 未做（已知，记录在案） |

---

## 三、安全问题（本地工具可容忍，上线必改）

- **S1** `auth.module.ts:81`：`sha256('yidian:'+pwd)` 无盐快哈希（README 已自曝）。→ bcrypt/scrypt。
- **S2** `auth.guard.ts:6`：`JWT_SECRET` 默认 `'yidian-local-dev-secret'`，未设 `YIDIAN_JWT_SECRET` 时任何人可伪造 30 天 token。→ 生产强制 env。
- **S3** 登出无效：`auth.module.ts:160-163` logout 是空操作；`AdminUser.tokenVersion` 字段存在但守卫从不校验 → JWT 30 天内永远有效。→ 守卫校验 tokenVersion，logout 时 +1。
- **S4** 登录无失败次数限制/锁定（验证码 2 分钟一次性这点做得对 ✓）。
- **S5** `product.module.ts:63,66`：`goodsId IN ('...')` 字符串拼接进 SQL。当前 goodsId 自产无害；**接真闲鱼后 goodsId 是外部数据，即成注入面**。→ 参数化。
- **S6** `main.ts:10`：CORS `origin:true + credentials:true` 全开；错误一律 HTTP 200 包络（CRMEB 风格，刻意，但接网关/监控时注意）。
- **S7** ⚠️ 当前运行实例开着 `YIDIAN_TEST_CAPTCHA=1`（验证码接口直接回明文答案，实测可编程登录）。**仅测试用，正式跑务必关掉**。
- **S8** `Shop.cookieJson/tokenJson` 明文落盘（本地单机可接受；多用户/上服务器需加密）。

---

## 四、中等问题（健壮性/一致性）

- **M1** `main.ts:12` 与 `database.module.ts:9` 依赖 `process.cwd()`：`pnpm dev` 正常（cwd=server/）；从仓库根 `node server/dist/main.js` 会在**根目录**新建 `uploads/`、`data/`，读不到原库。→ 用 `__dirname` 相对定位。
- **M2** `engine.goodCommentGift`（engine.module.ts:215）无幂等：重复触发好评事件 = 重复取卡送礼（`orderId+':gift'` 不查重）。
- **M3** `order.manualSend`（order.module.ts:110）补发语义 = **再取一批新卡**并覆盖 `deliveryContent` 快照（第一次发货内容丢失）。前端必须强确认；建议快照改追加历史数组。
- **M4** `refundHandle`（order.module.ts:99）同意退款不回滚商品库存、不处理已发卡密 —— 虚拟发货场景属设计决策，建议至少记 order_log 说明。
- **M5** `saveDelivery`（product.module.ts:234-235 等）部分字段用 `?? ''` 而非 `?? cfg.x`：非全量提交会**清空**原有 wp_txt/cdk_txt/addendum_txt。前端目前全量提交，第三方调用有坑。
- **M6** `shop.unbind`（shop.module.ts:41）删店铺不处理其商品 → 孤儿商品仍挂在已删账号下。
- **M7** `connector.tickets` Map（connector.module.ts:28）无过期清理，缓慢泄漏（模拟层，影响小）。
- **M8** `cdk.deleteType`（cdk.module.ts:60）仅保护「已用」卡密，未用/作废卡密**静默连带删除**——库存误删风险，应二次确认或拒绝。
- **M9** 无全局 ValidationPipe/DTO，所有 `@Body() any`（连 number 字段都靠 `Number()` 兜）。上线前至少给写接口加 class-validator。
- **M10** `rate.module.ts:114` 保存自动评价配置 `adminId` 恒传 0，操作日志归因缺失。

---

## 五、低危 / 提示

- `cdk.types()` 每类型 4 次 count（N+1，量小无碍）；导出 CSV 无引号转义（卡号含逗号会破行）。
- `cdk_card.cardNo` 无 DB 唯一索引（导入按类型去重 ✓，但跨类型可重复）。
- 售罄下架时 `ficti += totalNum` 把真实销量计入「虚拟销量」字段，统计口径注意。
- `statistic.trend` 小时桶按服务器本地时间分组，跨时区部署会偏。
- 根 `package.json` `dev` 脚本用 `&` 并联双进程：cmd 正常，PowerShell 直接跑需注意；无 concurrently（可加）。
- 无任何测试（单测/集成）。typecheck 有 ✓。
- `pnpm-workspace.yaml` + onlyBuiltDependencies 配置正确 ✓；依赖版本均较新 ✓。

---

## 六、实测验证记录（2026-11-15，运行中实例 PID 6052）

| 检查 | 结果 |
|---|---|
| `pnpm --filter server typecheck` | ✅ 0 错误 |
| GET `/adminapi/login/info`（公开） | ✅ 包络正确 |
| GET `/uploads/seed_键盘.svg` | ✅ 200 静态服务正常 |
| GET `/adminapi/product/product/type_header`（伪造 token） | ✅ 401 包络 `{"status":401,"msg":"登录已过期…"}` |
| 编程化登录 admin/123456 | ⚠️ 成功——因 `YIDIAN_TEST_CAPTCHA=1` 回明文答案（见 S7） |
| 商品列表 type=5（已配置）/ type=6（未配置）过滤 | ✅ 返回正确的商品集合 |
| `statistic/order/get_basic` | ✅ `order_count:54, sales_amount:3070, pending_ship:5, refunding:6` |

---

## 七、前端审查结论（web/ 全部 21 页面 + 路由/store/api/layout，与 server 端点逐一交叉验证）

### 高危（功能错误，必现）

- **W1 `web/src/pages/config/Basics.vue:9,13,17,41,45,56` — el-switch 绑数字 1/0 却没设 active-value，开关显示与真实状态完全脱节**：服务端存的是数字（`config.module.ts:36` `{automatic_shipping:1,…}`），el-switch 默认 `activeValue=true`，`1===true` 为 false → 自动发货/自动回复/自动求花、黑名单屏蔽、命中关单、6 个微信通知开关**实际开着却全部显示为关**（engine 实际在发货，用户会误判误操作）。同项目 `Replies.vue:35`、`rate/Config.vue:7` 都正确写了 `:active-value="1"`，此处是遗漏。修复：全部补 `:active-value="1" :inactive-value="0"`。
- **W2 `web/src/pages/message/Replies.vue:133` — 规则"试跑"永远显示"未命中"**：前端判 `d.hit`，但 `POST /home/reply_rule/test`（`message.module.ts:114-116`）返回 `{reply,rule,seekingFlowers}` 无 `hit` 字段（有 `hit` 的是 `/engine/simulate_message`，Devtools 用的才是它）。修复：改判 `d.reply || d.rule`。
- **W3 `web/src/pages/Files.vue:6` — 分类级联字段未映射，按分类筛选文件整个不可用**：el-cascader props 没配 `value:'id', label:'name'`，而接口返回 `{id,name,pid,children}` → 选项空白、选中 undefined。
- **W4 `web/src/pages/shop/List.vue:107` — 扫码绑定重复点击造成 setInterval 泄漏与请求风暴**：`createQr` 不先清旧 timer，孤儿 interval 授权成功后仍每 3 秒发 3 个 GET，永远清不掉。修复：`createQr` 开头先 `stopPoll()`。

### 中等

- `product/List.vue:43` `preview-src-list="row.slider_image"` 缺冒号（传了字符串字面量，图片预览异常；`Edit.vue:22` 写法正确）。
- `product/Edit.vue:166` `dsfabu_time` 用 `toISOString()` 转 UTC 再截断 → **东八区定时发布早 8 小时**入库。
- `product/Edit.vue:194` 类目回显只给单元素路径，el-cascader 需完整路径 `[1,101,1011]`，二/三级类目不回显（数据不丢，显示坏）。
- `cdk/Cards.vue:77-95` exportCsv 不检查响应内容（服务端错误也是 HTTP 200 JSON），出错会把错误 JSON 当 CSV 下载。
- `config/Basics.vue:87-96` 微信通知 Tab 的"保存"按钮无实际分支却报"已保存"假成功（该 Tab 靠开关 change 自动保存）。
- `Replies.vue:101`、`Templates.vue:66` 固定 `limit:50` 无分页 UI，`count` 被丢弃，第 51 条起不可见。
- `Dashboard.vue:112-120` 6 请求 `Promise.all` 无 try/catch，任一失败整页空白。
- `config/Blacklist.vue:89-93` 删除黑名单无确认弹窗。
- `order/List.vue:55` 抽屉首次打开无 loading 指示；"确认收货"端点 `/home/order/confirm/:orderId` 服务端存在但前端没接。
- `api/index.js:20-22` 401 只清 `yd_token` 不清 `yd_menus/yd_user`；`store/auth.js:7-8` `JSON.parse` 无容错，损坏会炸掉整个 store 初始化。
- `shop/List.vue:8,41` 两表格无 v-loading；`:97-102` 串行请求无容错。

### 低危/风格

`cdk/Types.vue:86` 死代码 useRouter；`Dashboard.vue:163-165` resize 不移除/chart 不 dispose、notices 用 index 当 key；`rate/List.vue` 查询参数缩写命名（pg/lt/oid/bn/aid/srs，功能正确可读性差）；`ElMessageBox.prompt` 取消未捕获 rejection（order/List.vue:164、Files.vue:71）；保存按钮普遍无 `:loading` 防重复（product/List 免拼价、cdk/Types、Replies、Templates）；页面级 async 几乎不写局部 catch；`api/index.js:28-32` 网络错误分支近乎死代码；路由仅 /login 有 meta.title；绑定弹窗重开不清残留、reconnect 无确认。

### 完整性结论

路由 18 条路径与页面一一对应，无引用不存在组件；web 调用的约 60 个 API 端点在 server 全部找到且参数匹配，**无空挂按钮、无半成品路由**（唯一假按钮是 Basics tab3 保存）。鉴权链路成立：`router/index.js:43-48` 守卫查 token → `/login`；`Authori-zation` 头服务端双兼容；401 拦截器兜底跳转。真正硬伤就是 W1–W4 四处，全是十行以内小改动。

---

## 八、建议修复顺序

1. **当天**：H1 黑名单落穿（3 行）｜W1 Basics 开关显示脱节（补 active-value）｜W2 试跑判空字段｜W3 级联映射｜W4 timer 泄漏｜S7 关 TEST_CAPTCHA
2. **本周**：H3 上传白名单｜H2 取卡原子化 + 订单状态原子迁移｜S2 生产强制 JWT_SECRET
3. **接真闲鱼前**：G1 限购执行｜G2/G3 调度器（定时发布/擦亮）｜Edit.vue 定时时区 bug｜M1 cwd 问题｜S5 参数化｜S3 logout 生效
4. **持续**：M 系列健壮性、DTO 校验、分页补全、补测试
