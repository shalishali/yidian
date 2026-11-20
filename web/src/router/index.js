import { createRouter, createWebHistory } from 'vue-router';

/* 页面组件注册表：菜单 path → 组件（登录接口下发的菜单树驱动侧栏） */
const pages = {
  '/dashboard': () => import('../pages/Dashboard.vue'),
  '/statistic/product': () => import('../pages/statistic/Product.vue'),
  '/product/list': () => import('../pages/product/List.vue'),
  '/product/edit': () => import('../pages/product/Edit.vue'),
  '/product/groupon': () => import('../pages/product/Groupon.vue'),
  '/pan': () => import('../pages/pan/Index.vue'),
  '/collect': () => import('../pages/collect/Index.vue'),
  '/order/list': () => import('../pages/order/List.vue'),
  '/cdk/types': () => import('../pages/cdk/Types.vue'),
  '/cdk/cards': () => import('../pages/cdk/Cards.vue'),
  '/message/templates': () => import('../pages/message/Templates.vue'),
  '/message/replies': () => import('../pages/message/Replies.vue'),
  '/message/ai': () => import('../pages/message/AiReply.vue'),
  '/rate/config': () => import('../pages/rate/Config.vue'),
  '/rate/list': () => import('../pages/rate/List.vue'),
  '/rate/gifts': () => import('../pages/rate/Gifts.vue'),
  '/shop/list': () => import('../pages/shop/List.vue'),
  '/files': () => import('../pages/Files.vue'),
  '/config/basics': () => import('../pages/config/Basics.vue'),
  '/config/blacklist': () => import('../pages/config/Blacklist.vue'),
  '/config/logs': () => import('../pages/config/Logs.vue'),
  '/config/devtools': () => import('../pages/config/Devtools.vue'),
};

/* 页面标题（旧账补齐：切页即更新浏览器标签页标题） */
const titles = {
  '/dashboard': '数据看板',
  '/statistic/product': '商品统计',
  '/product/list': '商品列表',
  '/product/edit': '发布商品',
  '/product/groupon': '免拼单',
  '/pan': '网盘管理',
  '/collect': '上架中心',
  '/order/list': '订单管理',
  '/cdk/types': '卡卷类型',
  '/cdk/cards': '卡密仓库',
  '/message/templates': '消息模板',
  '/message/replies': '自动回复',
  '/message/ai': 'AI 智能回复',
  '/rate/config': '自动评价',
  '/rate/list': '评价记录',
  '/rate/gifts': '送礼记录',
  '/shop/list': '店铺管理',
  '/files': '素材库',
  '/config/basics': '基础配置',
  '/config/blacklist': '黑名单',
  '/config/logs': '操作日志',
  '/config/devtools': '模拟测试',
};

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('../pages/Login.vue'), meta: { title: '登录' } },
    {
      path: '/',
      component: () => import('../layout/AppLayout.vue'),
      redirect: '/dashboard',
      children: Object.entries(pages).map(([path, component]) => ({
        path: path.slice(1),
        component,
        meta: { menuPath: path, title: titles[path] },
      })),
    },
    { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
  ],
});

router.beforeEach((to) => {
  const token = localStorage.getItem('yd_token');
  if (to.path !== '/login' && !token) return '/login';
  if (to.path === '/login' && token) return '/dashboard';
  document.title = (to.meta.title ? to.meta.title + ' · ' : '') + '易店工作台';
  return true;
});

export default router;
