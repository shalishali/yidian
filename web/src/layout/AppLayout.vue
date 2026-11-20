<template>
  <div class="yd-main">
    <aside class="yd-sidebar">
      <div class="brand">
        <img :src="logo" alt="logo" />
        <span>易店工作台</span>
      </div>
      <el-menu class="yd-menu" :default-active="activePath" router unique-opened>
        <template v-for="m in menus" :key="m.id">
          <el-sub-menu v-if="m.children && m.children.length" :index="String(m.id)">
            <template #title>
              <el-icon><component :is="m.icon || 'Menu'" /></el-icon>
              <span>{{ m.title }}</span>
            </template>
            <el-menu-item v-for="c in m.children" :key="c.id" :index="c.path">
              <el-icon><component :is="c.icon || 'Document'" /></el-icon>
              <span>{{ c.title }}</span>
            </el-menu-item>
          </el-sub-menu>
          <el-menu-item v-else :index="m.path">
            <el-icon><component :is="m.icon || 'Menu'" /></el-icon>
            <span>{{ m.title }}</span>
          </el-menu-item>
        </template>
      </el-menu>
      <div style="padding: 14px 16px; font-size: 11px; color: #5B5F78; border-top: 1px solid rgba(255,255,255,.06);">
        易店复刻 v0.1 · 本地部署
      </div>
    </aside>

    <div class="yd-content">
      <header class="yd-topbar">
        <div class="yd-crumb">当前位置 / <b>{{ currentTitle }}</b></div>
        <div class="grow" style="flex:1"></div>
        <el-tag type="success" effect="plain" size="small">连接层：模拟模式</el-tag>
        <el-dropdown @command="onUser">
          <span style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <el-avatar :size="30" style="background:var(--yd-primary)">{{ nick[0] }}</el-avatar>
            <span>{{ nick }}</span>
            <el-icon><ArrowDown /></el-icon>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="logout">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>
      <router-view />
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../store/auth';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const logo = 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="#6C5CE7"/><path d="M30 78 L52 34 L66 60 L74 46 L92 78 Z" fill="#fff" opacity="0.92"/><circle cx="84" cy="38" r="10" fill="#FFD66B"/></svg>`);

const menus = computed(() => auth.menus || []);
const activePath = computed(() => route.meta.menuPath || route.path);

const currentTitle = computed(() => {
  const find = (list) => {
    for (const m of list || []) {
      if (m.path === activePath.value) return m.title;
      const hit = find(m.children);
      if (hit) return hit;
    }
    return null;
  };
  return find(menus.value) || '工作台';
});

const nick = computed(() => auth.userInfo?.nick || auth.userInfo?.account || '管理员');

async function onUser(cmd) {
  if (cmd === 'logout') {
    await auth.logout();
    router.push('/login');
  }
}

onMounted(() => {
  // 拉取最新菜单（后端新增页面无需重新登录）
  auth.refreshInfo().catch(() => {});
});
</script>
