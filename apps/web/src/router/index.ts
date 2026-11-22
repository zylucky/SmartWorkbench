import { createRouter, createWebHistory } from 'vue-router';

/**
 * 路由表。
 *
 * 四个页面对应原型的四个 Tab，全部懒加载 —— 首屏只下载热点追踪所需代码。
 */
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: '/hotspot',
    },
    {
      path: '/hotspot',
      name: 'hotspot',
      component: () => import('@/views/hotspot/Index.vue'),
      meta: { title: '热点追踪' },
    },
    {
      path: '/generation',
      name: 'generation',
      component: () => import('@/views/generation/Index.vue'),
      meta: { title: '一站式生成' },
    },
    {
      path: '/compose',
      name: 'compose',
      component: () => import('@/views/compose/Index.vue'),
      meta: { title: '成片' },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('@/views/settings/Index.vue'),
      meta: { title: '服务配置' },
    },
  ],
});

router.afterEach((to) => {
  const title = (to.meta.title as string | undefined) ?? '';
  document.title = title ? `${title} · 智能工作台` : '智能工作台';
});
