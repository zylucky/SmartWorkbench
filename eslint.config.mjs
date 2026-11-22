import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import vue from 'eslint-plugin-vue';
import vueTs from '@vue/eslint-config-typescript';
import prettier from 'eslint-config-prettier';

/**
 * ESLint Flat Config。
 *
 * 三条硬规范在这里落地为可执行规则：
 *
 * 1. **能力调用必须走 Registry**
 *    no-restricted-syntax 禁止业务模块直接 fetch 外部 HTTP。
 *    例外：providers/ 目录下的 Provider 实现本身就是要发请求。
 *
 * 2. **禁止 any**
 *    @typescript-eslint/no-explicit-any 设为 error，
 *    确实需要时用 unknown + Zod 收窄。
 *
 * 3. **契约单一真源**
 *    禁止在 apps/ 下重新定义接口类型字面量，
 *    类型必须从 @shuzi/contracts import。
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.git/**',
      'vendor/**',
      'prototype/**',
      'docs/**',
      'packages/contracts/src/**/*.js',
      // Playwright 产物：trace 里有第三方打包代码，不该被 lint
      '**/playwright-report/**',
      '**/test-results/**',
      '**/.screenshots/**',
    ],
  },

  // 通用 TS 规则
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // Vue
  ...vue.configs['flat/recommended'],
  ...vueTs(),

  // Prettier 兜底（放最后，关闭冲突的格式规则）
  prettier,

  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      // —— 规范 2：禁止 any ——
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
    },
  },

  /**
   * NestJS DI 依赖运行时 metadata（emitDecoratorMetadata）做类型解析。
   * 如果把注入用的类改成 `import type`，编译后 metadata 会退化成 Object，
   * Nest 运行时无法解析依赖 → 启动即报 UnknownDependenciesException。
   *
   * 所以后端注入参数涉及的类必须用值导入，此处关闭该规则。
   */
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },

  // —— 规范 1：业务模块禁止裸 fetch 外部 HTTP ——
  {
    files: ['apps/api/src/modules/**/*.ts'],
    ignores: ['apps/api/src/modules/**/providers/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.name='fetch'] > Literal[value=/^https?:/]",
          message:
            '业务模块禁止直接 fetch 外部 HTTP。请在 apps/api/src/providers/ 下新增 Provider 并通过 ProviderRegistry.invoke 调用。',
        },
      ],
    },
  },

  // —— 规范 3：apps/ 下不得重复定义接口类型 ——
  {
    files: ['apps/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "TSInterfaceDeclaration[parent.body.body.0.type='TSTypeLiteral'][parent.body.body.0.members.length > 2]",
          message:
            '接口类型必须定义在 packages/contracts 中，前后端共用同一份 schema。',
        },
      ],
    },
  },
  // 测试文件放宽
  {
    files: ['**/test/**/*.{ts,tsx}', '**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },

  // 路由页面：按目录名命名是行业惯例，豁免多词组件名规则
  {
    files: ['apps/web/src/views/**/*.vue'],
    rules: {
      'vue/multi-word-component-names': 'off',
    },
  },

  // 种子脚本与拦截器允许 console（输出给人看，不是业务日志）
  {
    files: [
      'apps/api/prisma/**/*.ts',
      'apps/api/src/common/interceptors/trace.interceptor.ts',
      // 运维脚本：输出是给终端里的人看的，不是业务日志
      'apps/api/src/scripts/**/*.ts',
      // 工程脚本：配置提示、打点输出就是要给人看的
      'scripts/**/*.mjs',
    ],
    rules: { 'no-console': 'off' },
  },

  // 脚本文件
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  /**
   * 兜底：禁止把 DI 注入 token 用 `import type` 导入。
   *
   * `no-restricted-imports` 的 `importNames` 只能限制「从某路径导入某名字」，
   * 无法区分 `import { X }` 与 `import type { X }`。
   * 所以这里用 `no-restricted-syntax` 精确匹配 type 形式的导入语句。
   */
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "ImportDeclaration[importKind='type'] > ImportSpecifier[imported.name=/^(ConfigService|ProviderRegistry|SecretStore|ProviderConfigStore|PrismaService|EventsService|OrchestratorService|HotspotService|HealthCheckService)$/]",
          message:
            '这些类是 NestJS 的 DI 注入 token，必须用值导入（import { X }）。用 import type 会让编译后的 metadata 退化成 Object，运行时无法解析依赖。',
        },
      ],
    },
  },

);
