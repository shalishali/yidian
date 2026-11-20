<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">操作日志</div>
      <div class="yd-toolbar">
        <el-select v-model="q.module" style="width:150px" clearable placeholder="全部模块" @change="load(1)">
          <el-option v-for="m in modules" :key="m" :label="m" :value="m" />
        </el-select>
        <el-select v-model="q.ok" style="width:110px" @change="load(1)">
          <el-option label="全部结果" value="ALL" />
          <el-option label="成功" :value="1" />
          <el-option label="失败" :value="0" />
        </el-select>
        <el-input v-model="q.keyword" placeholder="搜索动作/详情" clearable style="width:200px" @keyup.enter="load(1)" />
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
      </div>
      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column prop="module" label="模块" width="100">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ row.module }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="action" label="动作" min-width="260" show-overflow-tooltip />
        <el-table-column label="结果" width="80">
          <template #default="{ row }">
            <el-tag :type="row.ok ? 'success' : 'danger'" size="small">{{ row.ok ? '成功' : '失败' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="detail" label="详情" min-width="220" show-overflow-tooltip />
        <el-table-column label="时间" width="160">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="q.limit" v-model:current-page="q.page" @current-change="load()" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { Search } from '@element-plus/icons-vue';
import http from '../../api';

const q = reactive({ page: 1, limit: 15, module: '', ok: 'ALL', keyword: '' });
const rows = ref([]);
const count = ref(0);
const loading = ref(false);
const modules = ['自动发货', '消息发送', '订单执行', '商品', '卡卷', '系统'];
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function load(p) {
  if (p) q.page = p;
  loading.value = true;
  try {
    const d = await http.get('/home/Operationlog/list', { params: q });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

onMounted(() => load(1));
</script>
