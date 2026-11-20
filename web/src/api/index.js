import axios from 'axios';
import { ElMessage } from 'element-plus';
import router from '../router';

const http = axios.create({ baseURL: '/adminapi', timeout: 30000 });

http.interceptors.request.use((cfg) => {
  const token = localStorage.getItem('yd_token');
  if (token) cfg.headers['Authori-zation'] = 'Bearer ' + token; // 原型同款鉴权头
  return cfg;
});

http.interceptors.response.use(
  (res) => {
    const body = res.data;
    if (body && typeof body === 'object' && 'status' in body) {
      if (body.status === 200) return body.data;
      if (body.status === 401) {
        // 修复：清理全部会话键，避免残留菜单/用户信息
        localStorage.removeItem('yd_token');
        localStorage.removeItem('yd_menus');
        localStorage.removeItem('yd_user');
        router.push('/login');
      }
      const msg = body.msg || '请求失败';
      ElMessage.error(String(msg));
      return Promise.reject(new Error(String(msg)));
    }
    return body;
  },
  (err) => {
    const msg = err?.response?.data?.msg || err.message || '网络错误';
    ElMessage.error(msg);
    return Promise.reject(err);
  },
);

export default http;
