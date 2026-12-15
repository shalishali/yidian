<template>
  <div class="yd-page">
    <!-- 上架前置自检：引擎 / 闲鱼会话 / 夸克 三灯——红灯时流程必被拦，给出直达指引 -->
    <div class="yd-card" style="margin-bottom:14px;padding:12px 16px;">
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
        <b style="font-size:13px;">前置自检</b>
        <el-tag :type="pre.engine?.ok ? 'success' : 'danger'" size="small" effect="dark">
          {{ pre.engine?.ok ? '✓ 引擎在线' : '✗ 引擎离线' }}
        </el-tag>
        <el-tag :type="pre.xianyu?.ok ? 'success' : 'danger'" size="small" effect="dark">
          {{ pre.xianyu?.ok ? '✓ 闲鱼会话（' + (pre.xianyu.detail || '') + '）' : '✗ 闲鱼会话失效' }}
        </el-tag>
        <el-tag :type="pre.quark?.ok ? 'success' : 'danger'" size="small" effect="dark">
          {{ pre.quark?.ok ? '✓ 夸克网盘' : '✗ 夸克未登录' }}
        </el-tag>
        <el-button link size="small" @click="loadPre">重新检测</el-button>
      </div>
      <el-alert v-if="pre.xianyu && !pre.xianyu.ok" type="error" :closable="false" style="margin-top:10px;"
        :title="'闲鱼会话失效（' + (pre.xianyu.detail || '') + '）—— 上架/发货/商品同步都会被拦'"
        description="修复：浏览器打开 http://127.0.0.1:59188 → 账号管理 → 用闲鱼 App 扫码重新登录（约 20 天需一次）。扫码后回来点「重新检测」。"
        show-description />
      <el-alert v-else-if="pre.engine && !pre.engine.ok" type="error" :closable="false" style="margin-top:10px;"
        :title="'Ydisks 引擎未运行：' + (pre.engine.detail || '')" />
    </div>

    <el-tabs v-model="tab" style="background:transparent;">
      <!-- ============ Tab 1：网盘上架（主线：选文件 → AI 检测/文案 → xy 流水线上架） ============ -->
      <el-tab-pane label="📦 网盘上架" name="pan">
        <el-row :gutter="14">
          <el-col :span="10">
            <div class="yd-card">
              <div class="yd-card-title">① 网盘选文件（夸克）</div>
              <div v-if="!panStatus.xyOnline" style="color:#9A9EB8;font-size:13px;">
                xy 网盘连接器离线——请先启动 xy 控制台。
              </div>
              <div v-else-if="!panStatus.quarkLoggedIn" style="color:#9A9EB8;font-size:13px;">
                夸克未登录——到「网盘管理」页扫码登录后再来上架。
              </div>
              <template v-else>
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:10px;font-size:12.5px;color:var(--yd-ink-2);">
                  <a style="cursor:pointer;color:#6C5CE7;" @click="browse('0')">根目录</a>
                  <template v-for="c in crumbs" :key="c.fid"> / <a style="cursor:pointer;color:#6C5CE7;" @click="browse(c.fid)">{{ c.name }}</a></template>
                  <div style="flex:1;"></div>
                  <el-switch v-model="hideListed" active-text="只看未上架" size="small" />
                </div>
                <div v-loading="browsing" style="max-height:420px;overflow-y:auto;border:1px solid #ECEBF5;border-radius:10px;">
                  <div v-for="e in visibleEntries" :key="e.fid"
                    :style="{ padding: '8px 12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid #F4F4FA',
                      opacity: isListed(e) ? 0.55 : 1 }">
                    <span :style="e.dir ? 'color:#FFB020;' : 'color:#6C5CE7;'">{{ e.dir ? '📁' : '📄' }}</span>
                    <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;min-width:0;"
                      :title="e.dir ? '进入目录' : e.name" @click="e.dir && browse(e.fid, e.name)">{{ e.name }}</span>
                    <span v-if="e.dir" :title="'含 ' + (folderStats[e.name]?.dirs ?? '?') + ' 个子文件夹 · ' + (folderStats[e.name]?.files ?? '?') + ' 个文件（递归统计）'"
                      style="flex-shrink:0;font-size:11px;color:#9A9EB8;background:#F4F4FA;border-radius:999px;padding:2px 9px;white-space:nowrap;">
                      <template v-if="folderStats[e.name]">📂 {{ folderStats[e.name].dirs }} · 📄 {{ folderStats[e.name].files }} · <b style="color:#6C5CE7;font-weight:600;">{{ fmtBytes(folderStats[e.name].bytes) }}</b></template>
                      <template v-else-if="statsBusy">…统计中</template>
                    </span>
                    <span v-else-if="e.size_mb" style="flex-shrink:0;font-size:11px;color:#C5C9DE;white-space:nowrap;">{{ e.size_mb >= 1024 ? (e.size_mb / 1024).toFixed(1) + ' GB' : Math.round(e.size_mb) + ' MB' }}</span>
                    <el-tag v-if="isListed(e)" type="success" size="small" effect="plain">✓ 已上架</el-tag>
                    <el-button v-if="!isListed(e)" size="small" type="primary" plain @click="addToList(e)">加入</el-button>
                  </div>
                  <div v-if="!visibleEntries.length" style="padding:18px;text-align:center;color:#9A9EB8;">
                    {{ hideListed ? '当前目录的文件都已上架 🎉' : '空目录' }}
                  </div>
                </div>
                <div v-if="listedCount > 0" style="margin-top:6px;font-size:11.5px;color:#9A9EB8;text-align:right;">
                  当前目录 {{ entries.length }} 项，其中 {{ listedCount }} 项已上架
                </div>
              </template>
            </div>
          </el-col>

          <el-col :span="14">
            <div class="yd-card">
              <div class="yd-card-title">② 待上架清单（{{ list.length }}）</div>
              <div v-if="!list.length" style="color:#9A9EB8;font-size:13px;">左侧选文件/文件夹加入清单。</div>
              <template v-else>
                <div style="display:flex;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
                  <el-button size="small" type="primary" :loading="gateBusy" @click="gateAll">🛡 全部 AI 风控检测</el-button>
                  <el-button size="small" @click="applyPriceAll">统一价格</el-button>
                  <el-tooltip content="P0.4 库存来源白名单：默认「自扫描」。点校本/现代整理影印/数据库属版权风险类，被禁选——此类资料不要上架。" placement="top">
                    <span style="font-size:12px;color:var(--yd-ink-2);">
                      来源 <el-select v-model="batchSource" size="small" style="width:92px;" @change="applySourceAll">
                        <el-option v-for="(label, key) in sourceTypes" :key="key" :value="key" :label="label.split('（')[0]"
                          :disabled="!sourceAllowed.includes(key)" />
                      </el-select>
                    </span>
                  </el-tooltip>
                  <el-checkbox v-model="force" style="margin-left:4px;">强制发布</el-checkbox>
                  <el-tooltip content="批量上架时每个商品之间的随机等待，防闲鱼风控。默认 25~40 分钟：批量上品过快易触发人工审核/隐性限流。冷却期间会后台预上传下一个文件，不浪费时间。" placement="top">
                    <span style="font-size:12px;color:var(--yd-ink-2);margin-left:8px;cursor:help;">
                      间隔 <el-input-number v-model="intervalCfg.minMin" :min="1" :max="240" size="small" style="width:75px;" /> ~
                      <el-input-number v-model="intervalCfg.maxMin" :min="1" :max="240" size="small" style="width:75px;" /> 分
                      <el-button link size="small" @click="saveInterval">保存</el-button>
                    </span>
                  </el-tooltip>
                  <el-tooltip content="发布窗口与每日新发上限（ROADMAP P0.1：窗口外/超日限停发，夜间不上新最稳）。窗口/上限由 xy 批量循环强制执行，保存后写入 xy 配置。" placement="top">
                    <span style="font-size:12px;color:var(--yd-ink-2);margin-left:8px;cursor:help;">
                      窗口 <el-input-number v-model="intervalCfg.window_start" :min="0" :max="23" size="small" style="width:58px;" /> ~
                      <el-input-number v-model="intervalCfg.window_end" :min="1" :max="24" size="small" style="width:58px;" /> 时
                      日限 <el-input-number v-model="intervalCfg.daily_cap" :min="0" :max="500" size="small" style="width:64px;" />（0=不限）
                      <el-button link size="small" @click="saveInterval">保存</el-button>
                    </span>
                  </el-tooltip>
                  <el-button size="small" plain @click="openWords">🚫 违禁词库</el-button>
                  <el-button size="small" plain :loading="phashBusy" @click="openPhash">🖼 主图查重</el-button>
                  <div style="flex:1;"></div>
                  <el-button type="danger" size="small" plain @click="list = []">清空</el-button>
                  <el-button type="primary" :loading="submitting" :disabled="!list.length" @click="submit">
                    🚀 开始上架（{{ passCount }} 项通过）
                  </el-button>
                </div>
                <el-table :data="list" size="small" max-height="360">
                  <el-table-column label="资料名" min-width="150">
                    <template #default="{ row }"><span :title="row.name">{{ row.name.slice(0, 22) }}</span></template>
                  </el-table-column>
                  <el-table-column label="价格" width="100">
                    <template #default="{ row }"><el-input-number v-model="row.price" :min="0.01" :precision="2" size="small" style="width:90px;" /></template>
                  </el-table-column>
                  <el-table-column label="AI 风控" width="90">
                    <template #default="{ row }">
                      <el-tag v-if="row.gate === null" size="small" type="info">未检</el-tag>
                      <el-tag v-else-if="row.gate.ok" size="small" type="success">通过</el-tag>
                      <el-tooltip v-else :content="(row.gate.category || '') + ' ' + (row.gate.reason || '')">
                        <el-tag size="small" type="danger">拦截</el-tag>
                      </el-tooltip>
                    </template>
                  </el-table-column>
                  <el-table-column label="标题(AI 可改)" min-width="160">
                    <template #default="{ row }">
                      <el-input v-model="row.title" size="small" maxlength="30" placeholder="留空=自动" />
                    </template>
                  </el-table-column>
                  <el-table-column label="来源" width="118">
                    <template #default="{ row }">
                      <el-select v-model="row.source" size="small" style="width:96px;">
                        <el-option v-for="(label, key) in sourceTypes" :key="key" :value="key" :label="label.split('（')[0]"
                          :disabled="!sourceAllowed.includes(key)" />
                      </el-select>
                    </template>
                  </el-table-column>
                  <el-table-column label="操作" width="130">
                    <template #default="{ row, $index }">
                      <el-button link type="primary" size="small" :loading="row.aiBusy" @click="aiOne(row)">✨文案</el-button>
                      <el-button link type="danger" size="small" @click="list.splice($index, 1)">移除</el-button>
                    </template>
                  </el-table-column>
                </el-table>
              </template>

              <!-- 上架进度 -->
              <template v-if="task && task.phase !== 'done' && task.phase !== 'failed'">
                <el-divider />
                <div style="font-size:13px;">
                  <b>⏳ 上架进行中（{{ task.phase }}）</b>
                  <pre style="white-space:pre-wrap;background:#F7F7FD;border-radius:8px;padding:10px;font-size:12px;max-height:160px;overflow-y:auto;margin:8px 0 0;">{{ taskLog }}</pre>
                </div>
              </template>
              <el-result v-else-if="task && task.phase === 'done'" icon="success" title="上架完成"
                sub-title="商品已发布到闲鱼，档案将由流水线自动回写（约1分钟内出现在商品列表）" style="padding:12px 0;" />
              <el-result v-else-if="task && task.phase === 'failed'" icon="error" title="上架失败"
                :sub-title="String(task.error || '见日志')" style="padding:12px 0;" />
            </div>
          </el-col>
        </el-row>
      </el-tab-pane>

      <!-- ============ Tab 2：竞品采集（原分享文本搬家） ============ -->
      <el-tab-pane label="🔍 竞品采集" name="rival">
        <el-row :gutter="14">
          <el-col :span="12">
            <div class="yd-card">
              <div class="yd-card-title">① 粘贴分享内容</div>
              <el-input v-model="raw" type="textarea" :rows="9"
                placeholder="【竞品标题】9.9元！超值资料包... 复制这条信息→打开闲鱼... https://m.tb.cn/x.xxx" />
              <div style="margin-top:10px;display:flex;gap:10px;">
                <el-button type="primary" :loading="parsing" @click="doParse">解析</el-button>
                <el-button @click="clearAll">清空</el-button>
              </div>
              <template v-if="parsed">
                <el-divider />
                <el-form label-width="70px">
                  <el-form-item label="标题"><el-input v-model="form.title" maxlength="30" show-word-limit /></el-form-item>
                  <el-form-item label="价格"><el-input-number v-model="form.price" :min="0.01" :precision="2" /></el-form-item>
                  <el-form-item label="来源ID"><el-input v-model="form.item_id" class="yd-mono" style="width:200px;" placeholder="竞品 item_id" /></el-form-item>
                </el-form>
              </template>
            </div>
          </el-col>
          <el-col :span="12">
            <div class="yd-card">
              <div class="yd-card-title">② AI 风控闸门</div>
              <div v-if="!gate" style="color:#9A9EB8;font-size:13px;">解析后自动检查；也可手动复查。</div>
              <template v-else>
                <el-result v-if="gate.ok" icon="success" title="通过风控检查"
                  :sub-title="gate.tier === 'ai' ? 'AI 判定合规' : '词表未命中'" style="padding:14px 0;" />
                <el-result v-else-if="gate.ok === null" icon="warning" title="风控服务不可达" :sub-title="gate.reason" style="padding:14px 0;" />
                <el-result v-else icon="error" title="⚠ 命中风控" :sub-title="`${gate.category || '违规'}：${gate.reason || '敏感内容'}`" style="padding:14px 0;" />
              </template>
              <el-button size="small" :disabled="!form.title" :loading="gateLoading" @click="runGate">重新检查</el-button>
            </div>
            <div class="yd-card" style="margin-top:14px;">
              <div class="yd-card-title">③ AI 文案改写</div>
              <el-input v-model="form.description" type="textarea" :rows="5" placeholder="描述（可 AI 生成或手写）" />
              <div style="margin-top:8px;">
                <el-button size="small" type="primary" :loading="copyLoading" :disabled="!form.title" @click="runAiCopy">✨ AI 生成标题+描述</el-button>
              </div>
            </div>
            <div class="yd-card" style="margin-top:14px;">
              <div class="yd-card-title">④ 存为草稿商品</div>
              <el-button type="primary" :disabled="!form.title" :loading="saving" @click="saveDraft">存草稿并去补图发布 →</el-button>
              <div style="color:#9A9EB8;font-size:12px;margin-top:8px;">草稿=下架态本地商品；到发布表单上传图片后即可发布。</div>
            </div>
          </el-col>
        </el-row>
      </el-tab-pane>
    </el-tabs>

    <!-- 违禁词库（ROADMAP P0.2：提交上架前服务端硬阻断命中词） -->
    <el-dialog v-model="wordsDlg" title="🚫 违禁词库（上架硬阻断）" width="520px">
      <div style="color:#9A9EB8;font-size:12px;margin-bottom:8px;">
        每行一个词。提交上架时，标题/描述命中任意词会被直接阻断（不可强制发布绕过）。词库来自运营调研：极限词/引流词/平台敏感词。误伤的词删掉即可。
      </div>
      <el-input v-model="wordsText" type="textarea" :rows="14" placeholder="每行一个违禁词" spellcheck="false" />
      <template #footer>
        <el-button @click="wordsDlg = false">取消</el-button>
        <el-button type="primary" :loading="wordsBusy" @click="saveWords">保存词库</el-button>
      </template>
    </el-dialog>

    <!-- 主图查重（ROADMAP P0.5：防闲鱼重复铺货判定） -->
    <el-dialog v-model="phashDlg" title="🖼 主图查重（防重复铺货）" width="640px">
      <el-alert v-if="phashData && !phashData.group_count" type="success" :closable="false"
        title="全库无相似主图 ✅" :description="`共索引 ${phashData.total_images || 0} 张商品图`" />
      <template v-if="phashData && phashData.group_count">
        <el-alert type="warning" :closable="false" style="margin-bottom:12px;"
          :title="`发现 ${phashData.group_count} 组相似主图（${phashData.total_images} 张图）`"
          description="闲鱼以主图 MD5+视觉相似判定重复铺货，同款≥3触发限流。发布时已自动轮换主图规避；下列组建议人工换底图（不同底图，不是加水印）。" />
        <div style="max-height:400px;overflow-y:auto;">
          <div v-for="(g, i) in (phashData.groups || []).slice(0, 30)" :key="i"
            style="border:1px solid #ECEBF5;border-radius:10px;padding:10px 12px;margin-bottom:8px;font-size:12.5px;">
            <b style="color:#E8734A;">组 {{ i + 1 }} · {{ g.count }} 张相似</b>
            <div v-for="p in g.group" :key="p" style="color:#9A9EB8;margin-top:2px;" class="yd-mono">{{ p }}</div>
          </div>
          <div v-if="(phashData.groups || []).length > 30" style="color:#9A9EB8;font-size:12px;text-align:center;">
            仅显示前 30 组（共 {{ phashData.groups.length }} 组）
          </div>
        </div>
      </template>
      <div v-else style="color:#9A9EB8;font-size:13px;">扫描中… 首次会对全库图片计算感知哈希，可能需要几十秒。</div>
      <template #footer>
        <el-button @click="phashDlg = false">关闭</el-button>
        <el-button :loading="phashBusy" @click="openPhash">重新扫描</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import http from '../../api';

const tab = ref('pan');
const router = useRouter();

/* 前置自检（三件套） */
const pre = ref({});
async function loadPre() {
  try { pre.value = await http.get('/publish/preflight'); } catch { pre.value = {}; }
}
loadPre();

/* ============ Tab1：网盘上架 ============ */
const panStatus = ref({ xyOnline: false, quarkLoggedIn: false });
const entries = ref([]);
const hideListed = ref(false);
const listedNames = ref(new Set());
const listedFids = ref(new Set());   // 已上架的文件名集合（去后缀）

/* 加载商品标题集合（判断"已上架"用） */
async function loadListedNames() {
  const names = new Set();
  // 分页拉全部在售商品标题（API 单页上限 100）
  try {
    for (let pg = 1; pg <= 5; pg++) {
      const d = await http.get('/product/product', { params: { page: pg, limit: 100, type: 1 } });
      const list = (d && d.list) || [];
      if (!list.length) break;
      for (const p of list) {
        const t = (p.store_name || '').trim();
        if (t) {
          names.add(t);
          const bare = t.replace(/^【[^】]*】/, '').replace(/\s*线上阅读版\s*$/, '').trim();
          if (bare) names.add(bare);
        }
      }
      if (list.length < 100) break;
    }
  } catch {}
  // xy 档案原始文件名
  try {
    const archNames = await http.get('/publish/listed_names');
    for (const n of (archNames || [])) {
      if (n && n !== '网盘内容') {  // 跳过网盘直选的通用名
        const bare = stripExt(n);
        if (bare && bare.length > 3) names.add(bare);
      }
    }
  } catch {}
  // 加载 fid + 发货文案中的原始文件名
  try {
    const fd = await http.get('/publish/listed_fids');
    if (fd && fd.fids) {
      for (const fid of Object.keys(fd.fids)) listedFids.value.add(fid);
    }
    if (fd && fd.names) {
      for (const n of fd.names) {
        if (n && n.length > 2) names.add(n.trim());
      }
    }
  } catch {}
  listedNames.value = names;
}

/* 判断网盘文件是否已上架：文件名（去后缀）在商品标题/上架记录中 */
const stripExt = (name) => name.replace(/\.(pdf|epub|mobi|azw3?|txt|docx?|rar|zip|7z)$/i, '').trim();
/* 归一化：剥书名号《》和重复下载后缀 (1)/（2）等，"《处世魔方》"→"处世魔方"、"xxx(1)"→"xxx" */
const normName = (name) => stripExt(name)
  .replace(/^[《<「『"'\s]+/, '').replace(/[》>」』"'\s]+$/, '')
  .replace(/[(（]\d+[)）]\s*$/, '')
  .trim();
function isListed(e) {
  if (e.dir) return false;
  // 1. fid 精确匹配（最可靠）
  if (e.fid && listedFids.value.has(e.fid)) return true;
  // 2. 文件名模糊匹配
  const bare = normName(e.name);
  if (!bare || bare.length < 3) return false;
  for (const t of listedNames.value) {
    if (!t || t.length < 3) continue;
    const cleanT = t.replace(/^【[^】]*】/, '').trim();
    // 双向包含：商品名含文件名 OR 文件名含商品名（去前缀），双方都归一化后再比
    const normT = normName(t);
    if (t.includes(bare) || cleanT.includes(bare) || bare.includes(cleanT)
        || normT.includes(bare) || bare.includes(normT)) return true;
  }
  return false;
}

const visibleEntries = computed(() => hideListed.value ? entries.value.filter((e) => !isListed(e)) : entries.value);
const listedCount = computed(() => entries.value.filter((e) => isListed(e)).length);
const crumbs = ref([]);
const browsing = ref(false);
const list = ref([]);
const force = ref(false);
// P0.4 来源标注：统一默认 + 每行可改
const batchSource = ref('self_scan');
const sourceTypes = ref({ self_scan: '自扫描', public_scan: '公有域扫描', collated: '点校本', modern_reprint: '现代整理影印', database: '数据库' });
const sourceAllowed = ref(['self_scan', 'public_scan']);
(async () => {
  const d = await http.get('/compliance/source_types').catch(() => null);
  if (d) { sourceTypes.value = d.types || sourceTypes.value; sourceAllowed.value = d.allowed || sourceAllowed.value; }
})();
function applySourceAll(v) { list.value.forEach((x) => { x.source = v; }); }
const intervalCfg = reactive({ minMin: 25, maxMin: 40, window_start: 9, window_end: 23, daily_cap: 30 });
async function loadInterval() {
  try {
    const d = await http.get('/publish/interval');
    // 服务端单位=秒，界面按分钟展示
    intervalCfg.minMin = Math.max(1, Math.round((Number(d.min) || 1500) / 60));
    intervalCfg.maxMin = Math.max(intervalCfg.minMin, Math.round((Number(d.max) || 2400) / 60));
    intervalCfg.window_start = Number(d.window_start ?? 9);
    intervalCfg.window_end = Number(d.window_end ?? 23);
    intervalCfg.daily_cap = Number(d.daily_cap ?? 30);
  } catch {}
}
async function saveInterval() {
  try {
    await http.post('/publish/interval', {
      min: intervalCfg.minMin * 60, max: Math.max(intervalCfg.minMin, intervalCfg.maxMin) * 60,
      window_start: intervalCfg.window_start, window_end: intervalCfg.window_end,
      daily_cap: intervalCfg.daily_cap,
    });
    ElMessage.success('发布节奏已保存（间隔/窗口/日限）');
  } catch (e) { ElMessage.error('保存失败'); }
}

/* 违禁词库（ROADMAP P0.2：提交上架前服务端会硬阻断命中词） */
const wordsDlg = ref(false);
const wordsText = ref('');
const wordsBusy = ref(false);
async function openWords() {
  wordsDlg.value = true;
  if (!wordsText.value) {
    try { const d = await http.get('/compliance/words'); wordsText.value = (d.words || []).join('\n'); } catch {}
  }
}
async function saveWords() {
  wordsBusy.value = true;
  try {
    const d = await http.post('/compliance/words', { words: wordsText.value.split('\n') });
    ElMessage.success(`词库已保存（${d.count} 个词）`);
    wordsDlg.value = false;
    /* P0.2: 同步到 xy —— AI 文案生成后的自动扫描重写用同一份词表(xy 离线时仅存本地) */
    http.post('/pan/publish/words_sync').then((s) => {
      if (s && s.ok) ElMessage.success(`词库已同步到 xy（${s.count} 个词，AI 文案自动扫描启用）`);
      else ElMessage.warning('词库已存本地，但 xy 离线未能同步——xy 在线后再保存一次即可');
    }).catch(() => {});
  } catch (e) { ElMessage.error('保存失败'); }
  finally { wordsBusy.value = false; }
}

/* 主图查重（ROADMAP P0.5） */
const phashDlg = ref(false);
const phashBusy = ref(false);
const phashData = ref(null);
async function openPhash() {
  phashDlg.value = true;
  phashBusy.value = true;
  try {
    phashData.value = await http.get('/pan/phash_report', { timeout: 200000 });
  } catch (e) {
    ElMessage.error('查重失败：' + String(e?.message || e).slice(0, 100));
    phashData.value = null;
  } finally { phashBusy.value = false; }
}
const gateBusy = ref(false);
const submitting = ref(false);
const task = ref(null);
const taskLog = ref('');
let pollTimer = null;
let collectAlive = true;
function stopTaskPoll() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
onUnmounted(() => {
  collectAlive = false;
  stopTaskPoll();
});

const passCount = computed(() => list.value.filter((x) => x.gate && x.gate.ok).length);

async function loadStatus() {
  try { panStatus.value = await http.get('/pan/status'); } catch { /* ignore */ }
  loadListedNames();
  loadInterval();
  if (panStatus.value.xyOnline && panStatus.value.quarkLoggedIn && !entries.value.length) browse('0');
}

async function browse(fid, name) {
  browsing.value = true;
  try {
    const d = await http.get('/pan/files', { params: { parent: fid } });
    entries.value = d.entries || [];
    if (name !== undefined) crumbs.value.push({ fid, name });
    else if (fid !== '0') {
      const idx = crumbs.value.findIndex((c) => c.fid === fid);
      if (idx >= 0) crumbs.value = crumbs.value.slice(0, idx + 1);
    } else crumbs.value = [];
    // 文件夹统计：异步加载不阻塞列表（xy 端缓存 24h，首次进大目录会逐个现算）
    folderStats.value = {};
    if (entries.value.some((e) => e.dir)) loadStats(fid);
  } finally { browsing.value = false; }
}

const folderStats = ref({});
const statsBusy = ref(false);
let statsSeq = 0;
async function loadStats(fid) {
  const seq = ++statsSeq;
  statsBusy.value = true;
  try {
    const d = await http.get('/pan/folder_stats', { params: { parent: fid }, timeout: 150000 });
    if (seq !== statsSeq) return;   // 已切到别的目录，丢弃过期响应
    folderStats.value = d.stats || {};
  } catch { /* 统计失败不影响选文件 */ }
  finally { if (seq === statsSeq) statsBusy.value = false; }
}

function fmtBytes(b) {
  if (!b && b !== 0) return '?';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(1) + ' GB';
  if (b >= 1024 ** 2) return Math.round(b / 1024 ** 2) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

function addToList(e) {
  if (list.value.some((x) => x.fid === e.fid)) { ElMessage.info('已在清单中'); return; }
  list.value.push({ fid: e.fid, name: e.name, dir: !!e.dir, price: 1, gate: null, title: '', desc: '', aiBusy: false, source: batchSource });
}

async function gateAll() {
  gateBusy.value = true;
  try {
    for (const it of list.value) {
      if (it.gate && it.gate.ok) continue;
      try { it.gate = await http.post('/collect/ai_gate', { name: it.name, desc: '' }); }
      catch { it.gate = { ok: null, reason: '服务不可达' }; }
    }
    const blocked = list.value.filter((x) => x.gate && x.gate.ok === false).length;
    if (blocked) ElMessage.warning(`${blocked} 项命中风控（标红，可移除或忽略）`);
    else ElMessage.success('全部通过 AI 风控');
  } finally { gateBusy.value = false; }
}

async function aiOne(row) {
  row.aiBusy = true;
  try {
    const d = await http.post('/collect/ai_copy', { name: row.name });
    if (d.title) row.title = d.title;
    if (d.description) row.desc = d.description;
    row.gate = await http.post('/collect/ai_gate', { name: row.title || row.name, desc: row.desc });
    ElMessage.success('AI 文案已生成（可手改标题）');
  } finally { row.aiBusy = false; }
}

function applyPriceAll() {
  if (!list.value.length) return;
  const p = list.value[0].price;
  list.value.forEach((x) => { x.price = p; });
  ElMessage.success(`已统一价格为 ¥${p}`);
}

async function submit() {
  if (!passCount.value) { ElMessage.warning('没有通过 AI 风控的项（先点「全部 AI 风控检测」）'); return; }
  submitting.value = true;
  try {
    const batch = list.value
      .filter((x) => x.gate && x.gate.ok)
      .map((x) => ({ name: x.name, quark_name: x.name, quark_fid: x.fid, price: Number(x.price) || 1, source: x.source || 'self_scan', ...(x.title ? { title: x.title } : {}), ...(x.desc ? { desc: x.desc } : {}) }));
    await http.post('/publish/submit', { batch, price: batch[0]?.price ?? 1, force: force.value });
    if (!collectAlive) return;
    ElMessage.success('已提交上架流水线（xy 执行：风控间隔→发布→回写）');
    pollTask();
  } catch (e) {
    ElMessage.error(String(e?.message || e).slice(0, 150));
  } finally { submitting.value = false; }
}

function pollTask() {
  stopTaskPoll();
  if (!collectAlive) return;
  const timer = setInterval(async () => {
    if (!collectAlive) { clearInterval(timer); if (pollTimer === timer) pollTimer = null; return; }
    try {
      const d = await http.get('/publish/task');
      if (!collectAlive) return;
      if (d && typeof d === 'object') {
        task.value = d;
        const logs = d.logs || d.log || [];
        taskLog.value = Array.isArray(logs) ? logs.slice(-14).join('\n') : String(logs).slice(-600);
        if (d.phase === 'done' || d.phase === 'failed') {
          clearInterval(timer);
          if (pollTimer === timer) pollTimer = null;
        }
      }
    } catch { /* xy 短暂不可达继续轮询 */ }
  }, 3000);
  pollTimer = timer;
}

/* ============ Tab2：竞品采集（原逻辑） ============ */
const raw = ref('');
const parsing = ref(false);
const parsed = ref(false);
const gate = ref(null);
const gateLoading = ref(false);
const copyLoading = ref(false);
const saving = ref(false);
const form = reactive({ title: '', price: 9.9, item_id: '', description: '' });

async function doParse() {
  parsing.value = true;
  try {
    const d = await http.post('/collect/parse', { text: raw.value });
    if (!d.parse_ok) { ElMessage.warning('未解析出标题/链接——请粘贴完整分享内容，或直接手填标题'); parsed.value = true; return; }
    form.title = d.title || '';
    form.price = d.price || 9.9;
    form.item_id = d.item_id || '';
    parsed.value = true;
    ElMessage.success(`解析成功：${form.title.slice(0, 20)}${form.price ? ' ¥' + form.price : ''}`);
    runGate();
  } finally { parsing.value = false; }
}
async function runGate() {
  if (!form.title) return;
  gateLoading.value = true;
  try { gate.value = await http.post('/collect/ai_gate', { name: form.title, desc: form.description }); }
  finally { gateLoading.value = false; }
}
async function runAiCopy() {
  copyLoading.value = true;
  try {
    const d = await http.post('/collect/ai_copy', { name: form.title });
    if (d.title) form.title = d.title;
    if (d.description) form.description = d.description;
    ElMessage.success('AI 文案已生成（可再手改）');
    runGate();
  } finally { copyLoading.value = false; }
}
async function saveDraft() {
  saving.value = true;
  try {
    const d = await http.post('/collect/save_draft', { ...form });
    ElMessage.success('草稿已保存，正在跳转发布表单补图');
    router.push(d.next);
  } finally { saving.value = false; }
}
function clearAll() {
  raw.value = ''; parsed.value = false; gate.value = null;
  Object.assign(form, { title: '', price: 9.9, item_id: '', description: '' });
}

loadStatus();
</script>
