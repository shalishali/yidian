<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">消息模板</div>
      <div class="yd-toolbar">
        <el-button type="primary" :icon="Plus" @click="edit()">新建模板</el-button>
      </div>
      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column prop="name" label="模板名称" width="180" />
        <el-table-column label="类型" width="90">
          <template #default="{ row }">
            <el-tag :type="row.type === 'image' ? 'warning' : 'primary'" size="small">{{ row.type === 'image' ? '图片' : '文本' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="content" label="内容" min-width="320" show-overflow-tooltip />
        <el-table-column label="操作" width="130">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="edit(row)">编辑</el-button>
            <el-button link type="danger" size="small" @click="del(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="count > query.limit" class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="query.limit"
          v-model:current-page="query.page" @current-change="load()" />
      </div>
    </div>

    <el-dialog v-model="dlg" :title="form.id ? '编辑模板' : '新建模板'" width="520px">
      <el-form label-width="90px">
        <el-form-item label="模板名称">
          <el-input v-model="form.name" placeholder="如：发货说明" />
        </el-form-item>
        <el-form-item label="类型">
          <el-radio-group v-model="form.type">
            <el-radio value="text">文本</el-radio>
            <el-radio value="image">图片</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.type === 'text'" label="文本内容">
          <el-input v-model="form.content" type="textarea" :rows="4" />
        </el-form-item>
        <el-form-item v-else label="图片">
          <el-upload :show-file-list="false" :http-request="upload" accept="image/*">
            <el-image v-if="form.image_url" :src="form.image_url" style="width:120px;height:90px;border-radius:8px;" fit="cover" />
            <el-button v-else>上传图片</el-button>
          </el-upload>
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
const loading = ref(false);
const count = ref(0);
const query = reactive({ page: 1, limit: 10 });
const dlg = ref(false);
const form = reactive({ id: null, name: '', type: 'text', content: '', image_url: '' });

async function load(p) {
  if (p) query.page = p;
  loading.value = true;
  try {
    const d = await http.get('/home/Messagemt/list', { params: query });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

function edit(row) {
  Object.assign(form, row ? {
    id: row.id, name: row.name, type: row.type, content: row.type === 'image' ? '' : row.content, image_url: row.type === 'image' ? row.content : '',
  } : { id: null, name: '', type: 'text', content: '', image_url: '' });
  dlg.value = true;
}

async function upload(opt) {
  const fd = new FormData();
  fd.append('file', opt.file);
  fd.append('pid', '0');
  const d = await http.post('/file/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  form.image_url = d.url;
}

async function save() {
  await http.post('/home/Messagemt/save', { ...form });
  ElMessage.success('已保存');
  dlg.value = false;
  load();
}

async function del(row) {
  await ElMessageBox.confirm(`删除模板「${row.name}」？`, '提示', { type: 'warning' });
  await http.post(`/home/Messagemt/delete/${row.id}`);
  ElMessage.success('已删除');
  load();
}

onMounted(load);
</script>
