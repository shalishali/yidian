# 易店复刻加强版：可靠性审计与首批修复

日期：2026-11-29

## 范围和生产基线

本轮核对 `D:\yidianplus`、对应已构建产物及生产服务。XY 的 `webui/server.py`、`shelf/shelf.py` 与服务器 SHA256 一致；yidian 部分关键 dist 文件部署哈希也与先前生产核验一致。生产 yidian/xy/mtop-agent/Ydisks 均为 active。生产商品为 299 在售、29 下架，订单 6 待付/41 待收/62 完成。mtop 未登录，故曝光/浏览统计没有真实值；这一点是运行前置条件，不是本次代码回归。

## 审计结论（按风险）

### P0：在本次上线范围内先修

1. **商品同步可能错误下架真实商品。** 旧逻辑把任何非空 mtop 响应当完整名单，按未出现商品批量下架。mtop 代理只给本次拉取的 count/pages，不能证明平台总量；引擎 fallback 和 XY 档案也不应被当作完整在售名单。本次改为 mtop 仅 upsert 返回的有效数字 ID，任何数据源都不据缺失项下架；xy 档案仍只补字段，忽略可能过期的 `nocargo`。同步加共享 Promise 锁，避免手动与定时重叠。
2. **自动发货规则覆盖标签会误报。** 旧逻辑把未分页的返回直接全表清零回填，接口失败、空壳、分页不全可造成标签错误。本次按 OpenAPI 分页取全，要求页码、页长、总数、规则 ID 均一致后才事务替换；只将已启用 `order_paid` 且包含已启用 `send_card` 的规则视为自动发卡覆盖。失败时保留原标签并记日志。
3. **统计接口可能把缺失值写成 0。** 本次只更新请求批次内商品及有效、非负安全整数；缺字段保留原值；未登录/状态未知/部分缺失记录错误，不更新时间冒充成功。
4. **XY 会话配置切换和并发 401 刷新。** 会话缓存现在绑定 base URL 和密码，登录请求并发复用；401 只让被拒绝的旧会话失效，配置更新期间的旧请求不能把新会话清掉。新增本地连接配置验证，间隔设置的 NaN 输入落回受限默认值。
5. **调度器单轮失败不可见。** tick 捕获异常写入状态和 stderr，不再让异步轮次 rejection 静默。

### P1：下一批建议

- 将订单同步、昵称补全、商品同步拆成独立队列/调度，避免昵称查询阻塞十秒订单轮询；补订单翻页截断冷却和告警去重。
- Mode B 对存量订单状态转 paid 时也应触发一次性发货，并用唯一幂等键防双发。
- 引擎会话健康探测须使用真实会话接口而非本地商品缓存；mtop 状态也应进入告警。
- 商品/规则同步应保留最近一次成功快照、来源、页数、时长，管理页显示“未知/部分/完整”，而不是将旧数据状态伪装成实时。
- 重发布应在规则创建失败时显式返回部分失败；重发任务锁要跨请求保留，避免并发重复发布；按实际新商品数据生成档案，不能复制陈旧 rule_id。
- 发布前置 gate 需定义空批次语义，并为 Pan 配置读改写加并发保护。

### P2：维护性与性能

- 前端两个 JS chunk 约 1.0MB、1.2MB，Vite 给出 500kB 警告；按路由拆分 Dashboard/ECharts 与主应用依赖。
- 建立可重复测试与部署 smoke 标准。当前新增 `pnpm --filter server test` 作为后端回归入口，仍需把核心 Mode A/B 与发布 gate 纳入后续矩阵。

## 本轮修改与验证

修改文件：`server/src/modules/ydisks.module.ts`、`server/src/modules/tasks.module.ts`、`server/src/modules/pan.module.ts`；新增 `server/test/sync-reliability.test.cjs`、`server/test/pan-session.test.cjs`、`server/test/pan-interval.test.cjs`。

验证：server TypeScript build 通过；新增 8 项 node:test 全通过；web Vite build 通过。Vite 大 chunk 警告仍在。生产服务器尚未更新本轮改动。

## 部署顺序与回滚

1. 先做生产 SQLite 在线备份并校验可读；备份现有 server/dist、web/dist。
2. 将本地确认的 server/dist 与 web/dist 同步到临时目录，核对文件数/哈希后原子替换。
3. 重启 `yidian`，确认 active、Nest started、同步任务启动、数据库可读、登录/API smoke。
4. 再次确认在售商品数未被批量改动；mTop 仍未登录时，本次行为只做 upsert、不清商品状态。
5. 若启动或 smoke 失败，恢复上一步 dist 备份并重启；数据库结构本轮无变更，不执行 schema SQL。

本轮不修改 XY 源码/配置，不重启 xy、mtop-agent 或 Ydisks。