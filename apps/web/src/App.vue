<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { MenuNode } from '@shuzi/contracts';
import { useAuthStore } from '@/stores/auth';

/**
 * 应用外壳。
 *
 * 导航不再是写死的四个 Tab，而是由 /auth/me 返回的菜单树渲染 ——
 * 角色被收回权限后，入口立即消失（真正的拦截在后端）。
 * 登录页与强制改密页不显示外壳。
 */
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const bare = computed(
  () =>
    // matched 为空 = 首次路由还没解析完：此时不要渲染外壳，
    // 否则刷新登录页会先闪出顶栏 logo 与导航（见 main.ts 的 isReady）
    route.matched.length === 0 ||
    route.meta.public === true ||
    route.name === 'change-password',
);

const visibleMenus = computed<MenuNode[]>(() => auth.menus);

function isActive(menu: MenuNode): boolean {
  if (menu.children?.length) {
    return menu.children.some((c) => isActive(c));
  }
  if (!menu.path) return false;
  return route.path === menu.path || route.path.startsWith(`${menu.path}/`);
}

function go(path?: string): void {
  if (path) void router.push(path);
}

async function onLogout(): Promise<void> {
  await auth.logout();
  await router.replace({ name: 'login' });
}

async function onChangePassword(): Promise<void> {
  await router.push({ name: 'change-password' });
}

const roleNames = computed(() => {
  const names = auth.user?.roles.map((r) => r.name).join(' / ') ?? '';
  // 超管的角色名与姓名往往一样，重复显示没必要
  return names === auth.user?.displayName ? '' : names;
});
</script>

<template>
  <div v-if="bare" class="app-shell bare">
    <RouterView />
  </div>

  <div v-else class="app-shell">
    <header class="app-header">
      <RouterLink class="logo" to="/">
        <svg
          class="logo-mark"
          width="36"
          height="36"
          viewBox="0 0 28 28"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect x="1.5" y="1.5" width="25" height="25" rx="7" fill="#2B5AED" />
          <rect x="5.5" y="5.5" width="4" height="17" rx="1.5" fill="white" />
          <rect
            x="12"
            y="5.5"
            width="10.5"
            height="7"
            rx="1.5"
            fill="white"
            fill-opacity="0.92"
          />
          <rect
            x="12"
            y="15.5"
            width="10.5"
            height="7"
            rx="1.5"
            fill="white"
            fill-opacity="0.65"
          />
        </svg>
        <div class="logo-text">
          <div class="logo-cn">智能工作台</div>
          <div class="logo-en">SMART WORKBENCH</div>
        </div>
      </RouterLink>

      <nav class="app-nav">
        <template v-for="m in visibleMenus" :key="m.code">
          <el-dropdown
            v-if="m.children?.length"
            trigger="hover"
            popper-class="nav-dropdown"
          >
            <span class="nav-item" :class="{ active: isActive(m) }">
              <el-icon><component :is="m.icon || 'Menu'" /></el-icon>
              <span>{{ m.name }}</span>
              <el-icon class="nav-caret"><ArrowDown /></el-icon>
            </span>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item
                  v-for="child in m.children"
                  :key="child.code"
                  :class="{ 'is-active': isActive(child) }"
                  @click="go(child.path)"
                >
                  {{ child.name }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>

          <RouterLink
            v-else
            :to="m.path || '/'"
            class="nav-item"
            :class="{ active: isActive(m) }"
          >
            <el-icon><component :is="m.icon || 'Menu'" /></el-icon>
            <span>{{ m.name }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="header-right">
        <el-tag type="info" effect="plain" size="small">MVP</el-tag>

        <el-dropdown trigger="click">
          <span class="user-chip">
            <span class="avatar">{{
              (auth.user?.displayName || '?').slice(0, 1)
            }}</span>
            <span class="user-meta">
              <span class="user-name">{{ auth.user?.displayName }}</span>
              <span v-if="roleNames" class="user-role">{{ roleNames }}</span>
            </span>
            <el-icon class="nav-caret"><ArrowDown /></el-icon>
          </span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="onChangePassword"
                >修改密码</el-dropdown-item
              >
              <el-dropdown-item divided @click="onLogout"
                >退出登录</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <main class="app-main">
      <RouterView v-slot="{ Component }">
        <Suspense>
          <component :is="Component" />
          <template #fallback>
            <div class="page-loading">
              <el-skeleton :rows="6" animated />
            </div>
          </template>
        </Suspense>
      </RouterView>
    </main>
  </div>
</template>

<style scoped>
.app-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.app-shell.bare {
  overflow: auto;
}

.app-header {
  /* 顶栏随 logo 一起放大，避免图标贴边 */
  height: 60px;
  flex: 0 0 60px;
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 0 20px;
  background: #fff;
  border-bottom: 1px solid #e5e6eb;
  z-index: 10;
}

.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  text-decoration: none;
  border-radius: 8px;
  transition: opacity 0.15s;
}

.logo:hover {
  opacity: 0.82;
}

.logo-mark {
  flex: 0 0 36px;
}

.logo-text {
  line-height: 1.15;
}

.logo-cn {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
  letter-spacing: 0.3px;
}

.logo-en {
  font-size: 10px;
  color: #8f959e;
  letter-spacing: 1.2px;
}

.app-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
}

.nav-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  padding: 0 14px;
  border-radius: 8px;
  font-size: 15px;
  color: #646a73;
  text-decoration: none;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s;
}

.nav-item:hover {
  background: #f2f3f5;
  color: #1f2329;
}

.nav-item.active {
  background: #eaf0ff;
  color: #2b5aed;
  font-weight: 500;
}

.nav-caret {
  font-size: 14px;
  color: #8f959e;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.user-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 10px;
  border-radius: 8px;
  cursor: pointer;
  outline: none;
}

.user-chip:hover {
  background: #f2f3f5;
}

.avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #eaf0ff;
  color: #2b5aed;
  font-size: 14px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.user-meta {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.user-name {
  font-size: 14px;
  color: #1f2329;
}

.user-role {
  font-size: 12px;
  color: #8f959e;
}

.app-main {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.page-loading {
  padding: 24px;
}
</style>

<style>
/* 下拉菜单里高亮当前所在分组 */
.nav-dropdown .el-dropdown-menu__item.is-active {
  color: #2b5aed;
  background: #eaf0ff;
}
</style>
