<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">黑名单</div>
      <div class="yd-toolbar">
        <el-button type="primary" :icon="Plus" @click="edit()">拉黑买家</el-button>
      </div>
      <el-table :data="rows" stripe>
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column prop="buyer_uid" label="买家ID" min-width="140">
          <template #default="{ row }"><span class="yd-mono" style="font-size:12px;">{{ row.buyer_uid }}</span></template>
        </el-table-column>
        <el-table-column prop="nick" label="昵称" width="130" />
        <el-table-column prop="reason" label="原因" min-width="200" show-overflow-tooltip />
        <el-table-column label="自动关单" width="100">
          <template #default="{ row }">
            <el-tag :type="row.auto_close ? 'danger' : 'info'" size="small">{{ row.auto_close ? '开启' : '关闭' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="拉黑时间" width="160">
          <template #default="{ row }">{{ fmt(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button link type="danger" size="small" @click="del(row)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="10" v-model:current-page="page" @current-change="load()" />
      </div>
    </div>

    <el-dialog v-model="dlg" title="拉黑买家" width="440px">
      <el-form label-width="90px">
        <el-form-item label="买家ID">
          <el-input v-model="form.buyer_uid" class="yd-mono" placeholder="u_123456" />
        </el-form-item>
        <el-form-item label="昵称">
          <el-input v-model="form.nick" />
        </el-form-item>
        <el-form-item label="原因">
          <el-input v-model="form.reason" placeholder="如：恶意退款" />
        </el-form-item>
        <el-form-item label="自动关单">
          <el-switch v-model="form.auto_close" />
          <span style="margin-left:8px;color:#9A9EB8;font-size:12px;">下单命中时自动关闭订单</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dlg = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue';
import { Plus } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';

const rows = ref([]);
const count = ref(0);
const page = ref(1);
const dlg = ref(false);
const form = reactive({ buyer_uid: '', nick: '', reason: '', auto_close: true });
const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—');

async function load() {
  const d = await http.get('/home/Blacklist/list', { params: { page: page.value, limit: 10 } });
  rows.value = d.list;
  count.value = d.count;
}

function edit() {
  Object.assign(form, { buyer_uid: '', nick: '', reason: '', auto_close: true });
  dlg.value = true;
}

async function save() {
  await http.post('/home/Blacklist/save', form);
  ElMessage.success('已加入黑名单');
  dlg.value = false;
  load();
}

async function del(row) {
  await ElMessageBox.confirm(`移除「${row.nick || row.buyer_uid}」的黑名单？移除后可正常下单`, '提示', { type: 'warning' });
  await http.post(`/home/Blacklist/delete/${row.id}`);
  ElMessage.success('已移除');
  load();
}

onMounted(load);
</script>
