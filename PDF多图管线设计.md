# PDF 多图管线设计（商品展示图从「单张模板」升级为「PDF 实际页图」）

> 状态：**设计方案，待批准后实施**（未动任何代码）
> 关联：[ROADMAP.md](ROADMAP.md) Phase 1「3000 级铺货」的关键前置；直接缓解风险 **R3 重复铺货（主图 MD5 查重）**
> 起因：目前每个商品只显示 1 张 `make_cover` 生成的 800×800 模板图（5 色循环）；计划开通运营包后铺 3000 品，5 张底图共用 3000 品 = 查重灾难。改为从 PDF（古籍扫描件）提取真实页图作商品展示图。

---

## 1. 现状链路事实（已核对代码，重要结论先说）

**多图的发布与展示链路 90% 已存在，唯一缺口是「图片来源只有一张模板图」。**

| 环节 | 代码事实 | 结论 |
|---|---|---|
| 引擎发布通道 | `D:\XY\restock\restock.py:383` `publish()` 把 `images` 列表逐张 multipart（`("images", (basename, f, "image/jpeg"))`）POST `/items/publish` | ✅ 多图通道现成（引擎侧是否全收、闲鱼上限，MVP 实测） |
| xy 图片注入点 | `D:\XY\shelf\shelf.py:284` `find_images()`：`--images` 参数 > **`shelf/images/<slugify(资源名)>/`** > 全局 `images/` > `make_cover` 兜底；目录内按**文件名排序**取全部 `.jpg/.jpeg/.png/.webp`（`IMG_EXTS`, shelf.py:42） | ✅ 图放进该目录即自动接管；命名 `01.jpg,02.jpg...` 控制顺序 |
| xy→yidian 回传 | `server.py:429` `_fire_webhook()`：payload 带 `images` 列表（**当前是本地路径**） | ⚠️ 路径非 URL，前端显示不了，见 §6 |
| yidian 数据模型 | `entities.ts:60` `Product.sliderImage: string[]`；`pipeline.module.ts:123-126` webhook 已写 `picUrl=images[0]`、`sliderImage=images` | ✅ 零表结构改动 |
| yidian 前端 | `Edit.vue:24` 多图 UI 已在；`List.vue:44` `preview-src-list="row.slider_image"` **缺冒号**（传字符串字面量，预览坏，CODE_REVIEW.md:128 早已记录） | ⚠️ 一行修复 |
| mtop 同步覆盖 | `ydisks.module.ts:364` `if (image) { p.picUrl = image; p.sliderImage = [image]; }` | ⚠️ 每次同步把多图**覆盖回单图**，必须改 |
| xy 静态图片服务 | `server.py:2003` `/api/fs/thumb?path=`（服务器模式只放行 `SHELF_DIR` 内，`_fs_allowed` server.py:691） | ✅ 可作 yidian 的图片代理后端 |

**「目前只显示一张图」的根因不是链路，而是 `make_cover`（shelf.py:155）每品只生成 1 张 `cover-auto.png`。**

---

## 2. 目标

1. 每品 3-6 张真实古籍页图（封面/扉页 + 内页样张），单张 ≤1.5MB，来源 = 该品对应的 PDF 文件
2. 3000 品图天然唯一，消除 R3 主图查重风险（模板图时代 5 张底图 = 自杀式铺货特征）
3. 全链路复用现有注入点：提取结果落 `shelf/images/<slug>/`，发布、webhook 回传、yidian 展示自动生效

---

## 3. 总体架构

```
夸克盘 PDF ──下载──▶ 临时目录 ──PyMuPDF──▶ 选页+处理 ──▶ shelf/images/<slug>/01.jpg..NN.jpg
                                        (xy 侧新脚本 pdf_images.py, 夜间批, 并发1)
                                                      │
                          find_images() 自动接管（发布带多图）──▶ 引擎 /items/publish (multipart N 张)
                                                      │
                          webhook images[] 回传 ──▶ yidian pipeline.module ──▶ sliderImage[] 存代理URL
                                                      │
                          yidian 前端 List/Edit 多图轮播（修 1 个 bug + 新增图片代理路由）
```

组件分工：**提取管线放 xy（Python）**，因为 PDF 在夸克盘、xy 已有 `QuarkClient` 下载能力、`shelf/images` 目录约定就在 xy；yidian 侧只做展示与代理，不碰 PDF。

---

## 4. PDF 提取管线详细设计（xy 侧新脚本 `shelf/pdf_images.py`）

### 4.1 提取方式（两档）

| 档 | 方式 | 说明 |
|---|---|---|
| MVP（先跑通） | **页面渲染**：`fitz.open(pdf)` → 逐页 `page.get_pixmap(dpi=150)` → JPEG | 100% 可靠，任何 PDF 都出图；缺点是二次栅格化（扫描件轻微变软） |
| V2 优化 | **嵌入图直提**：`page.get_images(full=True)` → xref → `fitz.Pixmap` 原像素导出 | 古籍扫描件每页通常就是一张整页嵌入图，原图无损、体积更小；仅当嵌入图覆盖 ≥70% 页面积时采用，否则回退渲染 |

> 3000 品规模下 V2 值得做（质量+体积），但**不阻塞 MVP**。

### 4.2 选页规则（防封 + 版权关键，比技术更重要）

每品 **3-6 张**（闲鱼多图常规上限 9 张留余量；引擎/平台实际上限 MVP 实测后固化）：

- **第 1 张（主图）**：封面/扉页 — 取前 5 页中「非白像素占比 + 色彩丰富度」最高的一页（跳过空白页/版权页后）
- **第 2-6 张**：前 20% 页中均匀采样 2-5 张内容页（同一品内页不重复；视觉近重复页跳过）
- **必须跳过**：
  - 空白/近似空白页（非白像素 < 2%）
  - **版权页/出版信息页** — 有文字层的 PDF 走 OCR 关键词：`版权|出版|ISBN|CIP|定价|发行|印刷|编者|书号`；纯扫描件无文字层则用位置启发式（第 2-4 页与最后 3 页中命中「大量小字+表格感」的页人工标记）
  - 敏感插图页（古籍偶有秘戏图/符咒图）— **无法自动判定，首批抽检制度兜底**（见 §7）
- **同 PDF 拆多品**：按页区间切分（如上/下卷各用品区间内的页），各品图不重叠 → 与 P0.5 pHash 查重联动

### 4.3 图片处理参数

| 项 | 参数 | 理由 |
|---|---|---|
| 格式 | 统一 JPEG q85 | `restock.py:410` multipart 已写死 `image/jpeg`，PNG 必须转 |
| 尺寸 | 长边 ≤1280px、短边 ≥750px | 闲鱼展示清晰度足够；控制体积 |
| 体积 | 目标 ≤800KB/张，硬上限 1.5MB | 发布快、省流量 |
| 去黑边 | 行列亮度阈值 crop（PIL，沿用 make_cover 已有依赖） | 扫描页四周黑边影响观感 |
| 主图方形化 | 竖版页居中 + **米白纸色 padding** 成 1:1 | 闲鱼列表位裁方形，直接用竖版页会被裁中间；纸色比纯白自然 |
| 命名 | `01.jpg, 02.jpg, …` | `find_images` 按文件名排序 = 展示顺序（主图必须在 01） |

### 4.4 批处理与幂等

- **触发**：按需 — 上架/重发布前对该资源触发（`POST /api/pdf_images` 或 CLI），**不做全盘扫描**
- 下载：`QuarkClient` 拉单个 PDF 到 `/tmp` → 提取完即删临时文件
- 幂等：输出目录已存在且非空 = 跳过（与 `find_images` 语义天然一致）；`force` 参数重提取
- **内存铁律（3.5G 服务器）**：逐 PDF 处理、并发=1、`fitz` 打开→逐页→及时 `close()`；批任务放夜间（呼应 P0.1 发布窗口 23 点后），跑批前查可用内存 ≥400MB
- 磁盘预估：3000 品 × 5 张 × ~500KB ≈ **7.5GB**，先 `df -h /opt` 确认余量；图与 PDF 不同生命周期，必要时加「已下架品的图目录清理」策略

---

## 5. 发布链路对接（改动极小）

- 提取落 `shelf/images/<slug>/` → `find_images()` 自动接管 → `publish()` multipart 多张 → 引擎上传
- `make_cover` 保留为**无 PDF/提取失败时的兜底**（现状不变）
- `_pick_images` 的 `cover_override`（server.py:249 封面三选一）继续可用，不受影响
- xy webhook（`_fire_webhook`）**不用改**：`images` 已回传

---

## 6. yidian 侧改动清单（三处小改，合计约 1 小时）

1. **List.vue:44 修 bug**：`preview-src-list="row.slider_image"` → `:preview-src-list="row.slider_image"`（一行）
2. **图片代理路由**：`pan.module` 新增 `GET /adminapi/pan/image?path=` → `callXy('GET', '/api/fs/thumb?path=')` 转发字节流；`pipeline.module.ts:123` 入库时把 webhook 的本地路径转成该代理 URL（`picUrl`/`sliderImage` 存 URL 而非路径）→ 前端立刻能显示，且复用现有 xy 会话与鉴权体系，xy 零改动（`/api/fs/thumb` 已存在且服务器模式限 `SHELF_DIR` 内，安全）
3. **防覆盖**：`ydisks.module.ts:364` 改为 `if (image) { p.picUrl = image; if (!p.sliderImage?.length) p.sliderImage = [image]; }` — mtop 同步不再把多图冲回单图

---

## 7. 风控与版权约束（红线）

| 风险 | 对策 |
|---|---|
| R2 版权（点校本证据） | 选页**必跳版权页/出版信息页**；提取来源若为现代点校/整理本扫描，直接标 `sourceType=禁发`（联动 ROADMAP P0.4） |
| 敏感插图（秘戏图等） | 自动判定不可行 → **首批 100 品人工抽检 10%**；发现即停用该 PDF 并记黑名单 |
| R3 主图查重 | 真实页图天然唯一；同 PDF 拆品页不重叠 + P0.5 pHash 全局查重兜底 |
| 图片 OCR（平台侧） | 古籍竖排繁体 OCR 误判率低；跳过含水印/馆藏章明显的页（抽检时顺带看） |
| 提取质量翻车 | 每批产出「抽检面板」（随机 10 图预览），人工过目再放行发布 |

---

## 8. MVP 验证步骤（批准后第一轮，~半天）

1. 本地挑 1-2 个真实 PDF（如「珍贵的古籍古书」内）跑 `pdf_images.py`：检查选页合理性 / 黑边 / 体积 / 方形化主图
2. `--dry-run` 发布一单看 `find_images` 接管 → 真实发布一单，**确认引擎收几张、闲鱼页显示几张**（固化每品张数上限）
3. webhook 回传 → yidian `sliderImage` 多图入库 → 前端 List/Edit 轮播显示（含 §6 三处修复）
4. 跑一次 mtop 同步，确认多图不被覆盖回单图
5. 验收标准：一单从 PDF 到闲鱼页 3-6 张真实页图全链路可见，yidian 后台同图多张轮播

## 9. 工作量估算

| 模块 | 量 | 备注 |
|---|---|---|
| `pdf_images.py` 提取脚本（MVP 渲染档） | ~0.5 天 | 选页启发式 + PIL 处理 + 幂等 |
| yidian 三处小改 | ~1 小时 | §6 |
| server.py 触发 API/任务日志 | ~2 小时 | 或 MVP 先 CLI 手跑，API 后补 |
| V2 嵌入图直提 + pHash 查重联动 | 后置 | 不阻塞 MVP |
| 抽检面板/批处理夜间调度 | 后置（Phase 1） | 与批量工作台一起做 |

## 10. 实施顺序建议

```
① yidian 三处小修（显示链路先通，哪怕图还是模板图）          ✅ 完成(本地 7589320 已推送)
② pdf_images.py MVP（渲染档）+ 本地样例验证                 ✅ 完成(本地 D:\XY aa4e159)
③ 服务器真实发布验证（引擎/闲鱼多图上限实测）               ⏸ 等用户放行碰服务器
④ xy 触发 API + 按需批处理                                  ✅ 完成(本地 722025a: ensure_pdf_images
                                                              钩子×3 + POST /api/pdf_images)
⑤ V2：嵌入图直提 + 选页调优 + pHash 联动 + 抽检面板          ✅ V2+phash 已完成(本地):
   - 嵌入图直提: pdf_images.extract 主循环先试 embedded_page_image(doc,page,min_coverage=0.70)
     (get_images→get_image_rects→最大矩形≥70%版面→extract_image 原图), 失败回退渲染档;
     合成 embed-test.pdf(12页整页嵌入图)验证 [嵌入图] 4张 q85 31-36KB 全走直提。
   - pHash 查重: shelf/phash.py(8×8 dHash 汉明≤6) + 发布主流程钩子(轮换主图至与库内不重,
     全撞车仅告警不阻塞) + GET /api/phash/report|check + yidian pan/phash_report|phash_check
     + collect 页「主图查重」对话框。单元测试(phash-root 三品)全部通过。
   - 选页调优/抽检面板: 后置 Phase 1。
```

### 本地实施记录（2026-11-28, 全部未部署服务器）

| 提交 | 仓库 | 内容 |
|---|---|---|
| 7589320 | D:\yidianplus(已推 GitHub) | List.vue 多图预览冒号修复 / `pan/image` 代理路由(带 sha256 令牌) / pipeline webhook 图片转代理 URL / ydisks 同步不再覆盖 sliderImage |
| aa4e159 | D:\XY(本地) | `shelf/pdf_images.py` MVP: 渲染档提取+选页+去黑边+方形化主图 |
| 722025a | D:\XY(本地) | `ensure_pdf_images` 幂等钩子×3(CLI 主流程/`_stage_unit`/`api_preview`) + `POST /api/pdf_images` 手动触发 API + force 清旧产物修复 |

本地验证: 合成 12 页仿真古籍 PDF → 选页 [1,4,5,6,7,8](空白/版权/尾页全避), 01=1280×1280 方形 41KB, 02-06=914×1280 52-55KB; 幂等/无PDF静默/用户手放图不误删/find_images 自动接管全部通过。**注意**: D:\XY 工作树里另有之前会话遗留的未提交改动(shelf.py/server.py 其他 hunk + mtop_agent.js 等), 已刻意避开未提交, 保持原样。
