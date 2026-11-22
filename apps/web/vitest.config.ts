import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';

/**
 * Vitest 配置 —— 只跑单元测试，E2E 交给 Playwright。
 *
 * 两者职责分明：
 *   vitest      → 纯函数与组件逻辑，快，不需要浏览器
 *   playwright  → 真实浏览器里的功能与样式验证
 */
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    // 排除 E2E 目录，那是 Playwright 的地盘
    include: ['src/**/*.{test,spec}.ts'],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    environment: 'node',
    reporters: 'default',
  },
});
