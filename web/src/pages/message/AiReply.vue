<template>
  <div class="yd-page">
    <div class="el-alert el-alert--info is-light" style="border-radius:12px;padding:14px 18px;margin-bottom:14px;">
      <b>AI 智能回复</b>：关键词规则未命中时，AI 分析买家问题生成智能回复（走 xy GLM 通道，无需自配 Key）。
      关键词规则仍优先生效，AI 是兜底层。
    </div>

    <el-row :gutter="14">
      <el-col :span="14">
        <div class="yd-card">
          <div class="yd-card-title">基础设置</div>
          <el-form label-width="110px">
            <el-form-item label="AI 回复开关">
              <el-switch v-model="form.enabled" :active-value="1" :inactive-value="0" />
              <span style="margin-left:10px;color:#9A9EB8;font-size:12px;">关闭时仅关键词规则回复</span>
            </el-form-item>
            <el-form-item label="最大回复长度">
              <el-input-number v-model="form.maxLen" :min="50" :max="1000" :step="50" />
              <span style="margin-left:10px;color:#9A9EB8;font-size:12px;">字（推荐 300-500）</span>
            </el-form-item>
            <el-form-item label="系统提示词">
              <div style="width:100%;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
                  <el-button v-for="t in presets" :key="t.name" size="small" plain @click="form.prompt = t.prompt">
                    {{ t.name }}
                  </el-button>
                </div>
                <el-input v-model="form.prompt" type="textarea" :rows="5" maxlength="1500" show-word-limit
                  placeholder="你是一个专业的电商客服助手…" />
              </div>
            </el-form-item>
            <el-form-item label="快捷短语库">
              <el-input v-model="phrasesText" type="textarea" :rows="4" placeholder="每行一条，AI 会优先使用这些短语回复" />
            </el-form-item>
            <el-form-item label="仅回复关键词">
              <el-input v-model="whitelistText" placeholder="逗号/换行分隔；留空=不限，AI 兜底所有未命中消息" />
              <span style="color:#9A9EB8;font-size:12px;">配置后仅包含这些词的消息才触发 AI</span>
            </el-form-item>
            <el-form-item label="屏蔽关键词">
              <el-input v-model="blacklistText" placeholder="逗号/换行分隔；命中这些词不触发 AI 回复" />
            </el-form-item>
            <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
          </el-form>
        </div>
      </el-col>

      <el-col :span="10">
        <div class="yd-card">
          <div class="yd-card-title">试跑（与引擎实际决策同链路）</div>
          <el-input v-model="testText" type="textarea" :rows="3" placeholder="输入买家消息，如：这个资料清晰吗，用什么打开？" />
          <div style="margin-top:10px;display:flex;gap:10px;align-items:center;">
            <el-button type="primary" :loading="testing" :disabled="!testText" @click="runTest">试跑</el-button>
            <span style="color:#9A9EB8;font-size:12px;">自动回复总开关也需开启</span>
          </div>
          <template v-if="testResult">
            <el-divider />
            <div style="font-size:13px;">
              <div style="margin-bottom:6px;">
                命中方式：
                <el-tag v-if="testResult.hit" size="small" :type="testResult.rule && testResult.rule.matchType === 'ai' ? 'warning' : 'success'">
                  {{ testResult.rule && testResult.rule.matchType === 'ai' ? 'AI 智能回复' : (testResult.rule ? '关键词「' + testResult.rule.keyword + '」' : '—') }}
                </el-tag>
                <el-tag v-else size="small" type="info">未命中</el-tag>
              </div>
              <pre v-if="testResult.reply" style="white-space:pre-wrap;background:#F7F7FD;border-radius:8px;padding:12px;font-size:12.5px;margin:0;">{{ testResult.reply }}</pre>
            </div>
          </template>
        </div>
        <div class="yd-card" style="margin-top:14px;">
          <div class="yd-card-title">生效说明</div>
          <div style="font-size:12.5px;color:var(--yd-ink-2);line-height:2;">
            · 消息到达 → 先匹配关键词规则（精确/模糊/正则）<br />
            · 未命中且 AI 开启 → AI 生成回复（短语库优先、黑名单拦截）<br />
            · 当前可在模拟测试台/本页试跑验证；真实买家消息事件接入 Ydisks 聊天流为下一步
          </div>
        </div>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue';
import { ElMessage } from 'element-plus';
import http from '../../api';

const form = reactive({ enabled: 0, maxLen: 300, prompt: '' });
const phrasesText = ref('');
const whitelistText = ref('');
const blacklistText = ref('');
const saving = ref(false);

const presets = [
  { name: '电商客服', prompt: '你是一个专业的电商客服助手，请友好、专业、简洁地回答客户的问题。' },
  { name: '正式商务', prompt: '你是一位正式、专业的商务客服，用语规范、条理清晰，回答客户关于商品与订单的问题。' },
  { name: '亲切友好', prompt: '你是一位亲切友好的小店客服，语气热情自然，像朋友一样回答客户问题，可适当使用语气词。' },
  { name: '简洁高效', prompt: '你是客服助手，用最简洁的话直接回答问题，不废话，不超过三句话。' },
  { name: '技术支持', prompt: '你是技术支持客服，擅长解答电子资料/网盘使用问题（下载、打开、转存、密码等），给出具体操作步骤。' },
  { name: '售后服务', prompt: '你是售后客服，耐心处理退换、补发、链接失效等售后问题，先安抚再给解决方案。' },
  { name: '销售顾问', prompt: '你是销售顾问，善于介绍商品卖点、打消顾虑、促成下单，语气自然不硬推销。' },
  { name: '教育培训', prompt: '你是教育课程客服，熟悉课程内容与学习方式，耐心解答学员关于资料与学习的问题。' },
];

async function load() {
  const d = await http.get('/home/ai_reply/config');
  Object.assign(form, { enabled: Number(d.enabled) || 0, maxLen: d.maxLen || 300, prompt: d.prompt || '' });
  phrasesText.value = (d.phrases || []).join('\n');
  whitelistText.value = (d.whitelist || []).join(',');
  blacklistText.value = (d.blacklist || []).join(',');
}

async function save() {
  saving.value = true;
  try {
    await http.post('/home/ai_reply/config', {
      enabled: form.enabled, maxLen: form.maxLen, prompt: form.prompt,
      phrases: phrasesText.value, whitelist: whitelistText.value, blacklist: blacklistText.value,
    });
    ElMessage.success('AI 智能回复配置已保存');
  } finally { saving.value = false; }
}

const testText = ref('');
const testing = ref(false);
const testResult = ref(null);
async function runTest() {
  testing.value = true;
  try {
    testResult.value = await http.post('/engine/simulate_message', { content: testText.value });
  } finally { testing.value = false; }
}

onMounted(load);
</script>
