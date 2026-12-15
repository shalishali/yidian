<template>
  <div class="yd-page">
    <!-- 连接总览：mtop 网页登录 + Ydisks 引擎（发货主体） -->
    <el-row :gutter="14">
      <el-col :span="10">
        <div class="yd-card" style="height:100%;">
          <div class="yd-card-title">闲鱼网页登录（mtop 通道）</div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <el-tag :type="mtop.loggedIn ? 'success' : 'warning'" effect="dark">
              <span class="tag-dot">{{ mtop.loggedIn ? '已登录 · mtop 通道可用' : '未登录' }}</span>
            </el-tag>
            <el-button v-if="!mtop.loggedIn" size="small" type="primary" :loading="mtopLoading" @click="mtopLogin">扫码登录</el-button>
            <!-- 令牌活着≠网页会话活着：商品编辑等 pc 接口需完整会话，随时可重新扫码刷新 -->
            <el-button v-else size="small" type="warning" plain :loading="mtopLoading" @click="mtopLogin">重新扫码（刷新网页会话）</el-button>
          </div>
          <div v-if="mtopGenerating" style="margin-top:12px;display:flex;flex-direction:column;align-items:center;gap:10px;">
            <div style="width:280px;height:280px;border:1px dashed #c9cbe0;border-radius:12px;display:grid;place-items:center;background:#FBFBFE;">
              <div style="text-align:center;color:var(--yd-ink-2);">
                <div style="font-size:26px;" class="el-icon-loading">◌</div>
                <div style="font-size:13px;margin-top:8px;">正在打开闲鱼登录页生成二维码…</div>
                <div style="font-size:11.5px;color:#9A9EB8;margin-top:4px;">首次生成约 10~30 秒，请稍候</div>
              </div>
            </div>
          </div>
          <div v-else-if="mtopError" style="margin-top:12px;">
            <el-alert type="error" :closable="false" :title="'二维码生成失败：' + mtopError" />
            <el-button size="small" type="primary" plain style="margin-top:8px;" @click="mtopLogin">重试</el-button>
          </div>
          <div v-else-if="mtopCode || mtopQr" style="margin-top:12px;display:flex;flex-direction:column;align-items:center;gap:8px;">
            <div style="background:#fff;padding:12px;border-radius:12px;border:1px solid #ECEBF5;box-shadow:0 2px 10px rgba(108,92,231,.10);">
              <canvas v-show="mtopCode" ref="qrCanvas" width="280" height="280" style="width:280px;height:280px;display:block;" />
              <img v-if="mtopQr && !mtopCode" :src="'data:image/png;base64,' + mtopQr" style="width:280px;height:280px;display:block;" alt="登录二维码" />
            </div>
            <div style="color:var(--yd-ink-2);font-size:12.5px;">
              用手机淘宝 / 闲鱼扫一扫 ·
              <b style="color:#E8734A;">{{ mtopCountdown }}s</b> 后自动换码
              <el-button link type="primary" size="small" @click="mtopLogin">换一个</el-button>
            </div>
            <div v-if="mtopQrNote" style="color:#9A9EB8;font-size:11.5px;">{{ mtopQrNote }}</div>
          </div>
          <el-alert v-else-if="!mtop.loggedIn" type="info" :closable="false" style="margin-top:12px;"
            title="扫码登录后 mtop 通道可用（平台擦亮已实测；闲鱼无删除 API——删除为引擎本地+档案，平台侧需闲鱼 App 手动删）" />
          <div style="color:#9A9EB8;font-size:11.5px;margin-top:10px;">
            通道用途：全量在售商品同步（引擎漏拉补齐）、平台擦亮、（规划中）改价。登录态长期保存，过期不影响引擎发货。
          </div>
        </div>
      </el-col>

      <el-col :span="14">
        <div class="yd-card" style="height:100%;">
          <div class="yd-card-title">Ydisks 引擎 · 发货主体</div>
          <div v-loading="ovLoading" style="min-height:220px;">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <el-tag :type="ov.engine_online ? 'success' : 'danger'" effect="dark">
                <span class="tag-dot">{{ ov.engine_online ? '引擎在线' : '引擎离线（经 xy）' }}</span>
              </el-tag>
              <el-tag type="info" effect="plain">账号 {{ ov.cookie_id || '—' }}</el-tag>
              <el-tag :type="ov.item_source === '引擎(不完整)' ? 'danger' : 'info'" effect="plain">
                商品源：{{ ov.item_source || '—' }}
              </el-tag>
              <el-button link type="primary" size="small" @click="loadOverview">刷新</el-button>
            </div>
            <el-descriptions :column="4" border size="small" style="margin-top:14px;">
              <el-descriptions-item label="在售商品">{{ ov.items_synced ?? '—' }}</el-descriptions-item>
              <el-descriptions-item label="自动发货规则">{{ ov.rule_count ?? '—' }}</el-descriptions-item>
              <el-descriptions-item label="发货卡组">{{ ov.card_count ?? '—' }}</el-descriptions-item>
              <el-descriptions-item label="累计订单">{{ ov.orders_synced ?? '—' }}</el-descriptions-item>
              <el-descriptions-item label="累计新单">{{ ov.new_orders_total ?? '—' }}</el-descriptions-item>
              <el-descriptions-item label="最近订单同步">{{ fmt(ov.last_order_sync) }}</el-descriptions-item>
              <el-descriptions-item label="最近商品同步">{{ fmt(ov.last_item_sync) }}</el-descriptions-item>
            </el-descriptions>
            <el-alert v-if="ov.last_error" type="warning" :closable="false" style="margin-top:10px;"
              :title="'最近同步异常：' + ov.last_error" />
            <el-alert v-if="ov.item_source === '引擎(不完整)'" type="error" :closable="false" style="margin-top:10px;"
              title="商品源不完整：引擎漏拉在售商品（实测 166/264），mtop 登录后自动切全量源" />
            <div style="color:#9A9EB8;font-size:11.5px;margin-top:10px;">
              所有真实发货/订单/评价由 Ydisks 引擎执行（凭据只留 xy）；yidian 引擎仅在「接管」商品时介入（Mode B）。
            </div>
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 鱼小铺监控（真实数据，经 Ydisks analytics） -->
    <div class="yd-card" style="margin-top:14px;">
      <div class="yd-card-title">鱼小铺监控</div>
      <el-table :data="yushops" stripe>
        <el-table-column prop="name" label="店铺" width="160" />
        <el-table-column prop="status" label="状态" width="80" />
        <el-table-column label="总订单" width="90">
          <template #default="{ row }">{{ row.total_orders ?? '—' }}</template>
        </el-table-column>
        <el-table-column label="卡组数" width="80">
          <template #default="{ row }">{{ row.total_cards ?? '—' }}</template>
        </el-table-column>
        <el-table-column label="卡库存" width="90">
          <template #default="{ row }">
            <span :style="(row.card_stock ?? 99) <= 5 ? 'color:#F56C6C;font-weight:600;' : ''">{{ row.card_stock ?? '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="数据源" width="130">
          <template #default="{ row }">
            <el-tag :type="row.source && row.source.includes('真实') ? 'success' : 'info'" size="small" effect="plain">{{ row.source }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="违规" min-width="200">
          <template #default="{ row }">
            <template v-if="row.violation.length">
              <el-tag v-for="(v, i) in row.violation" :key="i" type="danger" size="small" style="margin-right:6px;">{{ v.type }} ×{{ v.count }}</el-tag>
              <span style="color:#F56C6C;">扣分 {{ row.totalPointPunish }}</span>
            </template>
            <span v-else style="color:#0FA36B;">无违规</span>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!yushops.length" description="暂无鱼小铺数据" />
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onUnmounted, nextTick } from 'vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

/* ============ Ydisks 引擎总览 ============ */
const ov = ref({});
const ovLoading = ref(false);
async function loadOverview() {
  ovLoading.value = true;
  try { ov.value = await http.get('/ydisks/engine_overview'); } catch { /* xy 离线已由状态卡提示 */ }
  finally { ovLoading.value = false; }
}

/* ============ 闲鱼网页登录（mtop）：从网盘管理页合并而来 ============ */
const mtop = ref({ loggedIn: false });
const mtopQr = ref('');
const mtopCode = ref('');
const qrCanvas = ref(null);
const mtopQrNote = ref('');
const mtopCountdown = ref(0);
const mtopLoading = ref(false);
const mtopGenerating = ref(false);
const mtopError = ref('');
let mtopTimer = null;
let mtopCdTimer = null;
let mtopFallbackTimer = null;
let mtopFallbackRetried = false;
let mtopAlive = true;

async function loadMtop() {
  if (!mtopAlive) return;
  try {
    const d = await http.get('/ydisks/mtop/status');
    if (!mtopAlive) return;
    mtop.value = d;
  } catch { /* ignore */ }
}

function stopMtopTimers() {
  if (mtopTimer) { clearInterval(mtopTimer); mtopTimer = null; }
  if (mtopCdTimer) { clearInterval(mtopCdTimer); mtopCdTimer = null; }
  if (mtopFallbackTimer) { clearTimeout(mtopFallbackTimer); mtopFallbackTimer = null; }
}

async function mtopLogin() {
  if (!mtopAlive || mtopLoading.value) return;
  mtopLoading.value = true;
  mtopGenerating.value = true;
  mtopError.value = '';
  try {
    stopMtopTimers();
    // 不再按令牌状态拦截：令牌活着≠网页会话活着（pc.* 编辑/详情接口需完整会话），
    // 「重新扫码」入口就是为强刷会话准备的，永远允许出码。
    const d = await http.get('/ydisks/mtop/login', { timeout: 90000 });
    if (!mtopAlive) return;
    if (!d) {
      mtopError.value = 'xy 代理无响应（mtop agent 可能未启动或超时），请确认 xy 控制台在线后重试';
      return;
    }
    if (!d.codeContent && !d.png_b64) {
      mtopError.value = String(d.error || 'mtop 代理返回异常');
      return;
    }
    if (!d.codeContent && d.note && String(d.note).includes('兜底') && !mtopFallbackRetried) {
      mtopFallbackRetried = true;
      mtopFallbackTimer = setTimeout(() => {
        mtopFallbackTimer = null;
        if (mtopAlive) mtopLogin();
      }, 1500);
      return;
    }
    mtopFallbackRetried = false;
    mtopCode.value = d.codeContent || '';
    mtopQr.value = d.png_b64 || '';
    mtopQrNote.value = String(d.note || '');
    mtopCountdown.value = 90;
    if (mtopCode.value) {
      mtopGenerating.value = false;
      await nextTick();
      if (!mtopAlive) return;
      const QR = (await import('qrcode')).default;
      if (!mtopAlive) return;
      const el = qrCanvas.value;
      if (!el) throw new Error('二维码画布未挂载');
      await QR.toCanvas(el, mtopCode.value,
        { width: 560, margin: 2, color: { dark: '#000000ff', light: '#ffffffff' } });
      if (!mtopAlive) return;
    }
    if (!mtopAlive) return;
    mtopTimer = setInterval(async () => {
      if (!mtopAlive) { stopMtopTimers(); return; }
      await loadMtop();
      if (!mtopAlive) return;
      if (mtop.value.loggedIn) {
        stopMtopTimers();
        mtopQr.value = '';
        mtopCode.value = '';
        ElMessage.success('闲鱼网页登录成功：mtop 通道已可用');
        loadOverview();
      }
    }, 3000);
    mtopCdTimer = setInterval(() => {
      if (!mtopAlive) { stopMtopTimers(); return; }
      mtopCountdown.value -= 1;
      if (mtopCountdown.value <= 0) {
        if (!mtop.value.loggedIn && (mtopQr.value || mtopCode.value)) mtopLogin();
        else stopMtopTimers();
      }
    }, 1000);
  } catch (e) {
    mtopError.value = String(e?.message || e).includes('timeout')
      ? '请求超时（生成需打开闲鱼登录页，偶尔较慢），请重试'
      : String(e?.message || e);
  } finally {
    mtopLoading.value = false;
    mtopGenerating.value = false;
  }
}

/* ============ 鱼小铺 ============ */
const yushops = ref([]);
async function loadYushops() {
  try { yushops.value = await http.get('/home/Yushop/list'); } catch { /* ignore */ }
}

onMounted(async () => {
  loadOverview();
  loadMtop();
  loadYushops();
});
onUnmounted(() => {
  mtopAlive = false;
  stopMtopTimers();
});
</script>
