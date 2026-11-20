<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">免拼 / 小刀单</div>
      <div class="yd-toolbar">
        <el-radio-group v-model="status" @change="load(1)">
          <el-radio-button value="">全部</el-radio-button>
          <el-radio-button value="0">待刀成</el-radio-button>
          <el-radio-button value="1">已达成</el-radio-button>
          <el-radio-button value="2">已失败</el-radio-button>
        </el-radio-group>
      </div>
      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="#" width="60" />
        <el-table-column prop="goods_name" label="商品" min-width="220" show-overflow-tooltip />
        <el-table-column prop="nick" label="店铺" width="140" />
        <el-table-column prop="buyer_nick" label="买家" width="120" />
        <el-table-column label="议价" width="100">
          <template #default="{ row }">
            <span style="color:#E8734A;font-weight:600;">¥{{ row.price }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="['warning', 'success', 'info'][row.groupon_status]" size="small">{{ row.groupon_status_name }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="order_id" label="关联订单" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="yd-mono" style="font-size:12px;">{{ row.order_id || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="160">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="limit" v-model:current-page="page" @current-change="load()" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import http from '../../api';

const rows = ref([]);
const count = ref(0);
const page = ref(1);
const limit = 10;
const status = ref('');
const loading = ref(false);

const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function load(p) {
  if (p) page.value = p;
  loading.value = true;
  try {
    const d = await http.get('/product/groupon/list', {
      params: { page: page.value, limit, groupon_status: status.value },
    });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

onMounted(() => load(1));
</script>
