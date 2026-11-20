# yidian 第二轮代码审查报告（修复验证 + 新功能实测）

> 审查对象：ZCode 按 CODE_REVIEW.md 修复 + 落地 06 号方案 Part1（网盘直选发货）+ Part2（流水线回写）后的代码。
> 审查方式：全量实读 server 13 模块 + web 子代理复审 + 真实运行实例实测（xy/Ydisks/夸克全在线）。
> 结论先行：**上轮 3 高危 + 4 前端高危全部真修复；网盘→分享→发货→回写全链路真实环境打通；新发现 2 个中危 + 若干低危，无阻断性问题。**

---

## 一、上轮问题修复核对（server 侧全部实读验证）

| 编号 | 问题 | 状态 | 证据 |
|---|---|---|---|
| H1 | 黑名单落穿发货 | ✅ 已修（实测） | engine.module.ts:94-105 命中一律拦截；实测 uid=u_666888 下单 → 订单自动关闭、未发货 |
| H2 | takeCards 非原子 | ✅ 已修（残留见 N2） | cdk.module.ts:169-208 事务内条件 UPDATE，affected≠num 抛 CONCURRENT_TAKE 回滚 |
| H3 | 上传无白名单 | ✅ 已修 | file.module.ts 白名单 9 扩展名 + 10MB + 随机文件名，拒 svg/html |
| S1 | sha256 无盐 | ✅ 已修 | scrypt$salt$hash，旧哈希登录时透明升级（auth.module.ts:147-150） |
| S2 | JWT_SECRET 默认值 | ✅ 已修 | env 优先，否则随机 48 字节落 data/.jwt_secret |
| S3 | logout 不失效 | ✅ 已修（实测） | tokenVersion 递增；库里 tokenVersion=2 说明已实际生效过 |
| S5 | goodsId IN 拼接 | ✅ 已修 | product.module.ts:66-71 参数化 IN (:...ids) |
| S6 | CORS 全开 | ✅ 已修 | main.ts:11-17 仅 localhost/127.0.0.1 任意端口 |
| S7 | TEST_CAPTCHA 常开 | ✅ 已修（实测） | 运行实例 captcha 响应无 text 字段 |
| G1 | 限购不执行 | ✅ 已修（实测） | engine.module.ts:119-144 时间窗参数化查询；实测 1件/24h 第二单自动关闭 |
| G2/G3 | 定时发布/自动擦亮无调度 | ✅ 已修 | tasks.module.ts 30s 调度器，5 类任务全幂等 |
| M1 | cwd 相对路径 | ✅ 已修 | common/paths.ts 以 __dirname 派生 DATA_DIR/UPLOAD_DIR |
| M3 | 补发覆盖快照 | ✅ 已修（实测） | 补发取新卡 + deliveryContent.history 追加（实测 VIPM100006→补发 100008，历史留痕） |
| M4 | 退款处置无记录 | ✅ 已修 | order.module.ts:105-112 记录已发内容处置说明 |
| M5 | 部分保存清空旧值 | ✅ 已修 | saveDelivery keepIf 合并，未提交字段保留 |
| M6 | unbind 留孤儿商品 | ✅ 已修 | shop.module.ts:45-47 店铺商品连带下架 |
| M7 | tickets Map 泄漏 | ✅ 已修 | connector.module.ts:37-38 超 10 分钟清扫 |
| M8 | 删类型连带删卡 | ✅ 已修 | 有任何卡密即拒绝删除 |
| M10 | rate save adminId 恒 0 | ✅ 已修 | 全链路 @Req adminId 传递 |
| 额外 | 登录无失败限制 | ✅ 新增 | 连续失败锁定 10 分钟（auth.module.ts:140-143） |

前端 W1-W4 及中低危逐项核对见子代理报告（摘要：W1-W4 全部真修复；中危 14 项修 9；未修旧账 = Replies/Templates limit:50 无分页、shop/List 无 v-loading、Dashboard onMounted 裸 await、order 抽屉首开无 loading、路由无 title）。

## 二、新功能实测记录（全部真环境，非纸面）

| 能力 | 结果 |
|---|---|
| pan/status | ✅ xyOnline:true + quarkLoggedIn:true |
| pan/files（根/子目录） | ✅ 真实夸克目录树（我的备份/来自：分享） |
| pan/share | ✅ 真实建链成功 https://pan.quark.cn/s/dd1840e637f2（1 天有效期，测试残留可在「我的分享」删） |
| 流水线 webhook | ✅ 错 secret → 真实 HTTP 401（非 200 包络）；对 secret → 商品/发货配置 upsert，executor=ydisks、diskType=1、wp_txt 快照 |
| Mode A 隔离 | ✅ 流水线商品自动发货跳过 + 手动补发拒绝，提示走 xy 控制台 |
| 调度器 | ✅ 30s tick 运行中（engine/tasks_status） |
| 好评送礼幂等 | ✅ 第一次送卡、第二次"已送过不重复" |
| 限购+自动关单 | ✅ 第二单交易关闭未发货 |
| 黑名单拦截 | ✅（须按 uid，见 N1） |
| 手动补发 | ✅ 新卡 + history |
| typecheck | ✅ tsc --noEmit 0 错误 |

## 三、本轮新发现问题

### 中危（建议修）

**N1 黑名单只匹配 buyerUid，按昵称拉黑永不命中** — engine.module.ts:94 `findOne({where:{buyerUid: order.buyerUid}})`；而模拟器 buyer_uid 随机生成（engine.module.ts:360），实测按昵称 u_666888 下单**照常发货**。真实闲鱼数据 uid≠昵称，若运营从订单复制昵称去拉黑同样 miss。修复：匹配 `buyerUid OR nick=buyerNick` 双通道；模拟器 uid 用 buyer_nick 派生保持稳定；订单页提供"一键拉黑"（带 uid）。

**N2 takeCards 在订单 claim 之前——并发双事件仍会烧卡** — ship() 先取卡（标 used）再做订单条件 UPDATE；双事件并发时输家卡已标 used 但订单未更新。修复：把 L204-212 的条件 UPDATE 提到取卡之前（先锁单再扣库存）。

**N3 pan/Index.vue 扫码轮询定时器泄漏（W4 同款复发）** — startLogin 不清旧 pollTimer 即 setInterval，重复点「扫码登录」旧轮询永不清除、双弹窗。修复照抄 shop/List.vue:105 首行 clearInterval。（web 子代理 #1）

### 低危

- **N4** pan/Index.vue:129 未登录误报已登录：`png_b64===undefined` 就当"已登录"，xy 返回异常结构即假成功；只应认 `status==='already'`。
- **N5** pipeline DEFAULT_SECRET 硬编码源码并自动落库（pipeline.module.ts:19）；部署前用 PIPELINE_WEBHOOK_SECRET 换掉。
- **N6** tasks limitClose 概念混淆：purchase_limit.time_limit（限购统计窗口）被复用为"待付款超时关单"窗口，开启限购+auto_close 后**所有**超时未付订单都会被关；UI 需注明或拆独立字段。另 L165 `count += 0` 是无意义行。
- **N7** pan shares 列表：丢 xy {error} 200 响应（空列表无提示）、固定 size=50 无分页、刷新按钮不刷 shares。
- **N8** DeliveryDrawer：①「永久有效」文案硬编码（实际有效期由 expire_days 决定）②网盘目录缓存不失效（二次打开仍旧目录）③关闭高级模式静默提交 custom_form:[] 清空配置。
- **N9** pan/Index 复制无兜底（http 非安全上下文 clipboard undefined）。
- **G6/G7 已知未变**：卡片包装简化；发货声明链接仍是 declaration.local 占位（实测消息里可见）。
- 上轮前端旧账未修：Replies/Templates 无分页、shop/List 无 v-loading、Dashboard onMounted 裸 await、order 抽屉首开无 loading。

## 四、修复优先级建议

1. **N1 + N2**（各 ~10 行，发货正确性核心）
2. **N3 + N4**（pan 页两处，照抄已有修复模式）
3. N6/N7/N8（体验打磨）
4. 前端旧账打包一轮（分页 + loading + 路由 title）
5. 部署前：换 pipeline secret、确认 declaration 域名方案

## 五、测试数据清理说明

已还原：L1000000001 的限购与送礼配置、rate_config 送礼开关；已删除 TEST_PIPE_1 商品。残留（无害）：若干 SIM 测试订单、夸克「yidian-test」分享（1 天后自动过期）。
