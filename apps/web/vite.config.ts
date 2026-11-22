import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

/**
 * Vite 配置。
 *
 * 关键点：
 * 1. @ 别名指向 src，避免深层相对路径
 * 2. 代理 /api 到后端，前端代码里一律用相对路径 /api/v1/xxx
 *    → 这样开发与生产行为一致，不需要环境变量切换 baseURL
 * 3. manualChunks 把依赖体积拆开，避免首屏加载过大
 */
export default defineConfig({
  plugins: [vue()],

  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },

  server: {
    port: 5173,
    strictPort: true,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        // SSE 需要关闭缓冲
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            if (
              proxyRes.headers['content-type']?.includes('text/event-stream')
            ) {
              proxyRes.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },

  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          // 把体积大的依赖拆开，避免首屏加载过大
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('element-plus') || id.includes('@element-plus')) {
            return 'element';
          }
          if (id.includes('echarts') || id.includes('zrender')) return 'charts';
          if (
            id.includes('/vue/') ||
            id.includes('vue-router') ||
            id.includes('pinia') ||
            id.includes('@vue/')
          ) {
            return 'vue';
          }
          return undefined;
        },
      },
    },
  },
});
