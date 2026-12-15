<template>
  <div class="yd-page">
    <!-- 连接状态卡（mtop 闲鱼网页登录已合并到「店铺管理」页） -->
    <el-row :gutter="14">
      <el-col :span="8">
        <div class="yd-card" style="height:100%;">
          <div class="yd-card-title">网盘连接器（xy）</div>
          <div style="display:flex;align-items:center;gap:12px;">
            <el-tag :type="status.xyOnline ? 'success' : 'danger'" effect="dark">
              <span class="tag-dot">{{ status.xyOnline ? 'xy 在线' : 'xy 离线' }}</span>
            </el-tag>
            <el-tag :type="status.quarkLoggedIn ? 'success' : 'warning'" effect="plain">
              <span class="tag-dot">{{ status.quarkLoggedIn ? '夸克已登录' : '夸克未登录' }}</span>
            </el-tag>
            <el-button link type="primary" :icon="Refresh" @click="refreshAll">刷新</el-button>
          </div>
          <el-alert v-if="!status.xyOnline" type="warning" :closable="false" style="margin-top:12px;"
            title="网盘连接器离线" description="请先启动 xy 控制台（网页控制台.bat，端口 59190）。商品其他功能不受影响。" />
          <template v-else-if="!status.quarkLoggedIn">
            <el-button type="primary" style="margin-top:14px;" :loading="qrLoading" @click="startLogin">扫码登录夸克</el-button>
            <div v-if="qrImg" style="margin-top:12px;text-align:center;">
              <img :src="'data:image/png;base64,' + qrImg" style="width:180px;border-radius:10px;border:1px solid #eee;" />
              <div style="color:var(--yd-ink-2);font-size:12px;margin-top:6px;">用夸克 App 扫码，自动轮询登录状态…</div>
            </div>
          </template>
          <el-result v-else icon="success" title="夸克网盘已就绪" style="padding:12px 0 0;" />
        </div>
      </el-col>

      <el-col :span="16">
        <div class="yd-card" style="height:100%;">
          <div class="yd-card-title">连接配置</div>
          <el-form label-width="110px" style="max-width:560px;">
            <el-form-item label="xy 地址">
              <el-input v-model="conf.base_url" placeholder="http://127.0.0.1:59190" />
            </el-form-item>
            <el-form-item label="访问密码">
              <el-input v-model="conf.password" placeholder="本地免密留空" show-password />
            </el-form-item>
            <el-form-item label="分享有效期">
              <el-select v-model="conf.expire_days" style="width:160px;">
                <el-option label="永久" :value="0" />
                <el-option label="30 天" :value="30" />
                <el-option label="7 天" :value="7" />
                <el-option label="1 天" :value="1" />
              </el-select>
            </el-form-item>
            <el-form-item label="默认提取码">
              <el-input v-model="conf.passcode" placeholder="空=无提取码" style="width:160px;" maxlength="4" />
            </el-form-item>
            <el-button type="primary" :loading="confSaving" @click="saveConf">保存配置</el-button>
          </el-form>
        </div>
      </el-col>
    </el-row>

    <!-- 我的分享 -->
    <div class="yd-card" style="margin-top:14px;">
      <div class="yd-card-title">我的分享（夸克）</div>
      <el-table :data="shares" stripe v-loading="sharesLoading">
        <el-table-column prop="title" label="标题" min-width="220" show-overflow-tooltip />
        <el-table-column label="链接" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="yd-mono" style="font-size:12px;">{{ row.url }}</span>
          </template>
        </el-table-column>
        <el-table-column label="提取码" width="80">
          <template #default="{ row }">{{ row.passcode || '—' }}</template>
        </el-table-column>
        <el-table-column prop="file_num" label="文件数" width="80" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.status === 1 ? 'success' : 'info'" size="small">{{ row.status === 1 ? '有效' : row.status }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="copy(row)">复制</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!sharesLoading && !shares.length && !sharesError" description="暂无分享；到商品发货配置「从网盘选取」或 xy 控制台创建" />
      <el-alert v-if="sharesError" type="warning" :closable="false" :title="'分享列表获取失败：' + sharesError" style="margin-top:8px;" />
      <div v-if="sharesCount > sharesPageSize" class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="sharesCount" :page-size="sharesPageSize"
          v-model:current-page="sharesPage" @current-change="loadShares()" />
      </div>
    </div>

    <!-- Mode B：引擎接管开关 -->
    <div class="yd-card" style="margin-top:14px;border:1px solid #F3D9A4;">
      <div class="yd-card-title">Mode B · yidian 引擎接管真实发货</div>
      <div style="display:flex;align-items:center;gap:14px;">
        <el-switch v-model="modeB.live" :loading="modeBLoading" :disabled="!modeBLoaded || modeBLoading" @change="toggleModeB"
          style="--el-switch-on-color:#E8734A;" />
        <el-tag v-if="modeBError" type="danger" effect="dark">状态未知/读取失败</el-tag>
        <el-tag v-else-if="!modeBLoaded" type="info" effect="dark">状态读取中…</el-tag>
        <el-tag v-else :type="modeB.live ? 'danger' : 'info'" effect="dark">
          {{ modeB.live ? 'LIVE：真实发送中' : '演练模式（不外发）' }}
        </el-tag>
        <el-button v-if="modeBError" link type="primary" :loading="modeBLoading" @click="loadModeB">重试</el-button>
        <span style="color:var(--yd-ink-2);font-size:12.5px;">
          对「接管」商品的真实订单执行 yidian 决策（黑名单/限购/卡密/网盘模板）→ 经 Ydisks 真实发消息给买家 → 确认发货
        </span>
      </div>
      <el-alert v-if="modeBLoaded && !modeBError" type="warning" :closable="false" style="margin-top:10px;"
        title="演练模式默认开启：完整决策只写日志不外发。接管商品后先观察日志核对内容，再开 LIVE。" />
      <el-alert v-else-if="modeBError" type="error" :closable="false" style="margin-top:10px;"
        :title="'Mode B 状态读取失败：' + modeBError" description="当前无法确认是演练还是 LIVE（不默认展示任何状态），请点击「重试」重新读取。" />
    </div>

    <!-- Ydisks 真实数据同步（方案 A） -->
    <div class="yd-card" style="margin-top:14px;">
      <div class="yd-card-title">Ydisks 真实数据同步</div>
      <div class="yd-toolbar" style="margin-bottom:10px;">
        <el-tag :type="ydStats.last_error ? 'warning' : (ydStats.item_source === '引擎(不完整)' ? 'danger' : 'success')" effect="plain">
          {{ ydStats.last_error ? '同步异常：' + ydStats.last_error : (ydStats.item_source === '引擎(不完整)' ? '商品源不完整（引擎漏拉）' : '同步正常') }}
        </el-tag>
        <span style="color:var(--yd-ink-2);font-size:12.5px;">
          订单 {{ ydStats.orders_synced || 0 }} 条（最近 {{ fmt(ydStats.last_order_sync) }}）·
          商品 {{ ydStats.items_synced || 0 }} 个 · 源：{{ ydStats.item_source || '—' }} ·
          上架档案 {{ ydStats.archive_synced || 0 }} 条 ·
          累计新单 {{ ydStats.new_orders_total || 0 }}
        </span>
        <div class="grow"></div>
        <el-button size="small" :loading="syncing" @click="syncNow">立即同步</el-button>
      </div>
      <el-alert type="info" :closable="false"
        title="链路：yidian → xy 代理 → Ydisks 引擎（凭据只留 xy）；订单每 60 秒、商品每 5 分钟自动同步。发货仍由 Ydisks 规则执行（Mode A），统计台数据将包含真实订单。" />
    </div>

    <!-- 流水线回写记录（Part 2） -->
    <div class="yd-card" style="margin-top:14px;">
      <div class="yd-card-title">流水线回写记录</div>
      <el-table :data="pipeline.recent" stripe size="small">
        <el-table-column prop="action" label="动作" min-width="260" show-overflow-tooltip />
        <el-table-column prop="detail" label="详情" min-width="260" show-overflow-tooltip />
        <el-table-column label="时间" width="160">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!pipeline.recent.length" description="暂无记录；xy 批量上架成功后自动回写商品档案" />
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, onUnmounted, nextTick } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';

const status = ref({ xyOnline: false, quarkLoggedIn: false });
const qrImg = ref('');
const qrLoading = ref(false);
let pollTimer = null;

const conf = reactive({ base_url: '', password: '', expire_days: 0, passcode: '' });
const confSaving = ref(false);

const shares = ref([]);
const sharesLoading = ref(false);
const pipeline = ref({ recent: [] });

const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function loadStatus() {
  try {
    status.value = await http.get('/pan/status');
  } catch { status.value = { xyOnline: false, quarkLoggedIn: false }; }
}

/** 刷新按钮：状态 + 分享列表一起刷新 */
async function refreshAll() {
  await loadStatus();
  loadShares(1);
}

async function startLogin() {
  qrLoading.value = true;
  try {
    // N3 修复：重复点「扫码登录」先清旧轮询，防止定时器泄漏/双弹窗
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    const d = await http.post('/pan/qrcode');
    // N4 修复：只有后端明确 status==='already' 才视为已登录，异常结构报错而非假成功
    if (d.status === 'already') {
      ElMessage.success('夸克已登录');
      loadStatus();
      loadShares(1);
      return;
    }
    if (!d.png_b64) {
      ElMessage.error('获取登录二维码失败：' + (d.error || d.msg || 'xy 返回异常'));
      return;
    }
    qrImg.value = d.png_b64;
    pollTimer = setInterval(async () => {
      await loadStatus();
      if (status.value.quarkLoggedIn) {
        clearInterval(pollTimer); pollTimer = null;
        qrImg.value = '';
        ElMessage.success('夸克登录成功');
        loadShares(1);
      }
    }, 2500);
  } finally { qrLoading.value = false; }
}

async function loadConf() {
  Object.assign(conf, await http.get('/pan/config'));
}

async function saveConf() {
  confSaving.value = true;
  try {
    Object.assign(conf, await http.post('/pan/config', conf));
    ElMessage.success('配置已保存');
    loadStatus();
  } finally { confSaving.value = false; }
}

/* N7 修复：分页 + xy {error} 200 响应显式提示，不再静默空列表 */
const sharesPage = ref(1);
const sharesPageSize = 50;
const sharesCount = ref(0);
const sharesError = ref('');
async function loadShares(page) {
  if (page) sharesPage.value = page;
  if (!status.value.xyOnline) return;
  sharesLoading.value = true;
  sharesError.value = '';
  try {
    const d = await http.get('/pan/shares', { params: { page: sharesPage.value, size: sharesPageSize } });
    if (d.error) {
      shares.value = [];
      sharesError.value = String(d.error);
      return;
    }
    shares.value = d.shares || [];
    sharesCount.value = Number(d.count || shares.value.length);
  } catch (e) {
    sharesError.value = e?.message || '请求失败';
  } finally { sharesLoading.value = false; }
}

/** N9 修复：http 非安全上下文 clipboard 不可用时走 textarea 兜底 */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

async function copy(row) {
  const text = row.url + (row.passcode ? ` 提取码：${row.passcode}` : '');
  if (await copyText(text)) ElMessage.success('已复制链接' + (row.passcode ? '与提取码' : ''));
  else ElMessage.warning('复制失败，请手动选择链接复制');
}

async function loadPipeline() {
  try { pipeline.value = await http.get('/pipeline/status'); } catch { /* ignore */ }
}

/* Mode B：yidian 引擎接管真实发货 */
const modeB = ref({ live: false });
const modeBLoading = ref(false);
const modeBLoaded = ref(false);
const modeBError = ref('');
async function loadModeB() {
  modeBLoading.value = true;
  modeBError.value = '';
  try {
    const r = await http.get('/ydisks/mode_b');
    if (!r || typeof r.live !== 'boolean') throw new Error('返回数据异常');
    modeB.value = r;
    modeBLoaded.value = true;
  } catch (e) {
    modeBLoaded.value = false;
    modeBError.value = String(e?.message || e || '读取失败');
  } finally { modeBLoading.value = false; }
}
async function toggleModeB(val) {
  if (modeBLoading.value || !modeBLoaded.value) return;
  if (val) {
    const ok = await ElMessageBox.confirm(
      '开启 live 后，yidian 引擎将对「接管」商品的真实订单【真实发送卡密/网盘消息给买家并确认发货】。请先用演练模式核对日志后再开启。确认开启？',
      '开启真实发送', { type: 'warning', confirmButtonText: '我已了解，开启 live' },
    ).catch(() => null);
    if (!ok) { modeB.value.live = false; return; }
  }
  modeBLoading.value = true;
  try {
    const r = await http.post('/ydisks/mode_b', { live: !!val });
    if (!r || typeof r.live !== 'boolean') throw new Error('返回数据异常');
    modeB.value = r;
    modeBLoaded.value = true;
    modeBError.value = '';
    ElMessage.success(val ? 'Mode B 已开启真实发送（live）' : '已切回演练模式');
  } catch (e) {
    // 保存失败：回滚开关 UI 到切换前状态
    modeB.value.live = !val;
    ElMessage.error('Mode B 状态保存失败，已恢复原状态');
  } finally { modeBLoading.value = false; }
}

/* Ydisks 真实数据同步（方案 A） */
const ydStats = ref({});
const syncing = ref(false);
async function loadYdStats() {
  try { ydStats.value = await http.get('/ydisks/status'); } catch { /* ignore */ }
}
async function syncNow() {
  syncing.value = true;
  try {
    const d = await http.post('/ydisks/sync_now');
    ElMessage.success(`同步完成：订单 ${d.orders?.synced ?? 0} 条（新 ${d.orders?.fresh ?? 0}），商品 ${d.items?.synced ?? 0} 个`);
    loadYdStats();
  } finally { syncing.value = false; }
}

onMounted(async () => {
  await Promise.all([loadConf(), loadStatus()]);
  loadShares();
  loadPipeline();
  loadYdStats();
  loadModeB();
});
onUnmounted(() => {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
});
</script>
