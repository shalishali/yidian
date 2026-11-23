# 易店复刻（YiDian）项目记忆

> ZCode 每次会话自动读取本文件。这里是血泪经验的沉淀，改代码前先读相关章节，能省 hours 级排查。

## 项目全景

- **主项目** `D:\zaqizaba\yidian\`：NestJS(server) + Vue3(web)，pnpm workspace
- **xy 控制台** `D:\xy\`：Python/FastAPI（服务器 `/opt/xianyu/`，端口 16406，公网可达，密码在 yidian 数据库 basic_config 表 `pan_connector` 键）
- **服务器**：阿里云 47.108.76.169（root），**仅 3.5GB 内存 + 2GB swap**（2026-11-22 加，之前 OOM 频发）
- **GitHub**：`github.com/shalishali/yidian`（私有，gh 已登录）
- 生产部署：`/opt/yidian/`，systemd 服务 `yidian`(3001)、`xianyu-webui`(16406)、`mtop-agent`(59195)、`ydisks-xianyu-helper`(59188)

## 四个组件与端口

| 组件 | 端口 | 作用 | 日志 |
|---|---|---|---|
| yidian server | 3001 | 主后台（nginx /adminapi 反代） | /tmp/yidian.log |
| xy webui | 16406(公网) | 上架流水线/夸克/引擎代理 | journalctl -u xianyu-webui |
| mtop agent | 59195(本机) | 闲鱼网页 mtop 通道(Node+Playwright) | /tmp/mtop-agent.log |
| Ydisks 引擎 | 59188(本机) | 自动发货主体（Go 二进制） | /var/log/ydisks-xianyu-helper/server.log |

## 部署流程（改代码后）

```
1. cd D:\zaqizaba\yidian\server && npm run build   (server 改动)
2. cd D:\zaqizaba\yidian\web && npm run build      (web 改动)
3. SFTP 上传 dist → /opt/yidian/server/dist 或 /opt/yidian/web/dist（全量替换）
4. server 改动需: systemctl restart yidian
5. xy 改动: 改 /opt/xianyu/webui/server.py + shelf.py 后 systemctl restart xianyu-webui
6. agent 改动: /opt/xianyu/scripts/mtop_agent.js，重启要 SIGKILL 先杀(慢): systemctl kill -s SIGKILL mtop-agent; systemctl restart mtop-agent（重启≈90秒）
```

## 服务器内存铁律（3.5G 机器）

- 加载 goofish 页面前确保 ≥400MB 可用，否则 chrome 渲染进程被 OOM 杀（Page crashed）
- agent chromium 启动已带防后台节流参数（`--disable-background-timer-throttling` 等，v14）——**不能删**，删了登录轮询会停
- 内存大户：touhaobiao node(776M) / xy(543M) / mysql(190M)；ollama 已停用禁用
- 释放手段：`pm2 reload touhaobiao`、`sync; echo 3 > /proc/sys/vm/drop_caches`

## 闲鱼 mtop 接口知识（实测验证）

- **商品列表** `mtop.idle.web.xyh.item.list`：appKey **34839810**，pageSize ≤20（>20 触发 FAIL_BIZ_FORBIDDEN），token 签名即可（无需完整会话）
- **买家昵称** `mtop.taobao.idle.trade.merchant.sold.get` v1.0：结构 data.module.items[].buyerInfoVO.userNick，需完整网页会话
- **编辑商品** `mtop.idle.pc.idleitem.editDetail`(拉配置) + `edit`(保存)：**需完整网页会话**，agent /call 直接调返回 SESSION_EXPIRED，必须用页面内 `window.lib.mtop.request` 调
- **商品详情(含想要/浏览)** `mtop.taobao.idle.pc.detail`：同上需页面内调
- **闲鱼没有**删除/编辑 API（mtop 网关层），"引擎的 DELETE /api/v1/items"只删本地目录
- **擦亮** `mtop.taobao.idle.item.polish` 真实可用

## mtop agent 登录（血泪坑，2026-11-22 花了一整夜）

1. **登录码每 ~20 秒服务端轮换**——截图/传图方式必然过期，唯一可靠方案是 `/qrlogin.html` 自动刷新页（已部署，12 秒刷新，成功自动停止）
2. **登录弹窗协议勾选框**：在 passport.goofish.com 跨域 iframe 里，id=`fm-agreement-checkbox`，不勾选扫码不被受理（v11 自动勾选+重试）
3. **无头浏览器后台节流**会暂停 iframe 的扫码状态轮询（query.do）——必须带防节流启动参数（v14）
4. **login_check 成功判定**：token loggedIn 即返回 SUCCESS（v17 曾因 QR.done 门槛导致永不返回成功，qrlogin 无限刷新把已落地会话冲掉）
5. agent 已加端点：/navigate /snapshot /click /eval /sniff /shot /pagejob /pagejob_edit /agree_state /qrstate /reqwatch /click_agree /qr_shot

## 业务要点

- **上架时间**：Product.publishTime 字段，来源 xy items.json 的 created（mtop 列表无时间字段）
- **库存**：`/opt/xianyu/shelf/config.json` → `item_defaults.quantity=999`（曾被动过=1 导致一批 qty=1 商品）
- **批量发布重复项**：xy 自动跳过（duplicate_name 409 只在全重复时）
- **AI 简介带内容清单**：发布网盘文件夹时拉子文件列表喂 AI（shelf server.py _stage_unit）
- **四层已上架检测**：fid → 分享链接反查 → 文案【】名 → 标题模糊（前端 normName 剥《》(N)）
- **夸克网盘清理**（已完成）：删 ID：22402(99.7G) + 7个重复文件夹(28.3G)；「珍贵的古籍古书」是唯一主副本（134 个商品分享指向它，不能删）
- **引擎 mtop 令牌**约 20 天过期，日志出现 `FAIL_SYS_TOKEN_EMPTY` = 新订单不发货；静默续期(auto_login_plugin)每日 17 点跑，但可能断档半天——留意

## 服务器文件地图

```
/opt/yidian/                 主项目（server/dist, web/dist, data/yidian.db）
/opt/xianyu/webui/server.py  xy 控制台（含上架流水线 run_task）
/opt/xianyu/shelf/shelf.py   流水线核心（发布/AI文案/封面 make_cover 5色古籍风）
/opt/xianyu/shelf/items.json 上架档案（item_id+created+share_url）
/opt/xianyu/shelf/config.json  xy 配置（item_defaults.quantity=999!）
/opt/xianyu/scripts/mtop_agent.js  mtop agent（v17）
/opt/ydisks-xianyu-helper/   引擎二进制
/var/lib/ydisks-xianyu-helper/data/  引擎数据库(加密)
```

## 数据库关键表（/opt/yidian/server/data/yidian.db）

- `basic_config`：key-value（pan_connector=xy地址密码, basics, ai_reply 等）
- `product`：goodsId 主键, publishTime(上架时间), quan(库存), ydisksRule
- `delivery_config`：goodsId, panFid, wpTxt(发货文案)
- `operation_log`：操作审计
- 注意：错误响应统一 HTTP 200 + {status, msg}（http-exception.filter），前端按 status!==200 报错

## 2026-11-24 安全加固批 (f49d2f1)
- **synchronize 已关**: TypeORM 不再自动改生产表。改实体结构时 → 手写 SQL 部署, 或 `DB_SYNC=1` 重启一次再改回
- **webhook 密钥**: 存 yidian basic_config `pipeline_webhook_secret` + xy shelf/config.json `webhook.secret` 两处, 必须同步。轮换: 设 PIPELINE_WEBHOOK_SECRET 环境变量重启 yidian, 再同步 xy config.json 重启 webui
- **cdk_card.cardNo 唯一索引**: 并发导入重复卡会被 DB 拒绝
- **JWT 7 天**: 管理端一周需重新登录一次
- **webui 防爆破**: 连错 5 次锁 5 分钟(内存计数, 重启 webui 清零)
- shop 表当前为空(店铺在引擎侧), tokenKeepalive 探测无对象——加店铺后离线告警自动生效
