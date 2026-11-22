import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

/**
 * 路由表。
 *
 * 权限控制分两层：
 * 1. meta.permission —— 页面级权限，守卫里校验
 * 2. 后端守卫 —— 真正的边界，前端被绕过也拿不到数据
 *
 * meta.public 的页面不需要登录（登录页本身）。
 */
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/login/Index.vue'),
      meta: { title: '登录', public: true },
    },
    {
      path: '/change-password',
      name: 'change-password',
      component: () => import('@/views/auth/ChangePassword.vue'),
      meta: { title: '修改密码' },
    },
    {
      path: '/forbidden',
      name: 'forbidden',
      component: () => import('@/views/auth/Forbidden.vue'),
      meta: { title: '无权访问' },
    },
    {
      path: '/',
      name: 'home',
      redirect: '/hotspot',
    },
    {
      path: '/hotspot',
      name: 'hotspot',
      component: () => import('@/views/hotspot/Index.vue'),
      meta: { title: '热点追踪', permission: 'hotspot:view' },
    },
    {
      path: '/generation',
      name: 'generation',
      component: () => import('@/views/generation/Index.vue'),
      meta: { title: '一站式生成', permission: 'generation:run' },
    },
    {
      path: '/compose',
      name: 'compose',
      component: () => import('@/views/compose/Index.vue'),
      meta: { title: '成片', permission: 'compose:view' },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('@/views/settings/Index.vue'),
      meta: { title: '服务配置', permission: 'settings:view' },
    },
    {
      path: '/system/users',
      name: 'system-users',
      component: () => import('@/views/system/Users.vue'),
      meta: { title: '账号管理', permission: 'system:user' },
    },
    {
      path: '/system/roles',
      name: 'system-roles',
      component: () => import('@/views/system/Roles.vue'),
      meta: { title: '角色权限', permission: 'system:role' },
    },
    {
      path: '/system/audit',
      name: 'system-audit',
      component: () => import('@/views/system/Audit.vue'),
      meta: { title: '操作日志', permission: 'system:audit' },
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      redirect: '/',
    },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();

  // 公开页：已登录访问登录页时送回工作台
  if (to.meta.public) {
    if (auth.isLoggedIn) return { path: auth.firstAvailablePath() };
    return true;
  }

  await auth.ensureLoaded();

  if (!auth.isLoggedIn) {
    return {
      name: 'login',
      query: to.fullPath === '/' ? {} : { redirect: to.fullPath },
    };
  }

  // 初始密码未修改：只能去改密页，避免拿着临时密码到处点
  if (auth.user?.mustChangePassword && to.name !== 'change-password') {
    return { name: 'change-password', query: { forced: '1' } };
  }

  // 首页按角色落到第一个有权限的页面
  if (to.name === 'home') {
    return { path: auth.firstAvailablePath() };
  }

  const permission = to.meta.permission as string | undefined;
  if (permission && !auth.can(permission)) {
    return { name: 'forbidden', query: { from: to.fullPath } };
  }

  return true;
});

router.afterEach((to) => {
  const title = (to.meta.title as string | undefined) ?? '';
  document.title = title ? `${title} · 智能工作台` : '智能工作台';
});
