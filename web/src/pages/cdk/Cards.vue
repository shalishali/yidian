<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">卡密仓库</div>
      <div class="yd-toolbar">
        <el-select v-model="query.type_id" style="width:200px" clearable placeholder="全部类型" @change="load(1)">
          <el-option v-for="t in types" :key="t.id" :label="t.name" :value="t.id" />
        </el-select>
        <el-select v-model="query.status" style="width:130px" @change="load(1)">
          <el-option label="全部状态" value="ALL" />
          <el-option label="未使用" :value="0" />
          <el-option label="已使用" :value="1" />
          <el-option label="已作废" :value="2" />
        </el-select>
        <el-input v-model="query.keyword" placeholder="搜索卡号" clearable style="width:180px" @keyup.enter="load(1)" />
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
        <div class="grow"></div>
        <el-button :icon="Download" @click="exportCsv">导出</el-button>
        <el-button type="danger" plain :disabled="!selection.length" @click="voidBatch">批量作废</el-button>
      </div>

      <el-table :data="rows" stripe v-loading="loading" @selection-change="(s) => (selection = s)">
        <el-table-column type="selection" width="44" :selectable="(r) => r.status !== 1" />
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column prop="type_name" label="类型" width="150" />
        <el-table-column prop="card_no" label="卡号" min-width="150">
          <template #default="{ row }"><span class="yd-mono">{{ row.card_no }}</span></template>
        </el-table-column>
        <el-table-column prop="card_pwd" label="密码" min-width="110">
          <template #default="{ row }"><span class="yd-mono">{{ row.card_pwd || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="['success', 'info', 'danger'][row.status]" size="small">{{ row.status_name }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="used_order_id" label="使用订单" min-width="160" show-overflow-tooltip>
          <template #default="{ row }"><span class="yd-mono" style="font-size:12px;">{{ row.used_order_id || '—' }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 0" link type="danger" size="small" @click="voidOne(row)">作废</el-button>
            <span v-else style="color:#C8CAD8;">—</span>
          </template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="query.limit" v-model:current-page="query.page" @current-change="load()" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { Search, Download } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';

const query = reactive({ page: 1, limit: 15, type_id: null, status: 'ALL', keyword: '' });
const types = ref([]);
const rows = ref([]);
const count = ref(0);
const selection = ref([]);
const loading = ref(false);

async function load(p) {
  if (p) query.page = p;
  loading.value = true;
  try {
    const d = await http.get('/home/Card_cdk/list', { params: query });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

async function exportCsv() {
  const p = new URLSearchParams();
  if (query.type_id) p.set('type_id', query.type_id);
  if (query.status !== 'ALL') p.set('status', query.status);
  if (query.keyword) p.set('keyword', query.keyword);
  const token = localStorage.getItem('yd_token');
  const url = `/adminapi/card/cdk/export?${p.toString()}&__t=${Date.now()}`;
  try {
    const r = await fetch(url, { headers: { 'Authori-zation': 'Bearer ' + token } });
    if (!r.ok) {
      let msg = `导出失败（HTTP ${r.status}）`;
      try { const body = await r.json(); msg = body?.msg || msg; } catch { /* ignore */ }
      ElMessage.error(msg);
      return;
    }
    const blob = await r.blob();
    // 修复：服务端错误包络是 HTTP 200 的 JSON，不能当 CSV 下载
    if (blob.type.includes('json')) {
      const body = JSON.parse(await blob.text());
      ElMessage.error(body.msg || '导出失败');
      return;
    }
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = '卡密导出.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // 下载启动后再撤销，避免当前微任务立即 revoke 导致下载失败
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  } catch {
    ElMessage.error('导出请求失败');
  }
}

async function voidOne(row) {
  await ElMessageBox.confirm(`作废卡密 ${row.card_no}？`, '提示', { type: 'warning' });
  await http.post(`/card/cdk/void/${row.id}`);
  ElMessage.success('已作废');
  load();
}

async function voidBatch() {
  await ElMessageBox.confirm(`批量作废选中的 ${selection.value.length} 张未用卡密？`, '提示', { type: 'warning' });
  const d = await http.post('/card/cdk/void_batch', { ids: selection.value.map((r) => r.id) });
  ElMessage.success(`已作废 ${d.voided} 张`);
  load();
}

onMounted(async () => {
  types.value = await http.get('/card/card_type');
  load(1);
});
</script>
