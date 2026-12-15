<template>
  <el-drawer v-model="visible" :title="`发货配置 · ${goodsName}`" size="620px" destroy-on-close>
    <div style="padding:0 6px;" v-loading="loading">
      <el-alert v-if="!form" type="warning" :closable="false" title="该商品尚未配置发货" description="选择发货通道后保存，自动发货引擎将按此配置执行。" style="margin-bottom:14px;" />
      <el-alert v-if="loadError" type="error" :closable="false" :title="'加载失败：' + loadError" style="margin-bottom:14px;" />

      <!-- 发货通道 -->
      <div class="yd-form-sec">
        <div class="t">发货通道（二选一）</div>
        <el-radio-group v-model="channel" style="margin-bottom:14px;">
          <el-radio-button value="cdk">卡卷通道</el-radio-button>
          <el-radio-button value="wp">网盘通道</el-radio-button>
        </el-radio-group>

        <template v-if="channel === 'wp'">
          <el-form-item label="网盘类型">
            <el-select v-model="form.disk_type" style="width:200px;">
              <el-option v-for="(name, id) in diskTypes" :key="id" :label="name" :value="Number(id)" />
            </el-select>
            <el-button style="margin-left:10px;" :icon="FolderOpened" @click="openPanPicker">从网盘选取</el-button>
          </el-form-item>
          <el-form-item label="内容模板">
            <el-input v-model="form.wp_txt" type="textarea" :rows="3" placeholder="夸克网盘：https://... 提取码：xxxx" />
          </el-form-item>
          <el-form-item v-if="form.share_url" label="来源分享">
            <div style="font-size:12px;color:var(--yd-ink-2);">
              <span class="yd-mono">{{ form.share_url }}</span>
              <span v-if="form.pan_fid" style="margin-left:8px;">fid: {{ form.pan_fid.slice(0, 12) }}…</span>
            </div>
          </el-form-item>
        </template>
        <template v-else>
          <el-form-item label="卡卷类型">
            <el-select v-model="form.cdk_type_id" style="width:260px;" placeholder="选择卡卷类型">
              <el-option v-for="t in cdkTypes" :key="t.id" :label="`${t.name}（剩 ${t.unused} 张）`" :value="t.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="发送数量">
            <el-input-number v-model="form.cdk_send_num" :min="1" :max="50" />
            <span style="margin-left:10px;color:#9A9EB8;">每件商品发送的卡密张数</span>
          </el-form-item>
          <el-form-item label="通道文本">
            <el-input v-model="form.cdk_txt" placeholder="可选，发送时附加的说明文本" />
          </el-form-item>
        </template>
      </div>

      <!-- 限购 -->
      <div class="yd-form-sec">
        <div class="t">限购设置</div>
        <el-form-item label="限购总量">
          <el-input-number v-model="purchase.quantity" :min="0" />
          <span style="margin-left:8px;color:#9A9EB8;">0 = 不限</span>
        </el-form-item>
        <el-form-item label="时间窗(小时)">
          <el-input-number v-model="purchase.time_limit" :min="0" />
          <span style="margin-left:8px;color:#9A9EB8;">限购统计窗口，兼作待付款超时时长</span>
        </el-form-item>
        <el-form-item label="超时自动关单">
          <el-switch v-model="purchase.auto_close" :active-value="1" :inactive-value="0" />
          <span style="margin-left:8px;color:#9A9EB8;">待付款超过「时间窗」时长自动关闭（与限购共用同一时长）</span>
        </el-form-item>
      </div>

      <!-- 卡片样式 / 追加 -->
      <div class="yd-form-sec">
        <div class="t">发货消息样式</div>
        <el-form-item label="卡密卡片样式">
          <el-switch v-model="cardCfg.open" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <template v-if="cardCfg.open">
          <el-form-item label="卡号头文案">
            <el-input v-model="cardCfg.card_header" placeholder="如：卡号信息" style="width:220px;" />
          </el-form-item>
          <el-form-item label="密码头文案">
            <el-input v-model="cardCfg.password_header" placeholder="如：请及时保存" style="width:220px;" />
          </el-form-item>
        </template>
        <el-form-item label="追加内容">
          <el-switch v-model="form.addendum_state" :active-value="true" :inactive-value="false" />
        </el-form-item>
        <el-form-item v-if="form.addendum_state" label="追加文本">
          <el-input v-model="form.addendum_txt" type="textarea" :rows="2" placeholder="发货消息末尾附加的话术" />
        </el-form-item>
      </div>

      <!-- 发货凭证 -->
      <div class="yd-form-sec">
        <div class="t">发货凭证与售后</div>
        <el-form-item label="发货凭证">
          <el-switch v-model="evidence.open" :active-value="1" :inactive-value="0" />
          <span style="margin-left:8px;color:#9A9EB8;">发货时附加的文本/截图证明</span>
        </el-form-item>
        <el-form-item v-if="evidence.open" label="凭证文本">
          <el-input v-model="evidence.txt" />
        </el-form-item>
        <el-form-item v-if="evidence.open" label="凭证图片">
          <div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <div v-for="(img, i) in evidence.images" :key="i" style="position:relative;width:72px;height:72px;">
                <el-image :src="img" fit="cover" style="width:72px;height:72px;border-radius:6px;" :preview-src-list="evidence.images" :initial-index="i" />
                <el-button size="small" circle type="danger" :icon="Delete" style="position:absolute;right:-7px;top:-7px;" @click="evidence.images.splice(i, 1)" />
              </div>
              <el-upload :show-file-list="false" :http-request="uploadEvidence" accept="image/*">
                <div style="width:72px;height:72px;border:1px dashed #c9cbe0;border-radius:6px;display:grid;place-items:center;color:#9A9EB8;cursor:pointer;">
                  <el-icon><Plus /></el-icon>
                </div>
              </el-upload>
            </div>
            <div style="color:#9A9EB8;font-size:12px;margin-top:6px;">发货时随消息附带的截图证明（走素材库上传）</div>
          </div>
        </el-form-item>
        <el-form-item label="好评送礼">
          <el-switch v-model="gift.open" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <template v-if="gift.open">
          <el-form-item label="送礼内容">
            <el-input v-model="gift.wp_txt" type="textarea" :rows="2" placeholder="买家好评后追加发送的网盘链接/文本" />
          </el-form-item>
        </template>
        <el-form-item label="售罄自动下架">
          <el-switch v-model="form.auto_offshelf" :active-value="1" :inactive-value="0" />
        </el-form-item>
      </div>

      <!-- 高级模式：规格模板 / 自定义表单 -->
      <div class="yd-form-sec">
        <div class="t">高级模式</div>
        <el-form-item label="启用高级模式">
          <el-switch v-model="form.senior_open" :active-value="1" :inactive-value="0" />
          <span style="margin-left:8px;color:#9A9EB8;font-size:12px;">启用规格/自定义表单，买家下单需填写</span>
        </el-form-item>
        <template v-if="form.senior_open">
          <el-form-item label="规格模板">
            <el-select v-model="specRuleId" placeholder="选择规格模板（get_rule）" style="width:280px;" @change="applySpecRule">
              <el-option v-for="r in specRules" :key="r.id" :label="r.rule_name" :value="r.id" />
            </el-select>
            <el-button link type="primary" style="margin-left:8px;" @click="clearSpec">清除规格</el-button>
          </el-form-item>
          <el-form-item v-if="specRows.length" label="规格预览">
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div v-for="row in specRows" :key="row.value" style="background:#F7F7FD;border-radius:6px;padding:6px 12px;font-size:12.5px;">
                <b>{{ row.value }}</b>：<span style="color:var(--yd-ink-2);">{{ row.detail.join(' / ') }}</span>
              </div>
            </div>
          </el-form-item>
          <el-form-item label="自定义表单">
            <div style="width:100%;">
              <div v-for="(f, i) in customForm" :key="i" style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
                <el-input v-model="f.label" placeholder="字段名，如：游戏账号" style="width:220px;" />
                <el-switch v-model="f.required" active-text="必填" />
                <el-button link type="danger" :icon="Delete" @click="customForm.splice(i, 1)" />
              </div>
              <el-button size="small" :icon="Plus" @click="customForm.push({ label: '', required: true })">添加字段</el-button>
            </div>
          </el-form-item>
        </template>
      </div>

      <div style="text-align:right;">
        <el-button v-if="loadError" :loading="loading" @click="open(goodsId, goodsName)">重试加载</el-button>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="loading || !!loadError || saving" @click="save">保存配置</el-button>
      </div>
    </div>

    <!-- 从网盘选取弹窗（Part 1） -->
    <el-dialog v-model="panVisible" title="从网盘选取发货内容" width="600px" append-to-body>
      <div v-loading="panLoading">
        <template v-if="panStatus.xyOnline === false">
          <el-alert type="warning" :closable="false" title="网盘连接器离线"
            description="请先启动 xy 控制台（网页控制台.bat）。也可直接手动粘贴网盘链接到内容模板。" style="margin-bottom:12px;" />
        </template>
        <template v-else-if="!panStatus.quarkLoggedIn">
          <el-alert type="warning" :closable="false" title="夸克未登录"
            description="请到「网盘管理」页扫码登录夸克后再选取文件。" style="margin-bottom:12px;" />
        </template>
        <template v-else>
          <div style="margin-bottom:10px;display:flex;align-items:center;gap:8px;">
            <span style="color:var(--yd-ink-2);font-size:13px;">当前目录：</span>
            <el-breadcrumb separator="/">
              <el-breadcrumb-item><a @click="browse('0')">根目录</a></el-breadcrumb-item>
              <el-breadcrumb-item v-for="c in crumbs" :key="c.fid">{{ c.name }}</el-breadcrumb-item>
            </el-breadcrumb>
          </div>
          <div style="max-height:320px;overflow-y:auto;border:1px solid #ECEBF5;border-radius:10px;">
            <div v-for="e in panEntries" :key="e.fid"
              @click="e.dir ? browse(e.fid, e.name) : (selectedEntry = e)"
              :style="{
                padding: '9px 14px', display: 'flex', alignItems: 'center', gap: '10px',
                cursor: 'pointer', borderBottom: '1px solid #F4F4FA',
                background: selectedEntry && selectedEntry.fid === e.fid ? '#F3F1FE' : '',
              }">
              <el-icon :color="e.dir ? '#FFB020' : '#6C5CE7'"><component :is="e.dir ? 'Folder' : 'Document'" /></el-icon>
              <span style="flex:1;">{{ e.name }}</span>
              <span style="color:#9A9EB8;font-size:12px;">{{ e.dir ? '文件夹' : (e.size_mb != null ? e.size_mb + ' MB' : '') }}</span>
              <el-button v-if="e.dir" link type="primary" size="small" @click.stop="selectedEntry = e">选定此文件夹</el-button>
            </div>
            <div v-if="!panEntries.length" style="padding:20px;text-align:center;color:#9A9EB8;">空目录</div>
          </div>
          <div style="margin-top:12px;display:flex;align-items:center;gap:10px;">
            <el-button v-if="crumbs.length" @click="browse(parentStack[parentStack.length - 2]?.fid || '0')">返回上级</el-button>
            <div style="flex:1;"></div>
            <span v-if="selectedEntry" style="font-size:13px;">已选：{{ selectedEntry.dir ? '📁' : '📄' }} {{ selectedEntry.name }}</span>
            <el-button type="primary" :disabled="!selectedEntry" :loading="shareLoading" @click="makeShare">生成发货链接</el-button>
          </div>
          <el-alert v-if="shareErr" type="error" :closable="false" :title="shareErr" style="margin-top:10px;" />
        </template>
      </div>
    </el-dialog>
  </el-drawer>
</template>

<script setup>
import { ref, reactive, computed } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Plus, Delete, FolderOpened } from '@element-plus/icons-vue';
import http from '../../api';

const emit = defineEmits(['saved']);
const visible = ref(false);
const loading = ref(false);
const saving = ref(false);
const goodsId = ref('');
const goodsName = ref('');
const cdkTypes = ref([]);
const diskTypes = { 1: '夸克网盘', 2: '百度网盘', 3: '阿里云盘', 4: '天翼云盘', 5: '迅雷云盘' };

const defaultForm = () => ({
  disk_type: 1, wp_txt: '', cdk_txt: '', xm_cdkname: '',
  cdk_type_id: null, cdk_send_num: 1,
  addendum_state: false, addendum_txt: '', auto_offshelf: 0,
  senior_open: 0, senior_state: false, close_pending_update: false,
  is_show: 0, wp_start_name: '', cdk_start_name: '', cdkChange: false,
  pan_fid: '', share_url: '',   // xy 网盘直选元数据
  spec: '', spec_type: 0,
});
const defaultPurchase = () => ({ quantity: 0, time_limit: 0, auto_close: 0 });
const defaultEvidence = () => ({ open: 0, txt: '', images: [] });
const defaultGift = () => ({ open: 0, disk_type: 1, wp_txt: '', cdk_txt: '', cdk_name: '', cdk_send_num: 1 });
const defaultCardCfg = () => ({ open: 0, card_mode: 'password_only', card_header: '', password_header: '' });
const form = reactive(defaultForm());
const purchase = reactive(defaultPurchase());
const evidence = reactive(defaultEvidence());
const gift = reactive(defaultGift());
const cardCfg = reactive(defaultCardCfg());
let loadSeq = 0;
const loadError = ref('');

function resetForms() {
  Object.assign(form, defaultForm());
  Object.assign(purchase, defaultPurchase());
  Object.assign(evidence, defaultEvidence());
  Object.assign(gift, defaultGift());
  Object.assign(cardCfg, defaultCardCfg());
  specRules.value = [];
  specRuleId.value = null;
  specRows.value = [];
  customForm.value = [];
}

/* 高级模式 */
const specRules = ref([]);
const specRuleId = ref(null);
const specRows = ref([]);
const customForm = ref([]);

function applySpecRule(id) {
  const rule = specRules.value.find((r) => r.id === id);
  specRows.value = rule ? (rule.rule_value || []) : [];
  form.spec = JSON.stringify(specRows.value);
  form.spec_type = specRows.value.length ? 1 : 0;
}
function clearSpec() {
  specRuleId.value = null;
  specRows.value = [];
  form.spec = '';
  form.spec_type = 0;
}

async function uploadEvidence(opt) {
  const fd = new FormData();
  fd.append('file', opt.file);
  fd.append('pid', '0');
  const d = await http.post('/file/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  evidence.images.push(d.url);
  ElMessage.success('凭证图已上传');
}

/* ============ 从网盘选取（xy 网盘直选，Part 1） ============ */
const panVisible = ref(false);
const panLoading = ref(false);
const panStatus = ref({ xyOnline: false, quarkLoggedIn: false });
const panEntries = ref([]);
const crumbs = ref([]);            // 面包屑 [{fid,name}]
const parentStack = ref([{ fid: '0', name: '根目录' }]);
const selectedEntry = ref(null);
const shareLoading = ref(false);
const shareErr = ref('');

/* N8-①：分享有效期文案跟随网盘管理配置，不再硬编码「永久有效」 */
const panExpireDays = ref(0);

async function openPanPicker() {
  panVisible.value = true;
  shareErr.value = '';
  selectedEntry.value = null;
  // N8-②：每次打开重置到根目录拉最新列表，不再复用上次会话的旧目录缓存
  panEntries.value = [];
  crumbs.value = [];
  parentStack.value = [{ fid: '0', name: '根目录' }];
  try {
    panStatus.value = await http.get('/pan/status');
  } catch { panStatus.value = { xyOnline: false, quarkLoggedIn: false }; }
  try {
    const pc = await http.get('/pan/config');
    panExpireDays.value = Number(pc?.expire_days ?? 0);
  } catch { panExpireDays.value = 0; }
  if (panStatus.value.xyOnline && panStatus.value.quarkLoggedIn) {
    browse('0');
  }
}

async function browse(fid, name) {
  panLoading.value = true;
  selectedEntry.value = null;
  try {
    const d = await http.get('/pan/files', { params: { parent: fid } });
    panEntries.value = d.entries || [];
    if (name !== undefined) {
      crumbs.value.push({ fid, name });
      parentStack.value.push({ fid, name });
    } else if (fid !== '0') {
      // 面包屑/返回上级
      const idx = parentStack.value.findIndex((c) => c.fid === fid);
      if (idx >= 0) {
        parentStack.value = parentStack.value.slice(0, idx + 1);
        crumbs.value = parentStack.value.slice(1);
      }
    } else {
      crumbs.value = [];
      parentStack.value = [{ fid: '0', name: '根目录' }];
    }
  } finally { panLoading.value = false; }
}

async function makeShare() {
  if (!selectedEntry.value) return;
  shareLoading.value = true;
  shareErr.value = '';
  try {
    const d = await http.post('/pan/share', {
      fid: selectedEntry.value.fid,
      title: goodsName.value || selectedEntry.value.name,
    });
    // 回填：模板（提取码行按有无省略）+ 元数据
    const lines = [
      `【${goodsName.value || selectedEntry.value.name}】感谢购买！`,
      `链接：${d.share_url}`,
    ];
    if (d.passcode) lines.push(`提取码：${d.passcode}`);
    lines.push(panExpireDays.value > 0
      ? `分享有效期 ${panExpireDays.value} 天，建议先转存到自己网盘～`
      : '永久有效，建议先转存到自己网盘～');
    form.wp_txt = lines.join('\n');
    form.pan_fid = d.fid;
    form.share_url = d.share_url;
    ElMessage.success('发货链接已生成并填充模板');
    panVisible.value = false;
  } catch (e) {
    shareErr.value = e?.message || '生成分享失败';
  } finally { shareLoading.value = false; }
}

const channel = computed({
  get: () => (form.disk_type > 0 ? 'wp' : 'cdk'),
  set: (v) => { form.disk_type = v === 'wp' ? 1 : 0; },
});

const parse = (v, dft) => {
  if (v === undefined || v === null || v === '') return { ...dft };
  if (typeof v === 'object') return { ...dft, ...v };
  try { return { ...dft, ...JSON.parse(v) }; } catch { return { ...dft }; }
};

async function open(id, name) {
  const seq = ++loadSeq;
  goodsId.value = id;
  goodsName.value = name;
  visible.value = true;
  loadError.value = '';
  resetForms();
  loading.value = true;
  try {
    const types = await http.get('/card/card_type');
    const d = await http.get(`/product/product/${id}`);
    if (seq !== loadSeq) return;
    cdkTypes.value = Array.isArray(types) ? types : [];
    const cfg = d?.delivery_config;
    Object.assign(form, {
      disk_type: cfg?.disk_type ?? 1, wp_txt: cfg?.wp_txt || '', cdk_txt: cfg?.cdk_txt || '',
      xm_cdkname: cfg?.xm_cdkname || '', cdk_type_id: cfg?.cdk_type_id ?? null,
      cdk_send_num: cfg?.cdk_send_num ?? 1,
      addendum_state: !!cfg?.addendum_state, addendum_txt: cfg?.addendum_txt || '',
      auto_offshelf: cfg?.auto_offshelf ?? 0,
      senior_open: cfg?.senior_open ?? 0, senior_state: !!cfg?.senior_state,
      close_pending_update: !!cfg?.close_pending_update, is_show: cfg?.is_show ?? 0,
      wp_start_name: cfg?.wp_start_name || '', cdk_start_name: cfg?.cdk_start_name || '',
      cdkChange: !!cfg?.cdkChange,
      pan_fid: cfg?.pan_fid || '', share_url: cfg?.share_url || '',
      spec: cfg?.spec || '',
    });
    Object.assign(purchase, parse(cfg?.purchase_limit, defaultPurchase()));
    Object.assign(evidence, parse(cfg?.shipping_evidence, defaultEvidence()));
    if (!Array.isArray(evidence.images)) evidence.images = [];
    Object.assign(gift, parse(cfg?.good_comment_gift, defaultGift()));
    Object.assign(cardCfg, parse(cfg?.card_header_config, defaultCardCfg()));
    // 高级模式回填
    const rules = await http.get('/product/product/get_rule').catch(() => []); // 失败兜底：高级模式模板下拉为空，不阻塞抽屉回填
    if (seq !== loadSeq) return;
    specRules.value = Array.isArray(rules) ? rules : [];
    specRows.value = [];
    specRuleId.value = null;
    try {
      const sp = cfg?.spec ? JSON.parse(cfg.spec) : [];
      if (Array.isArray(sp) && sp.length) specRows.value = sp;
    } catch { /* ignore */ }
    form.spec_type = cfg?.spec_type ?? (specRows.value.length ? 1 : 0);
    customForm.value = Array.isArray(cfg?.custom_form) ? cfg.custom_form.filter((f) => f && f.label) : [];
    if (cfg?.xm_cdkname && cfg?.cdk_type_id == null) {
      const hit = cdkTypes.value.find((t) => t.name === cfg.xm_cdkname);
      if (hit) form.cdk_type_id = hit.id;
    }
  } catch (e) {
    if (seq === loadSeq) loadError.value = String(e?.message || e || '加载失败');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function save() {
  if (loading.value || saving.value || loadError.value) return;
  const seq = loadSeq;
  const id = goodsId.value;
  // P0.3 发货内容违禁词预检（警示不阻断）：网盘文案将原样发给买家，高危词易触发平台处罚
  if (form.wp_txt && form.wp_txt.trim()) {
    try {
      const r = await http.post('/publish/check_text', { title: '', desc: form.wp_txt });
      // 发货内容是发给已付款买家的私信，交付类词汇(网盘/链接/提取码/压缩包等)属正常话术，
      // 只有引流/极限/医疗功效等高危词才警告（上架文案检查仍用全量词表）
      const DELIVERY_OK = /网盘|链接|提取码|压缩|解压|邮箱|数字版|电子|素材|在线|线上|夸克|U盘|硬盘/;
      const hits = ((r && r.hits) || []).filter((w) => !DELIVERY_OK.test(String(w)));
      if (hits.length) {
        await ElMessageBox.confirm(
          `发货内容命中违禁词：${hits.join('、')}。这些词出现在发给买家的消息里可能触发闲鱼虚拟商品风控，建议改用中性表述。仍要保存吗？`,
          '发货内容违禁词警告',
          { confirmButtonText: '仍要保存', cancelButtonText: '回去改', type: 'warning' },
        );
      }
    } catch (e) {
      if (e === 'cancel' || e === 'close') {
        ElMessage.info('已取消保存：请先修改提示的违禁词');
        return;
      }
      ElMessage.error(`保存前检查失败：${e && e.message ? e.message : e}`);
      return;
    }
  }
  if (seq !== loadSeq || !visible.value) return;
  saving.value = true;
  try {
    const res = await http.post('/product/product/0', {
      goods_id: id,
      ...form,
      senior_state: !!form.senior_open,
      pan_fid: form.pan_fid || '',
      share_url: form.share_url || '',
      purchase_limit: JSON.stringify(purchase),
      shipping_evidence: JSON.stringify(evidence),
      good_comment_gift: JSON.stringify(gift),
      card_header_config: JSON.stringify(cardCfg),
      // N8-③：关闭高级模式不再静默清空 custom_form——始终提交当前编辑值，
      // 用户可删除字段来清空；关闭开关只影响买家端是否展示
      custom_form: customForm.value.filter((f) => f.label),
    });
    if (seq !== loadSeq) return;
    ElMessage.success('发货配置已保存');
    // 引擎卡同步结果提示（无规则=人工/Mode B 品属正常，静默）
    if (res?.card_sync?.ok) {
      const ids = (res.card_sync.card_ids || []).join(',');
      ElMessage.success(ids ? `发货文案已同步引擎卡 #${ids}` : '发货配置已保存，引擎卡同步后台执行中');
    } else if (res?.card_sync?.reason && String(res.card_sync.reason).indexOf('无引擎规则') === -1) {
      ElMessage.warning(`引擎卡未同步：${res.card_sync.reason}`);
    }
    visible.value = false;
    emit('saved');
  } finally { saving.value = false; }
}

defineExpose({ open });
</script>
