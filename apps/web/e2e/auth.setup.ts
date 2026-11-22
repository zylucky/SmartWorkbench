import { test as setup, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * E2E 登录前置：真实走一遍登录页，把 Cookie 落到 storageState。
 *
 * 账号来自环境变量（默认取本地开发种子账号）：
 *   E2E_USERNAME / E2E_PASSWORD
 *
 * 这样权限相关的用例也能复用同一套账号体系，而不是绕过登录。
 */
const STATE_FILE = join(tmpdir(), 'shuzi-playwright', 'state.json');

setup('登录并保存会话', async ({ page }) => {
  const username = process.env.E2E_USERNAME ?? 'admin';
  const password = process.env.E2E_PASSWORD ?? 'Shuzi@Dev2026';

  await page.goto('/login');
  await page.getByPlaceholder('请输入账号').fill(username);
  await page.getByPlaceholder('请输入密码').fill(password);

  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith('/login'), {
      timeout: 20_000,
    }),
    page.getByRole('button', { name: '登录', exact: true }).click(),
  ]);

  // 会话 Cookie 是 HttpOnly 的，storageState 会把它带上
  const cookies = await page.context().cookies();
  expect(cookies.some((c) => c.name === 'sw_session' && c.httpOnly)).toBe(true);

  mkdirSync(join(tmpdir(), 'shuzi-playwright'), { recursive: true });
  await page.context().storageState({ path: STATE_FILE });
});
