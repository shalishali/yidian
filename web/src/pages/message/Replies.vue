<template>
  <div class="yd-page">
    <div class="yd-card">
      <div class="yd-card-title">自动回复规则</div>
      <div class="yd-toolbar">
        <el-button type="primary" :icon="Plus" @click="edit()">新建规则</el-button>
        <div class="grow"></div>
        <el-input v-model="testText" placeholder="试跑：输入买家消息…" style="width:260px" @keyup.enter="runTest" />
        <el-button @click="runTest">试跑</el-button>
      </div>

      <el-table :data="rows" stripe v-loading="loading">
        <el-table-column prop="id" label="ID" width="60" />
        <el-table-column label="匹配" width="200">
          <template #default="{ row }">
            <el-tag size="small" :type="{ exact: 'primary', fuzzy: 'warning', regex: 'danger' }[row.match_type]">
              {{ { exact: '精确', fuzzy: '模糊', regex: '正则' }[row.match_type] }}
            </el-tag>
            <span style="margin-left:6px;" class="yd-mono">{{ row.keyword }}</span>
          </template>
        </el-table-column>
        <el-table-column label="范围" width="100">
          <template #default="{ row }">
            {{ row.scope === 'global' ? '全局' : `指定商品${row.goods_ids.length}个` }}
          </template>
        </el-table-column>
        <el-table-column label="回复" min-width="280" show-overflow-tooltip>
          <template #default="{ row }">
            <el-tag v-if="row.reply_template_name" type="success" size="small" style="margin-right:6px;">模板:{{ row.reply_template_name }}</el-tag>
            {{ row.reply_content || '（见模板）' }}
          </template>
        </el-table-column>
        <el-table-column label="启用" width="80">
          <template #default="{ row }">
            <el-switch v-model="row.enabled" :active-value="1" :inactive-value="0" @change="toggle(row)" />
          </template>
        </el-table-column>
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

    <el-dialog v-model="dlg" :title="form.id ? '编辑规则' : '新建规则'" width="540px">
      <el-form label-width="100px">
        <el-form-item label="匹配方式">
          <el-radio-group v-model="form.match_type">
            <el-radio value="exact">精确匹配</el-radio>
            <el-radio value="fuzzy">模糊包含</el-radio>
            <el-radio value="regex">正则表达式</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="关键词">
          <el-input v-model="form.keyword" class="yd-mono" placeholder="如：怎么发货 / ^发货.*吗$" />
        </el-form-item>
        <el-form-item label="生效范围">
          <el-radio-group v-model="form.scope">
            <el-radio value="global">全局</el-radio>
            <el-radio value="goods">指定商品</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.scope === 'goods'" label="商品ID">
          <el-select v-model="form.goods_ids" multiple filterable style="width:100%;" placeholder="选择商品">
            <el-option v-for="p in products" :key="p.goods_id" :label="p.store_name" :value="p.goods_id" />
          </el-select>
        </el-form-item>
        <el-form-item label="回复模板">
          <el-select v-model="form.reply_template_id" clearable style="width:100%;" placeholder="关联消息模板">
            <el-option v-for="t in templates" :key="t.id" :label="t.name" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="直接回复">
          <el-input v-model="form.reply_content" type="textarea" :rows="2" placeholder="不关联模板时，直接回复此内容" />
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
const templates = ref([]);
const products = ref([]);
const testText = ref('');
const dlg = ref(false);
const form = reactive({ id: null, scope: 'global', goods_ids: [], match_type: 'fuzzy', keyword: '', reply_template_id: null, reply_content: '', enabled: 1 });

async function load(p) {
  if (p) query.page = p;
  loading.value = true;
  try {
    const d = await http.get('/home/reply_rule/list', { params: query });
    rows.value = d.list;
    count.value = d.count;
  } finally { loading.value = false; }
}

function edit(row) {
  Object.assign(form, row ? {
    id: row.id, scope: row.scope, goods_ids: row.goods_ids || [], match_type: row.match_type,
    keyword: row.keyword, reply_template_id: row.reply_template_id, reply_content: row.reply_content, enabled: row.enabled,
  } : { id: null, scope: 'global', goods_ids: [], match_type: 'fuzzy', keyword: '', reply_template_id: null, reply_content: '', enabled: 1 });
  dlg.value = true;
}

async function save() {
  await http.post('/home/reply_rule/save', form);
  ElMessage.success('已保存');
  dlg.value = false;
  load();
}

async function toggle(row) {
  await http.post('/home/reply_rule/save', { ...row });
}

async function del(row) {
  await ElMessageBox.confirm('删除该规则？', '提示', { type: 'warning' });
  await http.post(`/home/reply_rule/delete/${row.id}`);
  load();
}

async function runTest() {
  if (!testText.value) return;
  const d = await http.post('/home/reply_rule/test', { content: testText.value });
  if (d.hit) {
    ElMessage({ type: 'success', message: `命中规则「${d.rule.keyword}」→ ${d.reply}`, duration: 5000 });
  } else {
    ElMessage.info('未命中任何规则');
  }
}

onMounted(async () => {
  load();
  const [t, p] = await Promise.all([
    http.get('/home/Messagemt/list', { params: { page: 1, limit: 100 } }),
    http.get('/product/product', { params: { page: 1, limit: 100 } }),
  ]);
  templates.value = t.list;
  products.value = p.list;
});
</script>
