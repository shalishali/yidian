<div align="center">

# 易店工作台 · yidian

**闲鱼个人卖家的本地自动发货 / 上架运营后台**

买家下单 → 自动发卡密或网盘链接 → 自动确认发货 → 自动评价 → 售罄下架，全链路在自己机器上跑。

[快速开始](#-快速开始) · [功能一览](#-功能一览) · [架构](#-架构) · [运行模式](#-三种运行模式) · [能力边界](#-能力边界) · [FAQ](#-faq)

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-10-E0234E?logo=nestjs&logoColor=white)
![Vue](https://img.shields.io/badge/Vue-3-42B883?logo=vue.js&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

> [!IMPORTANT]
> 这是一个**自用 / 学习向**的本地部署工具，只应作用于**你自己名下**的闲鱼店铺。
> 闲鱼没有公开的商品与订单 API，真实对接依赖网页会话与外部引擎（见[运行模式](#-三种运行模式)），**存在风控与封号风险**，请自行评估后再用于生产。

## 📸 界面

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" alt="数据看板" width="100%">
</p>

<p align="center">
  <img src="docs/screenshots/product-list.jpg" width="49%" alt="商品管理">
  <img src="docs/screenshots/order-list.jpg" width="49%" alt="订单管理">
  <br>
  <sub>商品管理（含发货配置入口） · 订单管理（真实单与模拟单可区分）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/statistic.jpg" width="49%" alt="商品统计">
  <img src="docs/screenshots/login.jpg" width="49%" alt="登录">
  <br>
  <sub>商品统计（曝光 / 询单 / 转化率） · 登录</sub>
</p>

## 🎯 这个项目解决什么

闲鱼卖虚拟商品（卡密、网盘资料）时，最烦的是这几件事：

- **手发太慢**：每出一单都要翻库存文件、复制卡密、贴到聊天窗口，半夜的单经常拖到第二天；
- **账号级工具不够用**：现有工具多数只做「下单发一句话」，没有限购、超时关单、库存预警、黑名单这些运营能力；
- **上架很重复**：同一批资料要改标题、写文案、做封面、传网盘、建分享、再上架，一个商品十几步；
- **数据看不见**：曝光、浏览、询单、成交转化散落在平台各处，不知道哪个商品该补货、哪个该下架。

本项目把这套流程做成一个可自托管的 Web 后台：**发货引擎 + 卡密/网盘双通道 + 上架流水线 + 订单同步 + 数据看板**，数据全部落在本地 SQLite，不需要把账号密码交给第三方 SaaS。

## ✨ 功能一览

| 模块 | 能做什么 | 额外依赖 |
|---|---|:--:|
| **商品管理** | 多页签统计（全部/出售中/已下架/已售罄/已配置发货/未配置/定时上架）、标题搜索、多店铺筛选；新建发布/编辑重发布（多图、类目、发货地、价格库存运费、虚拟商品、限购、口令词）；批量操作 | 发布需 `xy` |
| **发货配置** | 产品核心：卡密（类型 + 张数）或网盘（模板 + 从网盘选目录自动生成分享链接）；限购（总量/时间窗/超时关单）、发货凭证、追加内容、售罄自动下架 | 网盘直选需 `xy` |
| **自动发货引擎** | 总开关 → 黑名单拦截 → 限购拦截 → 原子扣卡 / 网盘模板 → 卡片包装 + 发货声明渲染 → 确认发货 → 扣库存 → 售罄下架 → 自动评价 → 好评送礼；**先锁单再取卡**，并发不双发 | 模拟可玩；真实发货见下表 |
| **卡密仓库** | 类型 CRUD（预警阈值）、`卡号----密码` 多格式批量导入去重、CSV 导出（带 BOM）、作废/批量作废、原子扣减、库存预警 | — |
| **订单管理** | 10 状态机、真实单/模拟单区分、详情执行时间线、手动补发、催收货、改备注、退款处理；准实时同步（10s 轮询 + 新单 1.5s 复查） | 同步需 `Ydisks` |
| **消息中心** | 文本/图片模板；自动回复规则（精确/模糊/正则）可绑定模板并试跑；**AI 智能回复兜底**（关键词未命中时走 LLM，短语库优先注入） | AI 需 `xy` |
| **评价与送礼** | 自动评价总开关、触发条件、匿名、多文案轮换；好评送礼（卡密/网盘） | 执行需 `Ydisks` |
| **上架中心** | 夸克网盘目录浏览 → 多选入清单 → 违禁词/AI 风控 → AI 标题描述 → 统一价格 → 提交流水线 → 进度轮询 → 成功后 webhook 自动回写商品档案 | 需 `xy` |
| **网盘管理** | 网盘与闲鱼网页登录状态、扫码登录、我的分享列表、连接配置、同步状态卡 | 需 `xy` |
| **数据看板 / 商品统计** | 4 张核心卡 + 24h 双轴趋势 + 店铺/状态饼图 + 今昨对比；商品维度曝光、浏览、询单、成交、金额、转化率排行 | 平台数据需 mtop 登录 |
| **系统** | 图形化配置、黑名单、违禁词库、微信推送（PushPlus / Server酱）、操作审计日志、**模拟测试台**、定时任务实时状态 | 推送需自备 key |

> 定时任务调度器每 30 秒一轮，全部幂等：自动擦亮、定时发布、限购超时关单、免拼待刀成、Token 保活、卡单告警、规则滑落告警。

## 🧩 架构

```mermaid
flowchart LR
  subgraph client[浏览器]
    WEB["Vue3 管理后台<br/>:5180"]
  end

  subgraph host["本机 / 自建服务器"]
    API["NestJS API<br/>:3001 · /adminapi<br/>SQLite"]
    TASK["调度器<br/>每 30s 一轮"]
    ENG["发货引擎<br/>卡密 · 网盘模板 · 限购"]
    API --- TASK
    API --- ENG
  end

  WEB -->|REST| API
  ENG -.->|"Mode B 真实发货"| XY["xy 控制台<br/>FastAPI · 需自备"]
  API -.->|商品/订单同步| XY
  XY -.-> YD["Ydisks 引擎<br/>自动发货主体 · 需自备"]
  XY -.-> MT["mtop agent<br/>闲鱼网页会话"]
  YD --> PLAT["闲鱼"]
  MT --> PLAT
  XY --> NET["夸克网盘"]
  API -.-> AI["AI 文案 / 风控 / 回复"]
  AI --- XY
```

实线是本仓库自带的部分；虚线是**可选外部组件**——不接也能在本机把整条业务链路（含发货决策、卡密扣减、消息预览、看板统计）跑通。

## 🚀 快速开始

### 环境

- Node.js ≥ 20（推荐 22）
- pnpm ≥ 9
- Windows / macOS / Linux 均可（Windows 需能编译 `better-sqlite3`，一般装好 Node 即可）

### 安装与启动

```bash
git clone https://github.com/shalishali/yidian.git
cd yidian
pnpm install
```

开**两个终端**：

```bash
pnpm dev:server     # 后端 API → http://127.0.0.1:3001/adminapi
pnpm dev:web        # 前端     → http://localhost:5180
```

浏览器打开 **http://localhost:5180**：

| 项 | 值 |
|---|---|
| 账号 | `admin` |
| 密码 | `123456` |
| 数据库 | `server/data/yidian.db`（SQLite，删掉即可重置） |
| 上传目录 | `server/uploads/` |

首次启动会自动建表并写入演示数据：2 个店铺、4 个商品、90 笔订单、135 张卡密——不需要任何外部账号就能体验完整流程。

### 5 分钟上手路径

1. 登录 → 看板已有数据；
2. 商品列表 → 任一商品「发货配置」→ 切换卡密/网盘通道并保存；
3. 系统设置 → **模拟测试** → 选「视频会员月卡」→ 触发付款 → 看板出现待收货单，操作日志能看到「取卡密 → 发消息 → 确认发货」时间线；
4. 卡密仓库 → 搜索该卡号 → 已使用，关联订单号；
5. 消息中心 → 自动回复 → 试跑一句「怎么发货」→ 命中规则。

### 重置 / 隔离实例

```bash
# 重置演示数据
rm -rf server/data server/uploads

# 用独立数据目录起一个实验实例，不碰主库
YIDIAN_DATA_DIR=/tmp/yd-test YIDIAN_UPLOAD_DIR=/tmp/yd-test/uploads PORT=3002 pnpm dev:server
```

### 生产部署（可选）

```bash
pnpm build          # server/dist + web/dist
node server/dist/main.js            # 或交给 systemd / pm2 托管
```

用 Nginx 托管 `web/dist`，并把 `/adminapi`、`/uploads` 反代到 `127.0.0.1:3001`。生产环境请务必设置 `YIDIAN_JWT_SECRET`，并只在内网或加 Basic Auth 后暴露。

## ⚙️ 配置项

除特别说明外均为环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3001` | API 端口 |
| `YIDIAN_JWT_SECRET` | 首次启动随机生成并落盘 `server/data/.jwt_secret` | JWT 密钥；多实例部署时必须固定 |
| `YIDIAN_DATA_DIR` | `server/data` | 数据库与密钥目录 |
| `YIDIAN_UPLOAD_DIR` | `server/uploads` | 素材上传目录 |
| `DB_SYNC` | 空 | `1` 临时开启 TypeORM 自动改表（仅开发）；`0` 强制关闭。**全新库首次启动会自动建表**，其余情况默认不改表，结构变更走 `server/sql/*.sql` |
| `CORS_ORIGINS` | 空 | 额外允许的跨域来源，逗号分隔 |
| `PIPELINE_WEBHOOK_SECRET` | 空 | 上架流水线回写 webhook 的共享密钥，需与 xy 侧一致 |
| `ENGINE_BASE` | `http://127.0.0.1:59188/health` | 外部发货引擎健康检查地址 |
| `ENGINE_DB` | `/var/lib/ydisks-xianyu-helper/data/xianyu_data.db` | 外部引擎 SQLite（只读访问，用于评价/统计） |
| `RULE_ALARM_TICKS` | `20` | 发货规则滑落告警的检查间隔（轮 × 30s） |

业务类配置（网盘地址密码、违禁词、模板、开关）都在后台「系统设置 / 网盘管理」里改，落在 `basic_config` 表。

## 🔌 三种运行模式

| 模式 | 谁做发货决策 | 谁真正发货 | 需要什么 | 适合 |
|---|---|---|---|---|
| **模拟** | 本项目引擎 | 只写日志 | 无 | 本地体验、二次开发、回归测试 |
| **Mode A** | 本项目只建档与拦截 | 外部引擎按自己的规则发货 | 发货引擎 + xy 控制台 | 已有引擎在跑，本项目做后台与运营 |
| **Mode B** | 本项目引擎（黑名单/限购/模板/声明） | 本项目经 xy 代理**真实发消息 + 确认发货** | 发货引擎 + xy 控制台 + 闲鱼网页登录 | 想用本项目的限购、模板、卡密能力 |

Mode B 默认是**演练态**：完整跑一遍决策并把消息全文写进日志，但不外发；确认无误后在「网盘管理」里开 LIVE 才会真实发送。商品默认归外部引擎托管，需要点「接管」才会切给本项目，避免双重发货。

> **本仓库不包含**外部组件（xy 控制台、Ydisks 引擎、mtop agent）。它们各有自己的安装与授权方式，请自行获取；地址与凭据在后台「网盘管理 → 连接配置」填写，本项目不内置任何账号凭据。

## 🧱 能力边界

这些都是实测结论，写在这里是为了让你少踩坑：

- **没有平台删除/原地编辑接口**。闲鱼 App 端的删除与编辑走设备签名协议，网页通路拿不到；网页卖家中心也没有删除入口。所以「删除」= 删本地档案 + 引擎记录（登录了网页会话时尽力调用平台接口，失败自动回退并留日志）；「编辑」= 下架后重新发布一个新商品。
- **可达的平台能力**：擦亮、改价、读商品/订单/会话、发消息、确认发货——均依赖网页会话，会话过期即失效（约 20 天要重扫一次）。
- **有风控**。批量上架、高频操作、同 IP 多账号都可能触发限流或降权，本项目只做了节奏控制与告警，不保证不被风控。
- **只是单机自用**。没有多租户、没有权限体系，SQLite 单文件，别直接挂公网给多个卖家共用。

## 📁 目录结构

```
yidian/
├─ server/                     # NestJS API（全局前缀 /adminapi）
│  ├─ src/common/              # 鉴权守卫、响应包络、异常过滤器、路径定位
│  ├─ src/database/            # TypeORM 实体（19 表）、SQLite、类目树
│  ├─ src/modules/             # auth/product/order/cdk/message/rate/config/shop/
│  │                           # file/statistic/connector/engine/tasks/pan/
│  │                           # pipeline/ydisks/collect/compliance/push
│  ├─ sql/                     # 生产环境显式结构变更脚本
│  └─ test/                    # node:test 回归用例（纯 mock，不连生产）
├─ web/                        # Vue3 + Vite + Element Plus + ECharts
│  └─ src/pages/               # 22 个页面（看板/商品/订单/卡卷/消息/评价/网盘/上架中心…）
├─ docs/screenshots/           # README 截图
└─ pnpm-workspace.yaml
```

接口约定：统一包络 `{"status":200,"msg":"success","data":…}`；鉴权头 `Authori-zation: Bearer <JWT>`（同时兼容标准 `Authorization`）；分页 `page` + `limit` → `data.list` + `data.count`；业务错误也返回 HTTP 200，用 `status` 字段区分（前端按 `status` 判断，便于统一提示）。

## 🧪 测试

```bash
pnpm --filter server test     # 先 tsc 编译，再跑 server/test/*.test.cjs
```

覆盖了发货并发锁单、扣卡原子性、同步可靠性、规则覆盖判定、数据罗盘零值处理等容易回归的地方。用例全部使用内存 mock，不会碰你的真实库。

## 🗺️ 路线图

见 [docs/ROADMAP.md](docs/ROADMAP.md)。当前重点是「规模化铺货下的账号安全」：发布节奏控制、违禁词自检、主图查重、卡单告警、账号健康度。

## ❓ FAQ

**页面白屏 / 接口全 502？** 后端没起来。先 `pnpm dev:server` 看到 `[yidian] API 服务已启动` 再开前端。

**改了实体字段但数据库没变？** 默认关闭了自动改表（防误改生产库）。开发期用 `DB_SYNC=1` 起一次，或把 DDL 写到 `server/sql/`。

**3001 端口被占用？** `PORT=3002 pnpm dev:server`，同时把 `web/vite.config.js` 里代理目标改成 3002。

**忘记管理员密码？** 删掉 `server/data/yidian.db` 重启会重建默认账号（数据会一起没）。只想改密码可以直接改库里 `admin_user.pwdHash`（scrypt 格式）。

**能多开几个店铺吗？** 数据库层面支持，但多账号同 IP 有连坐风控风险，矩阵化不是本项目的目标。

## ⚠️ 免责声明

- 本项目仅供**学习交流与个人店铺自用**，不提供任何形式的代运营或商业服务；
- 自动化操作可能违反平台用户协议并导致账号受限，**使用风险由使用者自行承担**；
- 请勿用于批量倒卖他人版权内容、规避平台风控或其他违法用途；商品内容合规（版权、违禁品、虚假宣传）由使用者负责；
- 项目与闲鱼、夸克、Ydisks 及其关联公司无任何关系。

## 📄 许可证

[MIT](LICENSE) © 2026 shalishali

可自由使用、修改、分发、商用，保留版权与许可声明即可。软件按「现状」提供，不附带任何担保；因使用本项目产生的账号风险与合规责任由使用者自行承担（见上节免责声明）。
