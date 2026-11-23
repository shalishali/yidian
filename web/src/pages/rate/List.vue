<template>
  <div class="yd-page">
    <!-- 真实评价状态（引擎数据） -->
    <div class="yd-card">
      <div class="yd-card-title">
        真实评价状态（引擎 · 买家已评）
        <el-tag v-if="real.engine" :type="real.engine.auto_rate_enabled ? 'success' : 'danger'" size="small" style="margin-left:8px;">
          {{ real.engine.auto_rate_enabled ? '引擎自动回评 · 已开启' : '引擎自动回评 · 未开启' }}
        </el-tag>
      </div>
      <div class="yd-toolbar">
        <span style="font-size:13px;color:var(--yd-ink-2);">
          买家已评 <b style="color:#6C5CE7;">{{ real.stats?.buyer_rated || 0 }}</b> 单
          ｜ 买家未评(已完成) <b>{{ real.stats?.buyer_unrated || 0 }}</b> 单
          ｜ 订单总数 <b>{{ real.stats?.total || 0 }}</b>
        </span>
        <span style="flex:1;"></span>
        <span v-if="real.engine?.rate_content" style="font-size:12px;color:#9A9EB8;">回评文案：{{ real.engine.rate_content }}</span>
        <el-button type="primary" size="small" :loading="scanning" @click="scan">立即扫描回评</el-button>
        <el-button size="small" @click="loadReal" :icon="Refresh">刷新</el-button>
      </div>
      <el-table :data="real.list" stripe v-loading="realLoading" max-height="360">
        <el-table-column label="商品" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.title }}</template>
        </el-table-column>
        <el-table-column prop="buyer" label="买家ID" width="120" />
        <el-table-column label="金额" width="80">
          <template #default="{ row }">¥{{ row.amount }}</template>
        </el-table-column>
        <el-table-column label="买家评时间" width="150">
          <template #default="{ row }">{{ fmt(row.buyer_rated_at) }}</template>
        </el-table-column>
        <el-table-column label="我方回评" width="110">
          <template #default="{ row }">
            <el-tag :type="row.seller_rated ? 'success' : 'warning'" size="small">
              {{ row.seller_rated ? '✓ 已回评' : '待回评' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="订单状态" width="90">
          <template #default="{ row }">{{ row.order_status }}</template>
        </el-table-column>
      </el-table>
      <div v-if="!realLoading && !real.list?.length" style="padding:16px;text-align:center;color:#9A9EB8;font-size:13px;">
        暂无买家已评订单
      </div>
    </div>

    <!-- 本地评价记录（历史/手动） -->
    <div class="yd-card">
      <div class="yd-card-title">本地评价记录（历史存档）</div>
      <div class="yd-toolbar">
        <el-input v-model="q.oid" placeholder="订单号" clearable style="width:180px" @keyup.enter="load(1)" />
        <el-input v-model="q.bn" placeholder="买家昵称" clearable style="width:150px" @keyup.enter="load(1)" />
        <el-input v-model="q.aid" placeholder="评价内容" clearable style="width:160px" @keyup.enter="load(1)" />
        <el-select v-model="q.srs" style="width:130px" @change="load(1)">
          <el-option label="全部评价" value="ALL" />
          <el-option label="卖家发出" :value="1" />
          <el-option label="买家发出" :value="0" />
        </el-select>
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
      </div>
      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column prop="shop_account" label="店铺账号" width="130" />
        <el-table-column label="买家" width="120">
          <template #default="{ row }">{{ row.buyer_info.nickName }}</template>
        </el-table-column>
        <el-table-column prop="order_id" label="订单号" width="170">
          <template #default="{ row }"><span class="yd-mono" style="font-size:12px;">{{ row.order_id }}</span></template>
        </el-table-column>
        <el-table-column label="评分" width="130">
          <template #default="{ row }">
            <el-rate :model-value="row.score" disabled size="small" />
          </template>
        </el-table-column>
        <el-table-column prop="content" label="评价内容" min-width="220" show-overflow-tooltip />
        <el-table-column label="发出方" width="110">
          <template #default="{ row }">
            <el-tag :type="row.is_seller ? 'warning' : 'primary'" size="small">
              {{ row.is_seller ? (row.anonymous ? '卖家·匿名' : '卖家·自动') : '买家' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="160">
          <template #default="{ row }">{{ fmt(row.time) }}</template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="q.lt" v-model:current-page="q.pg" @current-change="load()" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { Search, Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const q = reactive({ pg: 1, lt: 10, oid: '', bn: '', aid: '', srs: 'ALL' });
const rows = ref([]);
const count = ref(0);
const loading = ref(false);
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

const real = ref({ list: [], stats: {}, engine: null });
const realLoading = ref(false);
const scanning = ref(false);

async function loadReal() {
  realLoading.value = true;
  try {
    real.value = await http.get('/home/rate_real');
  } catch { /* 引擎库不可读时降级 */ }
  finally { realLoading.value = false; }
}

async function scan() {
  scanning.value = true;
  try {
    const d = await http.post('/home/rate_scan');
    ElMessage.success(d.msg || '已触发');
    setTimeout(() => loadReal(), 5000);
  } catch { /* 错误已由拦截器弹出 */ }
  finally { scanning.value = false; }
}

async function load(p) {
  if (p) q.pg = p;
  loading.value = true;
  try {
    const d = await http.get('/home/rate_list', { params: { ...q, qc: 'ALL' } });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

onMounted(() => { loadReal(); load(1); });
</script>
