<template>
  <div class="yd-page">
    <div class="el-alert el-alert--info is-light" style="border-radius:12px;padding:14px 18px;margin-bottom:14px;">
      <b>模拟测试台</b>：本地无真实闲鱼连接时，用下列工具模拟「付款 / 议价 / 消息 / 好评」事件，驱动自动发货引擎全流程跑通，验证配置与卡密扣减。
    </div>

    <!-- 定时任务调度器状态 -->
    <div class="yd-card" style="margin-bottom:14px;">
      <div class="yd-card-title">⏰ 定时任务调度器（每 30 秒一轮）</div>
      <el-row :gutter="12">
        <el-col :span="4" v-for="(t, key) in tasks.tasks" :key="key">
          <div style="background:#F7F7FD;border-radius:10px;padding:12px 14px;">
            <div style="font-weight:600;font-size:13px;">{{ taskNames[key] || key }}</div>
            <div style="font-size:20px;font-weight:700;margin:6px 0 2px;color:var(--yd-primary);">{{ t.count }}</div>
            <div style="color:#9A9EB8;font-size:11px;">{{ t.last_at ? '最近 ' + t.last_at.slice(11, 19) : '未触发' }}</div>
            <el-tooltip :content="t.note" placement="top"><div style="color:#C0C4D4;font-size:11px;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ t.note }}</div></el-tooltip>
          </div>
        </el-col>
      </el-row>
      <div style="margin-top:10px;color:#9A9EB8;font-size:12px;">
        运行状态：<el-tag :type="tasks.running ? 'success' : 'danger'" size="small">{{ tasks.running ? '运行中' : '已停止' }}</el-tag>
        最近心跳：{{ tasks.last_tick ? tasks.last_tick.replace('T', ' ').slice(0, 19) : '—' }}
      </div>
    </div>

    <el-row :gutter="14">
      <el-col :span="12">
        <div class="yd-card">
          <div class="yd-card-title">模拟买家付款 → 自动发货</div>
          <el-form label-width="90px">
            <el-form-item label="商品">
              <el-select v-model="pay.goods_id" filterable style="width:100%;">
                <el-option v-for="p in products" :key="p.goods_id" :label="`${p.store_name}（${p.has_config ? '已配置' : '未配置'}）`" :value="p.goods_id" />
              </el-select>
            </el-form-item>
            <el-form-item label="买家昵称">
              <el-input v-model="pay.buyer_nick" placeholder="测试买家" style="width:200px;" />
            </el-form-item>
            <el-form-item label="数量">
              <el-input-number v-model="pay.num" :min="1" :max="10" />
            </el-form-item>
            <el-button type="primary" :loading="running" @click="runPay">触发付款事件</el-button>
          </el-form>
          <el-divider />
          <pre v-if="payResult" class="result">{{ payResult }}</pre>
        </div>
      </el-col>

      <el-col :span="12">
        <div class="yd-card">
          <div class="yd-card-title">模拟小刀议价（免拼）</div>
          <el-form label-width="90px">
            <el-form-item label="商品">
              <el-select v-model="bargain.goods_id" filterable style="width:100%;">
                <el-option v-for="p in products" :key="p.goods_id" :label="`${p.store_name}（免拼价 ${p.groupon_price ?? '未设'}）`" :value="p.goods_id" />
              </el-select>
            </el-form-item>
            <el-form-item label="议价金额">
              <el-input-number v-model="bargain.price" :min="0" :precision="1" :step="0.5" />
            </el-form-item>
            <el-button type="warning" :loading="running" @click="runBargain">触发议价事件</el-button>
          </el-form>
          <pre v-if="bargainResult" class="result">{{ bargainResult }}</pre>
        </div>

        <div class="yd-card">
          <div class="yd-card-title">模拟买家消息 → 自动回复</div>
          <el-input v-model="msgText" placeholder="如：怎么发货 / 卡密用不了" @keyup.enter="runMsg" style="margin-bottom:10px;">
            <template #append>
              <el-button @click="runMsg">发送</el-button>
            </template>
          </el-input>
          <pre v-if="msgResult" class="result">{{ msgResult }}</pre>
        </div>

        <div class="yd-card">
          <div class="yd-card-title">模拟买家好评 → 送礼/回评</div>
          <el-input v-model="commentOrder" placeholder="输入订单号" class="yd-mono" style="margin-bottom:10px;">
            <template #append>
              <el-button @click="runComment">触发好评</el-button>
            </template>
          </el-input>
          <pre v-if="commentResult" class="result">{{ commentResult }}</pre>
        </div>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted, onUnmounted } from 'vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const products = ref([]);
const running = ref(false);
const pay = reactive({ goods_id: null, buyer_nick: '测试买家', num: 1 });
const payResult = ref('');
const bargain = reactive({ goods_id: null, price: 0.5 });
const bargainResult = ref('');
const msgText = ref('');
const msgResult = ref('');
const commentOrder = ref('');
const commentResult = ref('');

/* 调度器状态（10s 轮询） */
const tasks = ref({ running: false, last_tick: null, tasks: {} });
const taskNames = {
  auto_polish: '自动擦亮', scheduled_publish: '定时发布', limit_close: '限购关单',
  groupon_accept: '免拼达成', token_keepalive: 'Token保活', pending_close: '全局关单',
};
let taskTimer = null;
async function loadTasks() {
  try { tasks.value = await http.get('/engine/tasks_status'); } catch { /* ignore */ }
}
taskTimer = setInterval(loadTasks, 10000);
onUnmounted(() => clearInterval(taskTimer));

async function loadProducts() {
  const d = await http.get('/product/product', { params: { page: 1, limit: 100 } });
  products.value = d.list;
}

async function runPay() {
  if (!pay.goods_id) return ElMessage.warning('选择商品');
  running.value = true;
  try {
    const d = await http.post('/engine/simulate_payment', pay);
    payResult.value = JSON.stringify({
      订单号: d.order.order_id,
      最终状态: d.order.order_status_name,
      发货结果: d.ship_result.ok ? '成功' : '失败：' + d.ship_result.reason,
      发货消息: d.ship_result.message || '',
    }, null, 2);
    loadProducts();
  } finally { running.value = false; }
}

async function runBargain() {
  if (!bargain.goods_id) return ElMessage.warning('选择商品');
  running.value = true;
  try {
    const d = await http.post('/engine/simulate_bargain', bargain);
    bargainResult.value = JSON.stringify(d, null, 2);
    loadProducts();
  } finally { running.value = false; }
}

async function runMsg() {
  if (!msgText.value) return;
  const d = await http.post('/engine/simulate_message', { content: msgText.value });
  msgResult.value = d.hit
    ? `✅ 命中规则「${d.rule.keyword}」(${d.rule.matchType})\n回复：${d.reply}${d.seeking_flowers ? '\n（已自动求花）' : ''}`
    : '❌ 未命中任何规则';
}

async function runComment() {
  if (!commentOrder.value) return;
  const d = await http.post('/engine/simulate_good_comment', { order_id: commentOrder.value });
  commentResult.value = JSON.stringify(d, null, 2);
}

onMounted(loadProducts);
</script>

<style scoped>
.result {
  white-space: pre-wrap; word-break: break-all;
  background: #23263A; color: #C9F5E3;
  border-radius: 10px; padding: 12px 14px; font-size: 12px;
  font-family: 'Cascadia Code', Consolas, monospace; margin: 0;
}
</style>
