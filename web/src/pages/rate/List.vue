<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">评价记录</div>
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
import { Search } from '@element-plus/icons-vue';
import http from '../../api';

const q = reactive({ pg: 1, lt: 10, oid: '', bn: '', aid: '', srs: 'ALL' });
const rows = ref([]);
const count = ref(0);
const loading = ref(false);
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function load(p) {
  if (p) q.pg = p;
  loading.value = true;
  try {
    const d = await http.get('/home/rate_list', { params: { ...q, qc: 'ALL' } });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

onMounted(() => load(1));
</script>
