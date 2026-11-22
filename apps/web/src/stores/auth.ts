import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import type { AuthUser, LoginInput, MenuNode } from '@shuzi/contracts';
import {
  changePassword as apiChangePassword,
  fetchMe,
  login as apiLogin,
  logout as apiLogout,
} from '@/api/auth';

/**
 * 登录态与权限。
 *
 * 只做三件事：
 * 1. 缓存 /auth/me 的结果（用户、权限码、菜单树）
 * 2. 提供 can() 供路由守卫与按钮显隐使用
 * 3. 登录/登出/改密后同步本地状态
 *
 * 安全边界说明：这里的权限判断只影响「看不看得到」，
 * 真正的拦截在后端守卫上；前端被改也拿不到数据。
 */
export const useAuthStore = defineStore('auth', () => {
  const user = ref<AuthUser | null>(null);
  const menus = ref<MenuNode[]>([]);
  /** 是否已经尝试过拉取当前用户（区分「未登录」与「还没查」） */
  const loaded = ref(false);
  const loading = ref(false);

  const permissions = computed(() => new Set(user.value?.permissions ?? []));
  const isLoggedIn = computed(() => Boolean(user.value));

  function can(permission?: string): boolean {
    if (!permission) return true;
    return permissions.value.has(permission);
  }

  /** 本地清理，不发请求（401 拦截器用） */
  function resetLocal(): void {
    user.value = null;
    menus.value = [];
    loaded.value = true;
  }

  async function login(input: LoginInput): Promise<AuthUser> {
    const result = await apiLogin(input);
    user.value = result.user;
    menus.value = result.menus;
    loaded.value = true;
    return result.user;
  }

  async function refresh(): Promise<void> {
    loading.value = true;
    try {
      const result = await fetchMe();
      user.value = result.user;
      menus.value = result.menus;
    } catch {
      // 未登录或会话失效 —— 守卫会依据 user 是否为空跳转
      resetLocal();
    } finally {
      loading.value = false;
      loaded.value = true;
    }
  }

  /** 守卫入口：只拉一次；force 用于改密/角色变更后刷新 */
  async function ensureLoaded(force = false): Promise<void> {
    if (loaded.value && !force) return;
    if (loading.value) {
      // 并发导航时等同一轮请求结束
      while (loading.value) {
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }
    await refresh();
  }

  async function logout(): Promise<void> {
    try {
      await apiLogout();
    } finally {
      resetLocal();
    }
  }

  async function changePassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    await apiChangePassword({ oldPassword, newPassword });
    await refresh();
  }

  /** 第一个有权限进入的页面，用于登录后跳转与首页兜底 */
  function firstAvailablePath(): string {
    const leaves: MenuNode[] = [];
    const walk = (nodes: MenuNode[]): void => {
      for (const n of nodes) {
        if (n.children?.length) walk(n.children);
        else if (n.path) leaves.push(n);
      }
    };
    walk(menus.value);
    return leaves[0]?.path ?? '/forbidden';
  }

  return {
    user,
    menus,
    loaded,
    loading,
    permissions,
    isLoggedIn,
    can,
    login,
    logout,
    refresh,
    ensureLoaded,
    changePassword,
    firstAvailablePath,
    resetLocal,
  };
});
