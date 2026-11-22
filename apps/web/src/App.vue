<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

/**
 * 应用外壳：顶部导航 + 路由出口。
 * 布局还原原型的顶栏结构（logo + 四个 Tab）。
 */
const route = useRoute();

const tabs = [
  { name: 'hotspot', label: '热点追踪', icon: 'TrendCharts' },
  { name: 'generation', label: '一站式生成', icon: 'MagicStick' },
  { name: 'compose', label: '成片', icon: 'VideoCamera' },
  { name: 'settings', label: '服务配置', icon: 'Setting' },
];

const activeTab = computed(() => String(route.name ?? 'hotspot'));
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="logo">
        <svg
          class="logo-mark"
          width="28"
          height="28"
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
      </div>

      <nav class="app-nav">
        <RouterLink
          v-for="t in tabs"
          :key="t.name"
          :to="{ name: t.name }"
          class="nav-item"
          :class="{ active: activeTab === t.name }"
        >
          <el-icon><component :is="t.icon" /></el-icon>
          <span>{{ t.label }}</span>
        </RouterLink>
      </nav>

      <div class="header-right">
        <el-tag type="info" effect="plain" size="small">MVP</el-tag>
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

.app-header {
  height: 52px;
  flex: 0 0 52px;
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 0 16px;
  background: #fff;
  border-bottom: 1px solid #e5e6eb;
  z-index: 10;
}

.logo {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: default;
}

.logo-mark {
  flex: 0 0 28px;
}

.logo-text {
  line-height: 1.15;
}

.logo-cn {
  font-size: 13px;
  font-weight: 600;
  color: #1f2329;
  letter-spacing: 0.3px;
}

.logo-en {
  font-size: 9px;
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
  height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 13px;
  color: #646a73;
  text-decoration: none;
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

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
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
