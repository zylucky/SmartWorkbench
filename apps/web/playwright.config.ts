import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

/**
 * 当前目录的绝对路径。
 *
 * 用 import.meta.url 而不是 __dirname —— 本项目 package.json 声明了
 * "type": "module"，ESM 作用域里没有 __dirname，直接写会报
 * "ReferenceError: __dirname is not defined in ES module scope"。
 */
const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * 探测可用的系统浏览器。
 *
 * 为什么不直接用 Playwright 自带的 Chromium：
 * 自带版本需要单独下载（约 150MB），国内网络经常失败。
 * Windows 上 Edge / Chrome 都是预装的，直接复用能省掉这一步。
 * 优先级：显式环境变量 > Edge > Chrome > 自带 Chromium。
 */
function resolveBrowserChannel(): 'msedge' | 'chrome' | undefined {
  const explicit = process.env.E2E_BROWSER_CHANNEL;
  if (explicit) return explicit as 'msedge' | 'chrome';

  const candidates: Array<[string, string]> = [
    [
      'msedge',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
    ['msedge', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'],
    ['chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    [
      'chrome',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
  ];

  for (const [channel, exe] of candidates) {
    if (existsSync(exe)) return channel;
  }
  return undefined;
}

/**
 * Playwright 配置 —— 端到端测试 + 样式回归。
 *
 * 用途：
 * 1. **功能验证**：四个页面能打开、导航能切换、接口能调通
 * 2. **样式回归**：截图对比，防止布局错乱
 *
 * 运行：
 *   pnpm --filter @shuzi/web test:e2e          # 跑全部
 *   pnpm --filter @shuzi/web test:e2e --ui      # 交互模式
 */
export default defineConfig({
  testDir: './e2e',
  // 输出目录放在系统临时目录，避免每次运行前清空工程目录
  // （部分环境会拦截工程内的批量删除操作）
  outputDir:
    process.env.PLAYWRIGHT_OUTPUT_DIR ??
    join(tmpdir(), 'shuzi-playwright', 'output'),
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 5_000 },

  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // 不录视频：录视频需要 Playwright 自带的 ffmpeg（约 2MB），
    // 本地未必装了。样式截图已经足够定位问题。
    video: 'off',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
  },

  projects: [
    /**
     * 登录一次，把 Cookie 存成 storageState 给后续用例复用。
     * 管理端所有页面都要登录，每个用例重登会拖慢一倍以上。
     */
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        channel: resolveBrowserChannel(),
      },
    },
    {
      name: 'chromium',
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        // 优先用系统已安装的 Chrome/Edge，避免 CI 里还要下 200MB 浏览器。
        // 没装系统浏览器时回落到 Playwright 自带的 Chromium。
        channel: resolveBrowserChannel(),
        storageState: join(tmpdir(), 'shuzi-playwright', 'state.json'),
      },
    },
  ],

  /**
   * 浏览器下载可能失败（网络限制），此时跳过而不是让整条流水线挂掉。
   * 同时尝试启动前端 dev server。
   */
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: 'pnpm dev',
        url: 'http://127.0.0.1:5173',
        reuseExistingServer: true,
        timeout: 60_000,
        cwd: here,
      },
});
