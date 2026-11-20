<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">评价送礼卡卷记录</div>
      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column prop="order_id" label="订单号" width="190">
          <template #default="{ row }"><span class="yd-mono" style="font-size:12px;">{{ row.order_id }}</span></template>
        </el-table-column>
        <el-table-column prop="detail" label="送礼内容" min-width="360" show-overflow-tooltip />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="row.ok ? 'success' : 'danger'" size="small">{{ row.ok ? '成功' : '失败' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="160">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="10" v-model:current-page="page" @current-change="load()" />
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
const loading = ref(false);
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function load() {
  loading.value = true;
  try {
    const d = await http.get('/home/rate_cdk_list', { params: { page: page.value, limit: 10 } });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

onMounted(load);
</script>
