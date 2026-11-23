import { defineStore } from 'pinia';
import http from '../api';

/** 修复：损坏的 localStorage 不再炸掉 store 初始化 */
function safeParse(key, dft) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? dft;
  } catch {
    return dft;
  }
}

export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: localStorage.getItem('yd_token') || '',
    menus: safeParse('yd_menus', []),
    userInfo: safeParse('yd_user', null),
  }),
  getters: {
    isLogin: (s) => !!s.token,
  },
  actions: {
    async login(payload) {
      const data = await http.post('/yudian', payload);
      this.token = data.token;
      this.menus = data.menus || [];
      this.userInfo = data.userInfo || null;
      localStorage.setItem('yd_token', this.token);
      localStorage.setItem('yd_menus', JSON.stringify(this.menus));
      localStorage.setItem('yd_user', JSON.stringify(this.userInfo));
    },
    async refreshInfo() {
      this.userInfo = await http.get('/setting/admin/yudianinfo');
      localStorage.setItem('yd_user', JSON.stringify(this.userInfo));
      // 菜单树随 info 一并返回：后端新增菜单无需重新登录
      if (this.userInfo?.menus?.length) {
        this.menus = this.userInfo.menus;
        localStorage.setItem('yd_menus', JSON.stringify(this.menus));
      }
    },
    async logout() {
      try { await http.post('/setting/admin/logout'); } catch { /* ignore */ }
      this.token = '';
      this.menus = [];
      this.userInfo = null;
      localStorage.removeItem('yd_token');
      localStorage.removeItem('yd_menus');
      localStorage.removeItem('yd_user');
    },
  },
});
