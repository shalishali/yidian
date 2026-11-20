<template>
  <div class="yd-page">
    <div class="yd-card" style="max-width:980px;">
      <div class="yd-card-title">{{ isEdit ? '编辑重发布' : '新建发布商品' }}</div>

      <el-form :model="form" label-width="110px" v-loading="loading">
        <div class="yd-form-sec">
          <div class="t">基本信息</div>
          <el-form-item label="商品标题" required>
            <div style="width:100%;display:flex;gap:8px;">
              <el-input v-model="form.store_name" maxlength="30" show-word-limit placeholder="30 字以内，含关键词更容易被搜到" style="flex:1;" />
              <el-button :loading="aiLoading" :disabled="!form.store_name" @click="aiDescribe">✨AI 文案</el-button>
            </div>
          </el-form-item>
          <el-form-item label="商品描述">
            <el-input v-model="form.store_info" type="textarea" :rows="5" placeholder="支持多行描述、营销话术、售后说明" />
          </el-form-item>
          <el-form-item label="商品图" required>
            <div>
              <el-upload list-type="picture-card" :show-file-list="false" :http-request="uploadImg" accept="image/*">
                <el-icon style="font-size:22px;"><Plus /></el-icon>
              </el-upload>
              <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;">
                <div v-for="(img, i) in form.slider_image" :key="i" style="position:relative;width:92px;height:92px;">
                  <el-image :src="img" fit="cover" style="width:92px;height:92px;border-radius:8px;" :preview-src-list="form.slider_image" :initial-index="i" />
                  <el-button size="small" circle type="danger" :icon="Delete" style="position:absolute;right:-8px;top:-8px;" @click="form.slider_image.splice(i, 1)" />
                </div>
              </div>
              <div style="color:#9A9EB8;font-size:12px;margin-top:8px;">第一张为主图；真实闲鱼发布要求图为闲鱼 CDN 外链（连接层负责转存）</div>
            </div>
          </el-form-item>
          <el-form-item label="类目">
            <el-cascader v-model="catePath" :options="categories" :props="{ value: 'value', label: 'label' }" placeholder="选择三级类目" style="width:320px;" />
          </el-form-item>
          <el-form-item label="发货地">
            <el-cascader v-model="form.address" :options="regions" placeholder="省 / 市 / 区" style="width:320px;" />
          </el-form-item>
        </div>

        <div class="yd-form-sec">
          <div class="t">价格与库存</div>
          <el-row>
            <el-col :span="12">
              <el-form-item label="售价(元)">
                <el-input-number v-model="form.price" :min="0" :precision="2" :step="1" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="库存">
                <el-input-number v-model="form.quan" :min="1" :max="99999" />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row>
            <el-col :span="12">
              <el-form-item label="运费(元)">
                <el-input-number v-model="form.freight" :min="0" :precision="2" />
                <span style="margin-left:8px;color:#9A9EB8;">0 = 包邮</span>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="虚拟商品">
                <el-switch v-model="form.is_virtual" :active-value="1" :inactive-value="0" />
              </el-form-item>
            </el-col>
          </el-row>
        </div>

        <div class="yd-form-sec">
          <div class="t">发布选项</div>
          <el-form-item label="发布店铺" required>
            <el-select v-model="form.nick" multiple placeholder="选择要发布到的店铺（可多选）" style="width:100%;">
              <el-option v-for="s in shops" :key="s.zhanghu" :label="`${s.name}（${s.online ? '在线' : '离线'}）`" :value="s.zhanghu" />
            </el-select>
          </el-form-item>
          <el-form-item label="自动擦亮">
            <el-switch v-model="form.polishing_open" />
            <el-time-select v-if="form.polishing_open" v-model="form.polishing_time" start="00:00" step="00:30" end="23:30" style="width:130px;margin-left:12px;" placeholder="时间" />
            <span style="margin-left:8px;color:#9A9EB8;">定时把商品顶到前面</span>
          </el-form-item>
          <el-form-item label="定时发布">
            <el-switch v-model="form.dsfabu_open" :active-value="1" :inactive-value="0" />
            <el-date-picker v-if="form.dsfabu_open" v-model="form.dsfabu_time" type="datetime" style="margin-left:12px;" placeholder="选择时间" />
          </el-form-item>
          <el-form-item label="预售">
            <el-switch v-model="form.presale" />
            <el-input-number v-if="form.presale" v-model="form.presale_day" :min="1" :max="30" style="margin-left:12px;" />
            <span style="margin-left:8px;color:#9A9EB8;">天</span>
          </el-form-item>
          <el-form-item label="限购">
            <el-switch v-model="form.is_limit" />
            <template v-if="form.is_limit">
              <el-input-number v-model="form.limit_num" :min="1" style="margin-left:12px;" />
              <el-select v-model="form.limit_type" style="width:110px;margin-left:8px;">
                <el-option label="每日" :value="0" />
                <el-option label="每单" :value="1" />
              </el-select>
            </template>
          </el-form-item>
          <el-form-item label="口令词">
            <el-input v-model="form.command_word" placeholder="买家通过口令搜索到此商品" style="width:260px;" />
          </el-form-item>
        </div>

        <div style="text-align:right;">
          <el-button @click="$router.back()">返回</el-button>
          <el-button type="primary" :loading="saving" @click="save">{{ isEdit ? '保存并重发布' : '立即发布' }}</el-button>
        </div>
      </el-form>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Delete } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const route = useRoute();
const router = useRouter();
const editId = computed(() => route.query.id || '');
const isEdit = computed(() => !!editId.value);
const loading = ref(false);
const saving = ref(false);

const form = reactive({
  store_name: '', store_info: '', slider_image: [], cate_id: [], address: [],
  price: 9.9, quan: 100, freight: 0, postage: 0,
  is_virtual: 0, virtual_type: 0,
  polishing_open: false, polishing_time: '08:00',
  dsfabu_open: 0, dsfabu_time: '',
  presale: false, presale_day: 1,
  is_limit: false, limit_type: 0, limit_num: 1,
  command_word: '', min_qty: 1, ficti: 0,
  nick: [], nick_id: '', is_show: 1,
});
const catePath = ref([]);
const categories = ref([]);
const shops = ref([]);

/* 内置省市区（演示级：省+市两级映射到 [省ID,市ID,区ID] 演示值） */
const regions = [
  { value: 23, label: '广东省', children: [{ value: 274, label: '深圳市', children: [{ value: 2728, label: '南山区' }, { value: 2729, label: '福田区' }] }, { value: 275, label: '广州市', children: [{ value: 2735, label: '天河区' }] }] },
  { value: 11, label: '北京市', children: [{ value: 110, label: '北京市', children: [{ value: 1101, label: '朝阳区' }, { value: 1102, label: '海淀区' }] }] },
  { value: 31, label: '上海市', children: [{ value: 310, label: '上海市', children: [{ value: 3101, label: '浦东新区' }] }] },
  { value: 33, label: '浙江省', children: [{ value: 331, label: '杭州市', children: [{ value: 3311, label: '西湖区' }] }] },
];

const aiLoading = ref(false);
async function aiDescribe() {
  // ✨AI 文案：基于标题生成合规描述（经 xy → GLM；失败回退模板）
  aiLoading.value = true;
  try {
    const d = await http.post('/collect/ai_copy', { name: form.store_name });
    if (d.title) form.store_name = d.title;
    if (d.description) form.store_info = d.description;
    ElMessage.success('AI 文案已生成（可再手改）');
  } catch (e) {
    ElMessage.error('AI 生成失败：' + (e?.message || '检查 xy 在线与 llm 配置'));
  } finally { aiLoading.value = false; }
}

async function uploadImg(opt) {
  const fd = new FormData();
  fd.append('file', opt.file);
  fd.append('pid', '0');
  const d = await http.post('/file/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  form.slider_image.push(d.url);
  ElMessage.success('已上传');
}

async function save() {
  if (!form.store_name) return ElMessage.warning('请填写商品标题');
  if (!form.slider_image.length) return ElMessage.warning('请至少上传一张商品图');
  if (!form.nick.length) return ElMessage.warning('请选择发布店铺');
  form.cate_id = catePath.value;
  saving.value = true;
  try {
    // 修复：本地时区格式化（原 toISOString 会偏移 8 小时）
    const fmtLocal = (d) => {
      const p = (n) => String(n).padStart(2, '0');
      const dt = new Date(d);
      return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
    };
    await http.post(`/product/product_goods/${isEdit.value ? editId.value : 0}`, {
      ...form,
      dsfabu_time: form.dsfabu_time ? fmtLocal(form.dsfabu_time) : '',
    });
    ElMessage.success(isEdit.value ? '已保存并重发布' : '发布成功');
    router.push('/product/list');
  } finally { saving.value = false; }
}

/** 修复：按叶子值反查完整类目路径（el-cascader 回显需要全路径） */
function findCatePath(tree, value, trail = []) {
  for (const n of tree || []) {
    const cur = [...trail, n.value];
    if (n.value === value) return cur;
    if (n.children) {
      const hit = findCatePath(n.children, value, cur);
      if (hit) return hit;
    }
  }
  return null;
}

onMounted(async () => {
  loading.value = true;
  try {
    [categories.value, shops.value] = await Promise.all([
      http.get('/product/category/cascader/1'),
      http.get('/home/getdianpu'),
    ]);
    if (isEdit.value) {
      const d = await http.get(`/product/productedit/${editId.value}`);
      Object.assign(form, {
        store_name: d.store_name, store_info: d.store_info,
        slider_image: d.slider_image || [], address: d.address || [],
        price: d.price, quan: d.quan, freight: d.freight, postage: d.postage,
        is_virtual: d.is_virtual, virtual_type: d.virtual_type || 0,
        polishing_open: !!d.polishing_open, polishing_time: d.polishing_time || '08:00',
        dsfabu_open: d.dsfabu_open || 0, dsfabu_time: d.dsfabu_time || '',
        presale: !!d.presale, presale_day: d.presale_day || 1,
        is_limit: !!d.is_limit, limit_type: d.limit_type || 0, limit_num: d.limit_num || 1,
        command_word: d.command_word || '', min_qty: d.min_qty || 1, ficti: d.ficti || 0,
        nick: d.nick?.length ? d.nick : [],
      });
      catePath.value = d.cate_id ? (findCatePath(categories.value, Number(d.cate_id)) || [Number(d.cate_id)]) : [];
      form.cate_id = catePath.value;
    }
  } finally { loading.value = false; }
});
</script>
