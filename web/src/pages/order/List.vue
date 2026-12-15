<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">闲鱼订单</div>
      <div class="yd-toolbar">
        <el-select v-model="query.status" style="width:140px" @change="load(1)">
          <el-option label="全部状态" value="ALL" />
          <el-option v-for="(n, i) in statusNames" :key="i" :label="n" :value="String(i)" />
        </el-select>
        <el-select v-model="query.dianpuType" style="width:170px" placeholder="全部店铺" clearable @change="load(1)">
          <el-option v-for="s in shops" :key="s.zhanghu" :label="s.name" :value="s.zhanghu" />
        </el-select>
        <el-select v-model="query.field_key" style="width:110px">
          <el-option label="订单号" value="order_id" />
          <el-option label="商品名" value="name" />
          <el-option label="买家" value="uid" />
        </el-select>
        <el-input v-model="query.type" placeholder="关键词" clearable style="width:170px" @keyup.enter="load(1)" />
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
      </div>

      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="order_id" label="订单号" width="170">
          <template #default="{ row }"><span class="yd-mono" style="font-size:12px;">{{ row.order_id }}</span></template>
        </el-table-column>
        <el-table-column prop="title" label="商品" min-width="200" show-overflow-tooltip />
        <el-table-column prop="uid" label="买家" width="130">
          <template #default="{ row }"><span class="yd-mono" style="font-size:11px;white-space:nowrap;display:inline-block;max-width:118px;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;">{{ row.uid }}</span></template>
        </el-table-column>
        <el-table-column label="实付" width="90" align="right">
          <template #default="{ row }"><span style="color:#E8734A;font-weight:600;">¥{{ Number(row.money || 0).toFixed(2) }}</span></template>
        </el-table-column>
        <el-table-column prop="total_num" label="数量" width="60" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="statusType(row.order_status)" size="small">{{ row.order_status_name }}</el-tag>
            <el-tag v-if="row.is_real" size="small" effect="dark" style="background:#4A7BD8;border:none;margin-left:4px;">真实</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="下单时间" width="150">
          <template #default="{ row }">{{ fmt(row.createTime) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="openDetail(row)">详情</el-button>
            <el-button v-if="row.order_status === 1" link type="success" size="small" @click="manualSend(row)">手动发货</el-button>
            <el-button v-else-if="row.order_status === 2" link type="warning" size="small" @click="remind(row)">催收货</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="query.limit" v-model:current-page="query.page" @current-change="load()" />
      </div>
    </div>

    <!-- 详情抽屉 -->
    <el-drawer v-model="detailVisible" title="订单详情" size="560px">
      <div v-loading="detailLoading" style="min-height:120px;">
        <el-alert v-if="detailError" type="error" :closable="false" :title="'详情加载失败：' + detailError" style="margin-bottom:10px;" />
        <el-button v-if="detailError" size="small" style="margin-bottom:10px;" @click="reloadDetail">重试加载</el-button>
        <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="订单号" :span="2"><span class="yd-mono">{{ detail.order.order_id }}</span></el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="statusType(detail.order.order_status)" size="small">{{ detail.order.order_status_name }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="实付">¥{{ detail.order.money }}</el-descriptions-item>
          <el-descriptions-item label="买家">
            {{ detail.order.uid }}
            <span v-if="detail.order.buyerId" class="yd-mono" style="color:#9A9EB8;font-size:11px;margin-left:4px;">{{ detail.order.buyerId }}</span>
            <el-button link type="danger" size="small" style="margin-left:6px;" :disabled="detailBusy" @click="blacklistBuyer">拉黑</el-button>
          </el-descriptions-item>
          <el-descriptions-item label="数量">{{ detail.order.total_num }}</el-descriptions-item>
          <el-descriptions-item label="商品" :span="2">{{ detail.order.title }}</el-descriptions-item>
          <el-descriptions-item label="下单">{{ fmt(detail.order.createTime) }}</el-descriptions-item>
          <el-descriptions-item label="发货">{{ fmt(detail.order.sendTime) }}</el-descriptions-item>
        </el-descriptions>

        <div class="yd-form-sec" style="margin-top:14px;">
          <div class="t">备注</div>
          <el-input v-model="beizu" type="textarea" :rows="2" placeholder="订单备注" />
          <el-button size="small" type="primary" style="margin-top:8px;" :disabled="detailBusy" @click="saveBeizu">保存备注</el-button>
        </div>

        <div v-if="detail.delivery_content" class="yd-form-sec">
          <div class="t">发货内容</div>
          <el-tag size="small" style="margin-bottom:8px;">{{ detail.delivery_content.channel_name }}</el-tag>
          <pre style="white-space:pre-wrap;background:#F7F7FD;border-radius:8px;padding:12px;font-size:12.5px;margin:0;">{{ detail.delivery_content.message }}</pre>
          <div v-if="detail.delivery_content.gift" style="margin-top:8px;">
            <el-tag type="success" size="small">好评送礼</el-tag>
            <pre style="white-space:pre-wrap;background:#F0FAF5;border-radius:8px;padding:10px;font-size:12.5px;margin-top:6px;">{{ detail.delivery_content.gift.content }}</pre>
          </div>
        </div>

        <div class="yd-form-sec">
          <div class="t">执行时间线</div>
          <el-timeline style="padding-left:2px;">
            <el-timeline-item v-for="l in detail.logs" :key="l.id" :type="l.ok ? 'success' : 'danger'" :timestamp="fmt(l.created_at)">
              <b>{{ l.action }}</b>
              <div style="color:var(--yd-ink-2);font-size:12px;margin-top:2px;">{{ l.detail }}</div>
            </el-timeline-item>
          </el-timeline>
        </div>

        <div v-if="detail.order.order_status === 5" style="display:flex;gap:10px;">
          <el-button type="danger" :disabled="detailBusy" @click="refund(true)">同意退款</el-button>
          <el-button :disabled="detailBusy" @click="refund(false)">拒绝退款</el-button>
        </div>
        <div v-if="detail.order.order_status === 2" style="display:flex;gap:10px;">
          <el-button type="primary" :disabled="detailBusy" @click="confirmReceive">确认收货（交易完成）</el-button>
        </div>
        <div v-if="detail.order.is_real && detail.order.rate !== 1" style="display:flex;gap:10px;margin-top:10px;">
          <el-button type="warning" plain :loading="rating" :disabled="detailBusy" @click="rateNow">触发评价（Ydisks 账号任务）</el-button>
          <span style="color:#9A9EB8;font-size:12px;align-self:center;">平台无单订单评价 API：触发引擎立即扫描到期订单批量评价</span>
        </div>
        </template>
        <el-empty v-else-if="!detailLoading && !detailError" description="暂无订单详情" />
      </div>
    </el-drawer>
  </div>
</template>

<script setup>
import { reactive, ref, computed, onMounted } from 'vue';
import { Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';

const statusNames = ['待付款', '待发货', '待收货', '交易完成', '交易关闭', '退款中', '退款成功', '买家取消', '支付超时', '交易成功'];
const query = reactive({ page: 1, limit: 10, status: 'ALL', dianpuType: '', field_key: 'name', type: '' });
const rows = ref([]);
const count = ref(0);
const shops = ref([]);
const loading = ref(false);

const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref(null);
const detailError = ref('');
const detailOrderId = ref('');
const beizu = ref('');
const actionBusy = ref(false);
let detailSeq = 0;
const detailBusy = computed(() => detailLoading.value || !!detailError.value || !detail.value || actionBusy.value);
const isCurrentOrder = (orderId) => detail.value?.order?.order_id === orderId;
async function runDetailAction(orderId, fn) {
  if (actionBusy.value || detailLoading.value || detailError.value || !detail.value || !isCurrentOrder(orderId)) return;
  actionBusy.value = true;
  try { await fn(); } finally { actionBusy.value = false; }
}

const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');
const statusType = (s) => ({ 1: 'warning', 2: 'primary', 3: 'success', 9: 'success', 5: 'danger', 6: 'danger' }[s] || 'info');

async function load(p) {
  if (p) query.page = p;
  loading.value = true;
  try {
    const d = await http.get('/home/xianyu_list', { params: query });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

async function openDetail(row) {
  const oid = row?.order_id;
  if (!oid) return;
  const seq = ++detailSeq;
  detailOrderId.value = oid;
  detailVisible.value = true;
  detail.value = null;
  beizu.value = '';
  detailError.value = '';
  detailLoading.value = true;
  try {
    const d = await http.get(`/home/xy_info/${oid}`);
    if (seq !== detailSeq) return;   // 已打开其它订单，丢弃过期响应
    if (!d || !d.order) throw new Error('返回数据异常');
    detail.value = d;
    beizu.value = d.order.beizu || '';
  } catch (e) {
    if (seq === detailSeq) detailError.value = String(e?.message || e || '加载失败');
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

function reloadDetail() {
  if (detailOrderId.value) openDetail({ order_id: detailOrderId.value });
}

async function manualSend(row) {
  await ElMessageBox.confirm('将按商品发货配置重跑发货流程（扣卡密/发网盘），确认执行？', '手动发货', { type: 'warning' });
  await http.post('/home/order/manual_send', { order_id: row.order_id });
  ElMessage.success('发货成功');
  openDetail(row);
  load();
}

async function remind(row) {
  if (/^[0-9]{12,}$/.test(row.order_id)) {
    // 真实订单：给买家发提醒消息（需 Mode B live）
    const r = await http.post('/ydisks/remind_real', { order_id: row.order_id });
    ElMessage.success(r.ok ? '催收货消息已发送给买家' : '发送失败：' + (r.reason || ''));
    return;
  }
  await http.post('/home/remind_receive', { order_id: row.order_id, nick_id: row.uid });
  ElMessage.success('已发送催收货提醒');
}

async function saveBeizu() {
  const orderId = detail.value?.order?.order_id;
  if (!orderId) return;
  await runDetailAction(orderId, async () => {
    await http.post('/home/order/beizu', { order_id: orderId, beizu: beizu.value });
    ElMessage.success('备注已保存');
    await Promise.all([load(), isCurrentOrder(orderId) ? openDetail({ order_id: orderId }) : null]);
  });
}

async function refund(agree) {
  const orderId = detail.value?.order?.order_id;
  if (!orderId) return;
  await runDetailAction(orderId, async () => {
    const res = await ElMessageBox.prompt(agree ? '退款原因（可选）' : '拒绝原因', agree ? '同意退款' : '拒绝退款', {
      inputPlaceholder: '原因',
    }).catch(() => null);
    if (!res || !isCurrentOrder(orderId)) return;
    await http.post('/home/order/refund_handle', {
      order_id: orderId, agree, reason: res.value || '',
    });
    ElMessage.success('已处理');
    await Promise.all([load(), isCurrentOrder(orderId) ? openDetail({ order_id: orderId }) : null]);
  });
}

const rating = ref(false);
async function rateNow() {
  const o = detail.value?.order;
  if (!o) return;
  const orderId = o.order_id;
  await runDetailAction(orderId, async () => {
    rating.value = true;
    try {
      await http.post('/ydisks/rate_now', { cookie_id: o.shop_nick });
      ElMessage.success('评价任务已触发（引擎将立即批量评价到期订单）');
    } finally { rating.value = false; }
  });
}

/** 一键拉黑（N1）：同时带 uid + 昵称入库；引擎按双通道任一命中拦截 */
async function blacklistBuyer() {
  const o = detail.value?.order;
  if (!o) return;
  const orderId = o.order_id;
  await runDetailAction(orderId, async () => {
    const res = await ElMessageBox.prompt(
      `将拉黑买家「${o.uid}」，其新订单将一律拦截不发货（是否顺带关单可在黑名单页设置）。可填写原因：`,
      '一键拉黑',
      { inputPlaceholder: '拉黑原因（可选）', type: 'warning', confirmButtonText: '拉黑', cancelButtonText: '取消' },
    ).catch(() => null);
    if (!res || !isCurrentOrder(orderId)) return;
    await http.post('/home/Blacklist/save', {
      buyer_uid: o.buyerId || o.uid,   // 无 uid 时以昵称入库，引擎双通道同样命中
      nick: o.uid,
      reason: res.value || '',
      auto_close: 0,
    });
    ElMessage.success('已加入黑名单（系统设置→黑名单 可管理）');
  });
}

/** 确认收货：待收货 → 交易完成 */
async function confirmReceive() {
  const orderId = detail.value?.order?.order_id;
  if (!orderId) return;
  await runDetailAction(orderId, async () => {
    const ok = await ElMessageBox.confirm('确认买家已收货？订单将标记为交易完成', '确认收货', { type: 'warning' }).catch(() => null);
    if (!ok || !isCurrentOrder(orderId)) return;
    await http.post(`/home/order/confirm/${orderId}`);
    ElMessage.success('已确认收货');
    await Promise.all([load(), isCurrentOrder(orderId) ? openDetail({ order_id: orderId }) : null]);
  });
}

onMounted(async () => {
  shops.value = await http.get('/home/getdianpu');
  load(1);
});
</script>
