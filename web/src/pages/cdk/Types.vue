<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">卡卷类型</div>
      <div class="yd-toolbar">
        <el-button type="primary" :icon="Plus" @click="edit()">新建类型</el-button>
      </div>
      <el-table :data="rows" stripe>
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column prop="name" label="类型名称" min-width="150" />
        <el-table-column prop="start_name" label="起始卡号规则" width="120" />
        <el-table-column label="卡密" width="260">
          <template #default="{ row }">
            <span>共 {{ row.total }} 张 · </span>
            <span style="color:#0FA36B;">未用 {{ row.unused }}</span> ·
            <span style="color:#9A9EB8;">已用 {{ row.used }}</span> ·
            <span style="color:#F56C6C;">作废 {{ row.voided }}</span>
          </template>
        </el-table-column>
        <el-table-column label="库存预警" width="110">
          <template #default="{ row }">
            <el-tag :type="row.low_stock ? 'danger' : 'success'" size="small" effect="plain">
              {{ row.low_stock ? '库存不足' : '充足' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="160">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="edit(row)">编辑</el-button>
            <el-button link type="primary" size="small" @click="goImport(row)">导入卡密</el-button>
            <el-button link type="danger" size="small" @click="del(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="dlg" :title="form.id ? '编辑类型' : '新建类型'" width="440px">
      <el-form label-width="100px">
        <el-form-item label="类型名称">
          <el-input v-model="form.name" placeholder="如：视频会员月卡" />
        </el-form-item>
        <el-form-item label="起始卡号">
          <el-input v-model="form.start_name" placeholder="如 VIPM（仅备注）" />
        </el-form-item>
        <el-form-item label="预警阈值">
          <el-input-number v-model="form.stock_warn" :min="1" />
          <span style="margin-left:8px;color:#9A9EB8;">剩余低于此值触发预警</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dlg = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <!-- 批量导入 -->
    <el-dialog v-model="importDlg" title="批量导入卡密" width="560px">
      <el-alert type="info" :closable="false" style="margin-bottom:12px;"
        title="一行一张卡：卡号----密码（或 卡号,密码 / 仅卡号）。重复卡号自动跳过。" />
      <el-form label-width="90px">
        <el-form-item label="卡卷类型">
          <el-select v-model="importForm.type_id" style="width:240px;">
            <el-option v-for="t in rows" :key="t.id" :label="t.name" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="卡密内容">
          <el-input v-model="importForm.text" type="textarea" :rows="9" placeholder="VIPM100001----38s9d2&#10;VIPM100002----k3j8d1" class="yd-mono" />
        </el-form-item>
        <el-form-item>
          <el-upload :show-file-list="false" accept=".txt,.csv" :http-request="readFile">
            <el-button>从 txt/csv 文件读取</el-button>
          </el-upload>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="importDlg = false">取消</el-button>
        <el-button type="primary" @click="doImport">导入</el-button>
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
const dlg = ref(false);
const form = reactive({ id: null, name: '', start_name: '', stock_warn: 10 });

const importDlg = ref(false);
const importForm = reactive({ type_id: null, text: '' });

async function load() { rows.value = await http.get('/card/card_type'); }

function edit(row) {
  Object.assign(form, row ? { id: row.id, name: row.name, start_name: row.start_name, stock_warn: row.stock_warn } : { id: null, name: '', start_name: '', stock_warn: 10 });
  dlg.value = true;
}

async function save() {
  await http.post('/card/card_type/save', form);
  ElMessage.success('已保存');
  dlg.value = false;
  load();
}

async function del(row) {
  await ElMessageBox.confirm(`删除类型「${row.name}」？未使用的卡密将一并删除`, '提示', { type: 'warning' });
  await http.post(`/card/card_type/delete/${row.id}`);
  ElMessage.success('已删除');
  load();
}

function goImport(row) {
  importForm.type_id = row.id;
  importForm.text = '';
  importDlg.value = true;
}

function readFile(opt) {
  const reader = new FileReader();
  reader.onload = () => {
    importForm.text = String(reader.result || '').trim();
    ElMessage.success('文件已读取，确认后导入');
  };
  reader.readAsText(opt.file, 'utf-8');
}

async function doImport() {
  const d = await http.post('/card/cdk/import', importForm);
  ElMessage.success(`导入成功 ${d.imported} 条，跳过 ${d.skipped} 条`);
  importDlg.value = false;
  load();
}

onMounted(load);
</script>
