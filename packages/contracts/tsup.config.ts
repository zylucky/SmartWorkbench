import { defineConfig } from 'tsup';

/**
 * 契约包构建。
 * 同时输出 CJS（给 NestJS）与 ESM（给 Vite），并生成 .d.ts 类型声明。
 * 显式指定 outExtension，避免 "type" 字段导致的扩展名歧义。
 */
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  target: 'node22',
  outExtension({ format }) {
    return { js: format === 'esm' ? '.mjs' : '.js' };
  },
});
