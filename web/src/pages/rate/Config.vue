<template>
  <div class="yd-page">
    <div class="yd-card" style="max-width:860px;">
      <div class="yd-card-title">自动评价配置</div>
      <el-form :model="form" label-width="110px" v-loading="loading">
        <el-form-item label="自动评价">
          <el-switch v-model="form.auto_rate" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <el-form-item label="触发条件">
          <el-radio-group v-model="form.auto_rate_trigger">
            <el-radio :value="0">发货后立即评价</el-radio>
            <el-radio :value="1">买家好评后评价</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="匿名评价">
          <el-switch v-model="form.auto_rate_anonymous" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <el-form-item label="评价文案">
          <div style="width:100%;">
            <el-input v-model="form.rate_content_1" placeholder="文案一（三条轮换使用）" style="margin-bottom:8px;" />
            <el-input v-model="form.rate_content_2" placeholder="文案二" style="margin-bottom:8px;" />
            <el-input v-model="form.rate_content_3" placeholder="文案三" />
          </div>
        </el-form-item>
        <el-form-item label="绑定商品">
          <el-input v-model="form.bind_goods_ids" placeholder="商品ID，逗号分隔；留空=全部商品" class="yd-mono" />
        </el-form-item>

        <div class="yd-form-sec" style="margin-top:8px;">
          <div class="t">好评送礼</div>
          <el-form-item label="送礼开关">
            <el-radio-group v-model="form.gift_type">
              <el-radio :value="0">关闭</el-radio>
              <el-radio :value="1">送卡卷</el-radio>
              <el-radio :value="2">送网盘</el-radio>
            </el-radio-group>
          </el-form-item>
          <template v-if="form.gift_type === 1">
            <el-form-item label="卡卷类型">
              <el-select v-model="form.gift_cdk_type_id" style="width:280px;" placeholder="选择送礼卡卷类型">
                <el-option v-for="t in cdkTypes" :key="t.id" :label="`${t.name}（剩 ${t.unused}）`" :value="t.id" />
              </el-select>
            </el-form-item>
            <el-form-item label="送礼数量">
              <el-input-number v-model="form.gift_cdk_send_num" :min="1" :max="20" />
            </el-form-item>
          </template>
          <el-form-item v-if="form.gift_type === 2" label="网盘内容">
            <el-input v-model="form.gift_wp_txt" type="textarea" :rows="2" placeholder="好评后追加发送的网盘链接" />
          </el-form-item>
        </div>

        <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
      </el-form>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const form = reactive({
  auto_rate: 0, auto_rate_trigger: 0, auto_rate_anonymous: 0,
  rate_content_1: '', rate_content_2: '', rate_content_3: '',
  gift_type: 0, gift_cdk_type_id: null, gift_cdk_send_num: 1, gift_wp_txt: '',
  bind_goods_ids: '',
});
const cdkTypes = ref([]);
const loading = ref(false);
const saving = ref(false);

async function load() {
  loading.value = true;
  try {
    Object.assign(form, await http.get('/home/rate_config'));
    cdkTypes.value = await http.get('/card/card_type');
  } finally { loading.value = false; }
}

async function save() {
  saving.value = true;
  try {
    Object.assign(form, await http.post('/home/rate_config', form));
    ElMessage.success('已保存');
  } finally { saving.value = false; }
}

onMounted(load);
</script>
