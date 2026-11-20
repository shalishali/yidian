<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">素材库</div>
      <div class="yd-toolbar">
        <el-cascader v-model="pid" :options="cats" :props="{ value: 'id', label: 'name', checkStrictly: true, emitPath: false }" placeholder="全部分类" clearable style="width:200px" @change="load(1)" />
        <el-input v-model="realName" placeholder="搜索文件名" clearable style="width:180px" @keyup.enter="load(1)" />
        <el-button type="primary" :icon="Search" @click="load(1)">查询</el-button>
        <div class="grow"></div>
        <el-button :icon="FolderAdd" @click="newCat">新建分类</el-button>
        <el-upload :show-file-list="false" :http-request="upload" multiple accept="image/*,video/*">
          <el-button type="primary" :icon="Upload">上传素材</el-button>
        </el-upload>
      </div>

      <el-row :gutter="14">
        <el-col :span="4" v-for="f in rows" :key="f.att_id">
          <div class="yd-card" style="padding:10px;position:relative;">
            <el-image :src="f.satt_dir" fit="cover" style="width:100%;height:120px;border-radius:8px;" :preview-src-list="[f.att_dir]" />
            <div style="font-size:12px;color:var(--yd-ink-2);margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">{{ f.real_name }}</div>
            <el-button size="small" circle type="danger" :icon="Delete" style="position:absolute;top:4px;right:4px;" @click="del(f)" />
            <el-button size="small" circle type="primary" :icon="CopyDocument" style="position:absolute;top:4px;right:40px;" @click="copy(f)" />
          </div>
        </el-col>
      </el-row>
      <el-empty v-if="!rows.length" description="暂无素材" />
      <div class="yd-pager">
        <el-pagination background layout="total, prev, pager, next" :total="count" :page-size="limit" v-model:current-page="page" @current-change="load()" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { Search, Upload, FolderAdd, Delete, CopyDocument } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../api';

const cats = ref([]);
const rows = ref([]);
const count = ref(0);
const page = ref(1);
const limit = 24;
const pid = ref(null);
const realName = ref('');

async function load(p) {
  if (p) page.value = p;
  const d = await http.get('/file/file', {
    params: { page: page.value, limit, pid: pid.value || '', real_name: realName.value },
  });
  rows.value = d.list;
  count.value = d.count;
}

async function loadCats() {
  cats.value = await http.get('/file/category');
}

async function upload(opt) {
  const fd = new FormData();
  fd.append('file', opt.file);
  fd.append('pid', String(pid.value || 0));
  await http.post('/file/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  ElMessage.success('上传成功');
  load();
}

async function newCat() {
  const res = await ElMessageBox.prompt('分类名称', '新建分类', { inputPlaceholder: '名称' }).catch(() => null);
  if (!res || !res.value) return;
  await http.post('/file/category/save', { name: res.value, pid: typeof pid.value === 'number' ? pid.value : 0 });
  ElMessage.success('已创建');
  loadCats();
}

async function del(f) {
  await ElMessageBox.confirm(`删除素材「${f.real_name}」？`, '提示', { type: 'warning' });
  await http.post(`/file/file/delete/${f.att_id}`);
  load();
}

function copy(f) {
  navigator.clipboard.writeText(location.origin + f.att_dir);
  ElMessage.success('链接已复制');
}

onMounted(() => { load(1); loadCats(); });
</script>
