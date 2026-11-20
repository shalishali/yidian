<template>
  <div class="yd-login-bg">
    <div class="yd-login-card">
      <div class="yd-login-logo">
        <img :src="logo" alt="logo" />
        <div>
          <div class="t1">易店工作台</div>
        </div>
      </div>
      <div class="yd-login-sub">闲鱼自动发货 · 多店铺管理 · 卡卷秒发</div>

      <el-form :model="form" @keyup.enter="submit">
        <!-- 登录方式：账号密码可用；短信/闲鱼直登为预留位（开发包要求只留字段不实现） -->
        <el-form-item>
          <el-radio-group v-model="mode" style="width:100%;" size="default">
            <el-radio-button value="pwd" style="flex:1;">账号密码</el-radio-button>
            <el-radio-button value="sms" style="flex:1;" disabled>短信登录</el-radio-button>
            <el-radio-button value="xy" style="flex:1;" disabled>闲鱼直登</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <template v-if="mode === 'pwd'">
          <el-form-item>
            <el-input v-model="form.account" placeholder="账号" size="large" :prefix-icon="User" />
          </el-form-item>
          <el-form-item>
            <el-input v-model="form.pwd" type="password" placeholder="密码" size="large" :prefix-icon="Lock" show-password />
          </el-form-item>
        </template>

        <template v-else-if="mode === 'sms'">
          <el-form-item>
            <el-input v-model="form.xyphone" placeholder="手机号" size="large" :prefix-icon="Iphone" disabled />
          </el-form-item>
          <el-form-item>
            <div style="display:flex; gap:10px; width:100%;">
              <el-input v-model="form.smscode" placeholder="短信验证码" size="large" :prefix-icon="ChatDotSquare" style="flex:1" disabled />
              <el-button size="large" disabled>获取验证码</el-button>
            </div>
          </el-form-item>
          <el-alert type="info" :closable="false" title="短信登录为预留功能，当前版本请使用账号密码登录" style="margin-bottom:12px;" />
        </template>

        <template v-else>
          <el-form-item>
            <el-input v-model="form.xyphone" placeholder="闲鱼绑定手机号" size="large" :prefix-icon="Iphone" disabled />
          </el-form-item>
          <el-form-item>
            <el-input v-model="form.xypwd" type="password" placeholder="闲鱼密码" size="large" :prefix-icon="Lock" disabled show-password />
          </el-form-item>
          <el-alert type="info" :closable="false" title="闲鱼账号直登为预留功能，当前版本请使用账号密码登录" style="margin-bottom:12px;" />
        </template>

        <el-button type="primary" size="large" style="width:100%; margin-top:4px;" :loading="loading" :disabled="mode !== 'pwd'" @click="submit">
          登 录
        </el-button>
      </el-form>
      <div style="margin-top:18px;color:#9A9EB8;font-size:12px;text-align:center;">
        默认账号 admin / 123456
      </div>
    </div>
  </div>
</template>

<script setup>
import { reactive, ref, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { User, Lock, Iphone, ChatDotSquare } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import http from '../api';
import { useAuthStore } from '../store/auth';

const router = useRouter();
const auth = useAuthStore();
const mode = ref('pwd');
const form = reactive({
  account: '', pwd: '',
  smscode: '', xyphone: '', xypwd: '',   // 短信/闲鱼直登预留字段
});
const loading = ref(false);

const logo = 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="#6C5CE7"/><path d="M30 78 L52 34 L66 60 L74 46 L92 78 Z" fill="#fff" opacity="0.92"/><circle cx="84" cy="38" r="10" fill="#FFD66B"/></svg>`);

async function submit() {
  if (!form.account || !form.pwd) return ElMessage.warning('请输入账号和密码');
  loading.value = true;
  try {
    await auth.login({
      account: form.account,
      pwd: form.pwd,
      smscode: form.smscode, smstoken: '',   // 短信登录预留
      xyphone: form.xyphone, xypwd: form.xypwd, // 闲鱼直登预留
      status: 0, pcstatus: 0,
    });
    ElMessage.success('登录成功');
    router.push('/dashboard');
  } finally {
    loading.value = false;
  }
}


</script>
