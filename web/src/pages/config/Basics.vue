<template>
  <div class="yd-page">
    <div class="yd-card" style="max-width:820px;">
      <div class="yd-card-title">基础配置</div>
      <el-tabs v-model="tab">
        <el-tab-pane label="功能开关" name="0">
          <el-form label-width="130px" style="max-width:560px;">
            <el-form-item label="自动发货">
              <el-switch v-model="basics.automatic_shipping" :active-value="1" :inactive-value="0" />
              <span class="tip">买家付款后自动发卡密/网盘并确认发货</span>
            </el-form-item>
            <el-form-item label="自动回复">
              <el-switch v-model="basics.free_reply" :active-value="1" :inactive-value="0" />
              <span class="tip">按关键词规则自动回复买家消息</span>
            </el-form-item>
            <el-form-item label="自动求花">
              <el-switch v-model="basics.seeking_flowers" :active-value="1" :inactive-value="0" />
              <span class="tip">回复后自动点「求花」表情</span>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <el-tab-pane label="发货声明" name="1">
          <el-alert type="info" :closable="false" style="margin-bottom:12px;"
            title="发货话术已按防封要求拆为两条：第一条纯感谢问候（不含链接/卡密），第二条才是资料链接。链接消息带中性包装语，避免「网盘/直发」等敏感字眼。" />
          <el-form label-width="130px">
            <el-form-item label="拆分发送">
              <el-switch v-model="split.enabled" :active-value="1" :inactive-value="0" />
              <span class="tip">开启后先发问候语再发资料（关闭则单条合并发送）</span>
            </el-form-item>
            <el-form-item label="第一条·问候语">
              <el-input v-model="split.thanks" type="textarea" :rows="2" style="max-width:560px;"
                placeholder="感谢购买《{书名}》～您的资料已经备好，这就为您安排发送😊" />
              <el-tag v-for="p in shipPlaceholders" :key="p" style="cursor:pointer;margin-right:8px;margin-top:6px;" @click="split.thanks += p">{{ p }}</el-tag>
            </el-form-item>
            <el-form-item label="链接包装语">
              <el-input v-model="split.wrap" style="max-width:560px;" placeholder="【资料已备好，请点此保存】" />
              <span class="tip">置于第二条消息首行，弱化「网盘链接」直接出现</span>
            </el-form-item>
            <el-form-item label="声明模板">
              <el-input v-model="decl.template" type="textarea" :rows="4" style="max-width:560px;"
                placeholder="亲爱的{用户名称}，您的订单{订单编号}已自动发货…" />
            </el-form-item>
            <el-form-item>
              <div>
                <div style="color:#9A9EB8;font-size:12px;margin-bottom:6px;">可用占位符（点击插入）：</div>
                <el-tag v-for="p in decl.placeholders" :key="p" style="cursor:pointer;margin-right:8px;" @click="decl.template += p">{{ p }}</el-tag>
              </div>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <el-tab-pane label="屏蔽配置" name="2">
          <el-form label-width="130px" style="max-width:560px;">
            <el-form-item label="黑名单屏蔽">
              <el-switch v-model="shield.enabled" :active-value="1" :inactive-value="0" />
              <span class="tip">黑名单买家下单时拦截</span>
            </el-form-item>
            <el-form-item label="命中自动关单">
              <el-switch v-model="shield.auto_close_order" :active-value="1" :inactive-value="0" />
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <el-tab-pane label="微信通知" name="3">
          <el-form label-width="130px" style="max-width:560px;">
            <el-form-item label="绑定状态">
              <el-tag :type="notify.binded ? 'success' : 'info'">{{ notify.binded ? `已绑定：${notify.bind_name}` : '未绑定' }}</el-tag>
            </el-form-item>
            <el-form-item v-for="(s, key) in notify.switches" :key="key" :label="s.name">
              <el-switch v-model="s.on" :active-value="1" :inactive-value="0" @change="saveNotify" />
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <el-tab-pane label="微信推送(真实)" name="4">
          <el-alert type="info" :closable="false" style="margin-bottom:12px;"
            title="三选一：Server酱（sct.ftqq.com，微信扫码取 SendKey，免费 5 条/天，无需实名）；WxPusher（wxpusher.zjiecode.com，App 扫码即得 SPT，永久免费 2000 条/天，无需注册）；PushPlus（pushplus.plus，免费 200 条/天，需实名）。推送事件：新订单 / 卡密库存预警 / 店铺离线 / 自动发货失败 / 卡单与规则滑坡告警。" />
          <el-form label-width="110px" style="max-width:560px;">
            <el-form-item label="启用推送">
              <el-switch v-model="push.enabled" :active-value="1" :inactive-value="0" />
            </el-form-item>
            <el-form-item label="渠道">
              <el-radio-group v-model="push.provider">
                <el-radio value="serverchan">Server酱</el-radio>
                <el-radio value="wxpusher">WxPusher</el-radio>
                <el-radio value="pushplus">PushPlus</el-radio>
              </el-radio-group>
            </el-form-item>
            <el-form-item label="Token/Key">
              <el-input v-model="push.token" :placeholder="push.has_token ? '已配置（输入新值覆盖）' : '粘贴 token'" show-password style="width:320px;" />
            </el-form-item>
            <el-button type="primary" :loading="pushSaving" @click="savePush">保存</el-button>
            <el-button :disabled="!push.has_token" :loading="pushTesting" style="margin-left:10px;" @click="testPush">发测试消息到微信</el-button>
          </el-form>
        </el-tab-pane>
      </el-tabs>

      <el-button type="primary" style="margin-top:6px;" @click="save">保存当前页配置</el-button>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import http from '../../api';

const tab = ref('0');
const basics = reactive({ automatic_shipping: 1, free_reply: 1, seeking_flowers: 1 });
const decl = reactive({ template: '', placeholders: ['{订单编号}', '{用户名称}', '{发货声明链接}'] });
const shipPlaceholders = ['{书名}', '{用户名称}', '{订单编号}'];
const split = reactive({ enabled: 1, thanks: '感谢购买《{书名}》～您的资料已经备好，这就为您安排发送😊', wrap: '【资料已备好，请点此保存】' });
const shield = reactive({ enabled: 0, auto_close_order: 0 });
const notify = reactive({ binded: false, bind_name: '', switches: {} });

async function load() {
  Object.assign(basics, await http.get('/home/yudian_config/edit_basics/0'));
  const t1 = await http.get('/home/yudian_config/edit_basics/1');
  Object.assign(decl, t1);
  if (t1.ship_split) Object.assign(split, t1.ship_split);
  const t2 = await http.get('/home/yudian_config/edit_basics/2');
  Object.assign(shield, t2.shield || {});
  const n = await http.get('/home/NotifyConfig/notify_list');
  Object.assign(notify, n);
}

/** 违禁词预检（警示不阻断）——命中时弹确认，用户可坚持保存 */
async function warnIfBanned(text, what) {
  if (!text || !text.trim()) return;
  try {
    const r = await http.post('/publish/check_text', { title: '', desc: text });
    if (r && r.hits && r.hits.length) {
      await ElMessageBox.confirm(
        `${what} 命中违禁词：${r.hits.join('、')}。这类词是闲鱼虚拟商品风控高危词，出现在买家消息里可能触发处罚。仍要保存吗？`,
        '发货话术违禁词警告',
        { confirmButtonText: '仍要保存', cancelButtonText: '回去改', type: 'warning' },
      );
    }
  } catch (e) {
    if (e === 'cancel' || e?.message === 'cancel') throw new Error('cancel');
    throw e;
  }
}

async function save() {
  if (tab.value === '0') {
    await http.post('/home/config/save_basics', { ...basics, type: '0' });
  } else if (tab.value === '1') {
    try {
      await warnIfBanned(split.thanks, '问候语');
      await warnIfBanned(split.wrap, '链接包装语');
      await warnIfBanned(decl.template, '声明模板');
    } catch (e) {
      if (e?.message === 'cancel' || e === 'cancel') return; // 用户选择回去改
      throw e;
    }
    await http.post('/home/config/save_basics', {
      template: decl.template, type: '1',
      ship_split: { enabled: split.enabled, thanks: split.thanks, wrap: split.wrap },
    });
  } else if (tab.value === '2') {
    await http.post('/home/shield_config', shield);
  } else if (tab.value === '3') {
    await saveNotify(); // 微信通知 Tab：与开关即时保存同一条链路，不再假成功
  } else if (tab.value === '4') {
    await savePush();
  }
  ElMessage.success('已保存');
}

async function saveNotify() {
  const switches = Object.fromEntries(Object.entries(notify.switches).map(([k, v]) => [k, v.on ? 1 : 0]));
  await http.post('/home/NotifyConfig/notify_list', { switches });
}

const push = reactive({ provider: 'pushplus', token: '', enabled: 0, has_token: false });
const pushSaving = ref(false);
const pushTesting = ref(false);
async function loadPush() { Object.assign(push, await http.get('/push/config')); }
async function savePush() {
  pushSaving.value = true;
  try { Object.assign(push, await http.post('/push/config', push)); ElMessage.success('推送配置已保存'); }
  finally { pushSaving.value = false; }
}
async function testPush() {
  pushTesting.value = true;
  try {
    const r = await http.post('/push/test');
    r.sent ? ElMessage.success('已发送，请查看微信') : ElMessage.error('发送失败：' + (r.reason || '检查 token'));
  } finally { pushTesting.value = false; }
}

onMounted(() => { load(); loadPush(); });
</script>

<style scoped>
.tip { margin-left: 10px; color: #9A9EB8; font-size: 12px; }
</style>
