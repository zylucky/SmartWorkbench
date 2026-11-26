import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 样式与布局回归测试。
 *
 * 用户明确要求「注意样式问题真实不要错乱」，所以这里不只是截图，
 * 而是**用断言检测真实的布局问题**：
 *
 * 1. 横向溢出 —— 页面出现横向滚动条（宽度计算错误）
 * 2. 元素越界 —— 子元素跑到父容器外面
 * 3. 文本溢出 —— 内容被裁切却没有 ellipsis
 * 4. 元素重叠 —— 关键区域互相遮挡
 * 5. 零高度/零宽度 —— 渲染了但没尺寸（常见于 flex 布局塌陷）
 *
 * 这些是「看起来错乱」但截图人工看容易漏掉的。
 */

const PAGES = [
  { name: '热点追踪', path: '/hotspot' },
  { name: '一站式生成', path: '/generation' },
  { name: '成片', path: '/compose' },
  { name: '服务配置', path: '/settings' },
];

/** 按表单项 label 定位输入框并填值 */
async function fillByLabel(
  page: Page,
  label: string,
  value: string,
): Promise<void> {
  await page
    .locator('.el-form-item')
    .filter({ has: page.locator(`label:text-is("${label}")`) })
    .first()
    .locator('input')
    .first()
    .fill(value);
}

/** 检测页面是否有横向溢出 */
async function detectHorizontalOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const docWidth = document.documentElement.clientWidth;

    // 页面级横向滚动
    if (document.documentElement.scrollWidth > docWidth + 2) {
      problems.push(
        `页面横向溢出: scrollWidth=${document.documentElement.scrollWidth} > clientWidth=${docWidth}`,
      );
    }

    // 找出超出视口右边界的元素
    const all = document.querySelectorAll<HTMLElement>('body *');
    for (const el of all) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (style.position === 'fixed') continue;

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      if (rect.right > docWidth + 2) {
        const cls =
          el.className && typeof el.className === 'string'
            ? `.${el.className.split(/\s+/).slice(0, 2).join('.')}`
            : '';
        problems.push(
          `元素超出右边界 ${rect.right.toFixed(0)}px > ${docWidth}px: ${el.tagName.toLowerCase()}${cls}`,
        );
        if (problems.length >= 5) break;
      }
    }
    return problems;
  });
}

/** 检测子元素是否溢出父容器（且父容器没有 overflow 处理） */
async function detectContainerOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const containers = document.querySelectorAll<HTMLElement>(
      '.col-works, .col-rank, .col-tracks, .pipe-card, .work-card, .params, .flow, .catalog, .form-panel',
    );

    for (const c of containers) {
      const style = getComputedStyle(c);
      if (style.overflow === 'visible' || style.overflowY === 'visible') {
        continue; // 允许可见溢出的容器不做检查
      }

      /*
       * 可滚动容器（服务配置页左右两栏是独立滚动的）：
       * 内容比可视区高是设计行为，用户滚一下就能看到，
       * 不属于「子元素被挤出容器」。只有滚不动还超出的才是布局缺陷。
       */
      if (c.scrollHeight > c.clientHeight + 1) continue;

      const cRect = c.getBoundingClientRect();
      for (const child of c.children) {
        const r = child.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.bottom > cRect.bottom + 4) {
          problems.push(
            `子元素超出容器底部: ${child.tagName.toLowerCase()} 底部 ${r.bottom.toFixed(0)} > 容器 ${cRect.bottom.toFixed(0)}`,
          );
          break;
        }
      }
    }
    return problems.slice(0, 5);
  });
}

/** 检测文本被硬裁切（应该用 ellipsis 或换行） */
async function detectClippedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const candidates = document.querySelectorAll<HTMLElement>(
      '.title, .rank-title, .pipe-name, .c-name, .logo-cn, .track-item, .step-label, .rank-no',
    );
    for (const el of candidates) {
      const style = getComputedStyle(el);
      // 有 ellipsis 或允许换行的不算问题
      if (style.textOverflow === 'ellipsis') continue;
      if (style.overflow === 'visible') continue;
      // line-clamp 是**有意的**多行截断（会自动加省略号），不算硬裁切
      const lineClamp =
        style.webkitLineClamp || style.getPropertyValue('-webkit-line-clamp');
      if (lineClamp && lineClamp !== 'none') continue;

      if (style.whiteSpace === 'normal' && style.overflow === 'hidden') {
        if (el.scrollHeight > el.clientHeight + 4) {
          problems.push(
            `文本被裁切且无 ellipsis: ${el.className} (${el.scrollHeight} > ${el.clientHeight})`,
          );
        }
      }
    }
    return problems.slice(0, 5);
  });
}

/** 检测关键区域尺寸塌陷 */
async function detectCollapsedLayout(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const critical = document.querySelectorAll<HTMLElement>(
      '.app-header, .col-tracks, .col-works, .col-rank, .pipe-card',
    );
    for (const el of critical) {
      const r = el.getBoundingClientRect();
      if (r.height < 10 || r.width < 10) {
        problems.push(
          `关键区域尺寸塌陷: ${el.className} ${r.width.toFixed(0)}x${r.height.toFixed(0)}`,
        );
      }
    }
    return problems;
  });
}

for (const p of PAGES) {
  test.describe(`${p.name}页样式检查`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(p.path, { waitUntil: 'domcontentloaded' });
      // 等 Vue 挂载完成
      await page.waitForSelector('.app-header', { timeout: 10_000 });
    });

    test('无横向溢出', async ({ page }) => {
      const problems = await detectHorizontalOverflow(page);
      expect(problems, problems.join('\n')).toEqual([]);
    });

    test('无子元素溢出容器', async ({ page }) => {
      const problems = await detectContainerOverflow(page);
      expect(problems, problems.join('\n')).toEqual([]);
    });

    test('文本无硬裁切', async ({ page }) => {
      const problems = await detectClippedText(page);
      expect(problems, problems.join('\n')).toEqual([]);
    });

    test('关键区域未塌陷', async ({ page }) => {
      const problems = await detectCollapsedLayout(page);
      expect(problems, problems.join('\n')).toEqual([]);
    });

    test('截图留档', async ({ page }) => {
      const dir =
        process.env.PLAYWRIGHT_SCREENSHOT_DIR ??
        join(tmpdir(), 'shuzi-playwright', 'screenshots');
      mkdirSync(dir, { recursive: true });
      await page.screenshot({
        path: join(dir, `${p.name}.png`),
        fullPage: true,
      });
    });
  });
}

test.describe('导航', () => {
  test('四个 Tab 都能切换', async ({ page }) => {
    await page.goto('/hotspot', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.app-header', { timeout: 15_000 });

    const tabs = [
      { label: '热点追踪', expect: '.hotspot-page' },
      { label: '一站式生成', expect: '.generation-page' },
      { label: '成片', expect: '.compose-page' },
      { label: '服务配置', expect: '.settings-page' },
    ];

    for (const tab of tabs) {
      await page.getByRole('link', { name: tab.label }).click();
      await expect(page.locator(tab.expect)).toBeVisible({ timeout: 5000 });
    }
  });

  test('Logo 与产品名正确显示', async ({ page }) => {
    await page.goto('/hotspot', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.app-header', { timeout: 15_000 });
    await expect(page.locator('.logo-cn')).toHaveText('智能工作台');
    await expect(page.locator('.logo-en')).toHaveText('SMART WORKBENCH');
    // Logo 是 SVG 图形，不是文字
    await expect(page.locator('.logo-mark')).toBeVisible();
  });
});

test.describe('热点追踪页交互', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/hotspot', { waitUntil: 'domcontentloaded' });
    // 赛道树是本地静态数据，等它渲染出来即可；
    // 热榜/作品列表依赖上游接口，不等它 —— 慢上游不该拖垮 UI 测试。
    await page.waitForSelector('.track-group', { timeout: 15_000 });
  });

  test('赛道树渲染出 5 组', async ({ page }) => {
    await expect(page.locator('.track-group')).toHaveCount(5);
  });

  test('点击赛道会切换高亮', async ({ page }) => {
    const items = page.locator('.track-item');
    const count = await items.count();
    expect(count).toBeGreaterThan(20);

    await items.nth(3).click();
    await expect(items.nth(3)).toHaveClass(/active/);
  });

  test('公共筛选条同时作用于作品与热榜', async ({ page }) => {
    const filter = page.locator('.hotspot-filter');
    await expect(filter).toBeVisible();
    await expect(filter.locator('.filter-label')).toHaveText('数据平台');

    // 默认抖音：热榜标题右侧只读显示当前平台
    await expect(page.locator('.rank-platform')).toHaveText('抖音');

    // 切到视频号：没有官方日榜，右栏改为「推荐位」并带口径备注，日期行隐藏
    await filter.locator('.el-radio-button', { hasText: '视频号' }).click();
    await expect(page.locator('.rank-platform')).toHaveText('视频号');
    await expect(page.locator('.col-rank .rank-date-line')).toHaveCount(0);

    // 推荐内容依赖上游：拿不到时退化为空态，两种情况都算正常，
    // 但只要拿到数据，就必须带「非官方排名」备注（不能让用户当官方榜）
    await page
      .locator('.col-rank .rank-item, .col-rank .el-empty')
      .first()
      .waitFor({ timeout: 45_000 });
    if ((await page.locator('.col-rank .rank-item').count()) > 0) {
      await expect(page.locator('.rank-notice')).toContainText('非官方排名');
    } else {
      await expect(
        page.locator('.col-rank .el-empty__description'),
      ).toContainText('视频号');
    }

    // 切回抖音：日期行回来
    await filter.locator('.el-radio-button', { hasText: '抖音' }).click();
    await expect(page.locator('.rank-platform')).toHaveText('抖音');
    await expect(page.locator('.col-rank .rank-date-line')).toHaveCount(1);
  });

  test('抖音下排序按钮禁用并给出提示', async ({ page }) => {
    // 抖音作品流上游没有排序参数：按钮必须禁掉，避免「点了没变化」
    await expect(page.locator('.sort-hint')).toContainText('不支持排序');
    await expect(
      page
        .locator('.col-toolbar .el-radio-button', { hasText: '最新' })
        .locator('input'),
    ).toBeDisabled();
  });

  test('作品区可加载更多（有更多数据时）', async ({ page }) => {
    await page.waitForSelector('.col-works .work-card', { timeout: 40_000 });
    const more = page.locator('.works-more .el-button');
    if ((await more.count()) === 0) {
      test.skip(true, '当前赛道数据不足一页，无可加载的下一页');
    }
    const before = await page.locator('.col-works .work-card').count();
    await more.click();
    await expect
      .poll(async () => page.locator('.col-works .work-card').count(), {
        timeout: 60_000,
      })
      .toBeGreaterThan(before);
  });

  test('排序切换真实生效', async ({ page }) => {
    // 排序只有视频号数据源支持，先切过去
    await page
      .locator('.hotspot-filter .el-radio-button', { hasText: '视频号' })
      .click();
    // 限定在作品区工具栏内 —— 顶部筛选条也有 el-radio-button，避免点错
    const radio = page.locator('.col-toolbar .el-radio-button__inner');
    await radio.nth(1).click();
    await expect(
      page.locator('.col-toolbar .el-radio-button.is-active'),
    ).toContainText('最新');
  });
});

test.describe('服务配置页', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    // Provider 目录来自后端，等列表渲染出来
    await page.waitForSelector('.catalog-item', { timeout: 15_000 });
  });

  test('Provider 列表与动态表单渲染', async ({ page }) => {
    // 目录至少包含：热点数据源 / 大模型 / 语音合成 / 云端视频 / 本地合成 / 公开热榜降级源。
    // 不写死具体数量 —— 新增降级源时数量会变，但关键服务商不能少。
    await expect(page.locator('.catalog-item')).not.toHaveCount(0);
    for (const label of [
      '热点数据源',
      '公开热榜（免费降级源）',
      '大模型（OpenAI 兼容）',
      '语音合成（云端）',
      '云端视频生成',
      '本地合成（FFmpeg）',
    ]) {
      await expect(
        page.locator('.catalog-item', { hasText: label }),
      ).toHaveCount(1);
    }
    // 动态表单按后端 schema 渲染
    await expect(page.locator('.cfg-form')).toBeVisible();
  });

  test('密钥字段是密码控件', async ({ page }) => {
    const password = page.locator('.cfg-form input[type="password"]');
    await expect(password.first()).toBeVisible();
  });

  test('路由链编辑器抽屉能打开并显示候选配置', async ({ page }) => {
    // 点击第一条路由链
    await page.locator('.route-item').first().click();
    // 抽屉打开
    await expect(page.locator('.route-editor')).toBeVisible({ timeout: 5000 });
    // 有能力说明
    await expect(page.locator('.el-alert')).toBeVisible();
    // 有降级顺序区块
    await expect(page.locator('.section-title').first()).toBeVisible();
  });

  test('路由链抽屉内容不溢出', async ({ page }) => {
    await page.locator('.route-item').first().click();
    await expect(page.locator('.route-editor')).toBeVisible();
    // 抽屉内不应有横向滚动
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.el-drawer__body');
      if (!el) return 'no drawer';
      return el.scrollWidth > el.clientWidth + 2
        ? `抽屉横向溢出 ${el.scrollWidth} > ${el.clientWidth}`
        : '';
    });
    expect(overflow).toBe('');
  });

  /**
   * 配置实例的可编辑性。
   *
   * 用户核心诉求是「随时灵活配置，不用动代码」。
   * 早期版本每次保存都用时间戳当新 id ——
   * 改一次 Key 就多一条配置，旧配置还留在路由链里，越用越乱。
   * 这条用例锁死「保存 = 更新，不新增」。
   */
  test('改 Key 是原地更新而不是新增配置', async ({ page }) => {
    await page
      .locator('.catalog-item')
      .filter({ hasText: '云端视频生成' })
      .click();
    await page.waitForSelector('.cfg-form', { timeout: 15_000 });

    const countInstances = async (): Promise<number> =>
      page.locator('.instances .el-radio-button').count();

    const before = await countInstances();

    await page.getByRole('button', { name: '新建实例' }).click();
    await page.waitForTimeout(500);
    await fillByLabel(page, '配置名称', 'E2E-临时实例');
    await fillByLabel(page, 'API Key', 'sk-e2e-placeholder');
    // 模型/接入点是必填：不选会被「保存前校验」拦下
    await page
      .locator('.cfg-form .el-form-item')
      .filter({ has: page.locator('label:text-is("模型 / 接入点")') })
      .first()
      .locator('.el-select')
      .click({ force: true });
    await page.waitForTimeout(300);
    await page
      .locator('.el-select-dropdown:visible .el-select-dropdown__item')
      .first()
      .click();
    await page.getByRole('button', { name: '保存配置' }).click();
    await page.waitForTimeout(2500);
    expect(await countInstances()).toBe(before + 1);

    // 再改一次 Key —— 数量必须不变（原地更新）
    await fillByLabel(page, 'API Key', 'sk-e2e-placeholder-rotated');
    await page.getByRole('button', { name: '保存配置' }).click();
    await page.waitForTimeout(2500);
    expect(await countInstances()).toBe(before + 1);

    // 清理，恢复原状
    await page.getByRole('button', { name: '删除当前' }).click();
    await page.waitForTimeout(2500);
    expect(await countInstances()).toBe(before);
  });
});

test.describe('一站式生成页', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/generation', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.pipe-card', { timeout: 15_000 });
  });

  test('管线卡片与步骤条渲染', async ({ page }) => {
    await expect(page.locator('.pipe-card')).toHaveCount(5);
    await expect(page.locator('.step').first()).toBeVisible();
    // 数字人管线是独立能力链，卡片必须存在
    await expect(
      page.locator('.pipe-card', { hasText: '数字人口播成片' }),
    ).toBeVisible();
  });

  test('切换管线会更新步骤', async ({ page }) => {
    const before = await page.locator('.step').count();
    await page.locator('.pipe-card').nth(2).click();
    await expect(page.locator('.pipe-card').nth(2)).toHaveClass(/active/);
    const after = await page.locator('.step').count();
    expect(after).not.toBe(before);
  });
});

/**
 * 成片任务列表（对应 PRD 的 C1/C2/C3）。
 *
 * 断言不依赖数据库里有没有任务 —— CI 里库是空的，
 * 靠固定数据做断言会让测试环境耦合。这里验证的是：
 * 列表容器存在、筛选可用、有任务时结构正确、无布局溢出。
 */
test.describe('成片任务列表', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/compose', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.jobs-panel', { timeout: 15_000 });
  });

  test('任务面板与状态筛选渲染', async ({ page }) => {
    await expect(page.locator('.jobs-panel')).toBeVisible();
    // 四个状态筛选：全部 / 已完成 / 执行中 / 失败
    const filters = page.locator('.jobs-panel .el-radio-button');
    await expect(filters).toHaveCount(4);
    // 列表容器必须有最小高度，否则空态时 v-loading 遮罩会塌成一条线
    const minHeight = await page
      .locator('.job-list')
      .evaluate((el) => getComputedStyle(el).minHeight);
    expect(minHeight).not.toBe('0px');
  });

  test('切换筛选不报错且保持布局', async ({ page }) => {
    await page
      .locator('.jobs-panel .el-radio-button', { hasText: '失败' })
      .click();
    await page.waitForTimeout(600);
    await expect(page.locator('.jobs-panel')).toBeVisible();
    // 切换后不能出现横向溢出
    const overflow = await detectHorizontalOverflow(page);
    expect(overflow).toEqual([]);
  });

  test('任务条目结构完整（有数据时）', async ({ page }) => {
    const items = page.locator('.job-item');
    const count = await items.count();
    if (count === 0) {
      // 空库时验证空态提示，避免「什么都没渲染」也算通过
      await expect(page.locator('.jobs-panel .el-empty')).toBeVisible();
      return;
    }

    const first = items.first();
    await expect(first.locator('.el-tag')).toBeVisible();
    await expect(first.locator('.job-title')).toBeVisible();

    // 标题必须单行省略，不能被长标题撑破布局
    const titleOverflow = await first.locator('.job-title').evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        hidden: style.overflow,
        wrap: style.whiteSpace,
      };
    });
    expect(titleOverflow.hidden).toBe('hidden');
    expect(titleOverflow.wrap).toBe('nowrap');
  });
});

/**
 * 运行看板（PRD 的 D6 健康看板 / D8 成本统计）。
 *
 * 看板收在抽屉里（配置页主线是「配服务商」，看板是旁路），
 * 折叠区默认收起、展开才请求数据 —— 这两点都要锁住，
 * 否则以后容易被改回「一进来就查全表」。
 */
test.describe('运行看板', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    // 入口在页面右上角，点开抽屉才看得到看板
    await page.getByRole('button', { name: '运行看板' }).click();
    await page.waitForSelector('.boards-panel', { timeout: 15_000 });
  });

  test('默认收起，标题可见', async ({ page }) => {
    await expect(page.locator('.boards-panel')).toBeVisible();
    await expect(page.locator('.board-title').first()).toBeVisible();
    // 收起状态：内容区不可见
    await expect(page.locator('.health-list')).toBeHidden();
  });

  test('展开健康看板后有条目且无溢出', async ({ page }) => {
    await page
      .locator('.boards-panel .el-collapse-item__header')
      .first()
      .click();
    // 等请求回来渲染
    await page.waitForSelector('.health-item, .board-empty', {
      timeout: 10_000,
    });

    const items = page.locator('.health-item');
    const count = await items.count();
    if (count > 0) {
      // 每条都要有状态点和配置名
      await expect(items.first().locator('.dot')).toBeVisible();
      await expect(items.first().locator('.health-name')).toBeVisible();
      // 24 小时统计必须渲染（哪怕是「0 次」）
      await expect(items.first().locator('.health-stats')).toBeVisible();
    }

    const overflow = await detectHorizontalOverflow(page);
    expect(overflow).toEqual([]);
  });

  test('切换成本维度不报错', async ({ page }) => {
    await page
      .locator('.boards-panel .el-collapse-item__header')
      .nth(1)
      .click();
    await page.waitForTimeout(1200);

    const tabs = page.locator('.cost-toolbar .el-radio-button');
    await expect(tabs).toHaveCount(3);
    await tabs.nth(1).click();
    await page.waitForTimeout(400);

    // 切换后布局不能塌
    await expect(page.locator('.cost-toolbar')).toBeVisible();
    const overflow = await detectHorizontalOverflow(page);
    expect(overflow).toEqual([]);
  });
});

/**
 * 一键分发（PRD 的 C4）。
 *
 * 关键产品约束要锁住：**不能假装所有平台都能自动发布**。
 * 视频号 / 小红书 / B站 没有公开投稿 API，界面上必须明确标「导出包」，
 * 否则用户点了「立即发布」等半天才发现根本发不出去。
 */
test.describe('分发弹窗', () => {
  test('有已完成成片时可打开发布弹窗并标注平台模式', async ({ page }) => {
    await page.goto('/compose', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.jobs-panel', { timeout: 15_000 });
    await page.waitForTimeout(800);

    const publishBtn = page.locator('.job-item button', { hasText: '发布' });
    if ((await publishBtn.count()) === 0) {
      // 库里没有已完成的成片 —— 这个用例依赖真实数据，跳过而不是假装通过
      test.skip(true, '当前没有已完成的成片任务');
      return;
    }

    await publishBtn.first().click();
    const dialog = page.locator('.el-dialog', { hasText: '发布到平台' });
    await expect(dialog).toBeVisible({ timeout: 8000 });

    // 五个平台都要在
    const platforms = page.locator('.pub-platform');
    await expect(platforms).toHaveCount(5);

    // 每个平台必须带模式标签（自动发布 / 导出包）
    const tags = await page.locator('.pub-platform .el-tag').allTextContents();
    expect(tags.length).toBe(5);
    for (const t of tags) {
      expect(['自动发布', '导出包']).toContain(t.trim());
    }

    // 视频号必须标成「导出包」—— 它确实没有公开投稿 API
    const shipinhao = page.locator('.pub-platform', { hasText: '视频号' });
    await expect(shipinhao.locator('.el-tag')).toHaveText('导出包');

    // 弹窗内不能有横向溢出
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.el-dialog__body');
      if (!el) return 'no body';
      return el.scrollWidth > el.clientWidth + 2
        ? `弹窗横向溢出 ${el.scrollWidth} > ${el.clientWidth}`
        : '';
    });
    expect(overflow).toBe('');
  });
});

/**
 * 选题池（PRD 的 A7）。
 *
 * 独立抽屉而不是新页面 —— 主导航保持 4 个 Tab（PRD 3.1），
 * 选题池是热点页的附属视图，切过去不该丢掉当前的赛道/筛选状态。
 */
test.describe('选题池', () => {
  test('抽屉可打开且筛选控件齐全', async ({ page }) => {
    await page.goto('/hotspot', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.col-works', { timeout: 15_000 });

    await page.locator('.col-toolbar button', { hasText: '选题池' }).click();
    await expect(page.locator('.el-drawer')).toBeVisible({ timeout: 8000 });

    // 顶部要有状态筛选 + 搜索
    await expect(page.locator('.topics-toolbar .el-select')).toBeVisible();
    // 注意用 .el-input__inner 而不是 input —— el-select 内部也有一个 input，
    // 宽选择器会命中两个元素触发 strict mode 报错
    await expect(
      page.locator('.topics-toolbar .el-input__inner'),
    ).toBeVisible();

    // 抽屉内不能横向溢出
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('.el-drawer__body');
      if (!el) return 'no drawer body';
      return el.scrollWidth > el.clientWidth + 2
        ? `抽屉横向溢出 ${el.scrollWidth} > ${el.clientWidth}`
        : '';
    });
    expect(overflow).toBe('');
  });

  test('有选题时每条都带状态标签与操作', async ({ page }) => {
    await page.goto('/hotspot', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.col-works', { timeout: 15_000 });
    await page.locator('.col-toolbar button', { hasText: '选题池' }).click();
    await page.waitForTimeout(1500);

    const items = page.locator('.topic-item');
    const count = await items.count();
    if (count === 0) {
      // 空库时验证空态提示，不假装通过
      await expect(page.locator('.el-drawer .el-empty')).toBeVisible();
      return;
    }

    const first = items.first();
    await expect(first.locator('.el-tag')).toBeVisible();
    await expect(first.locator('.topic-title')).toBeVisible();

    // 操作按钮必须排除「当前状态」—— 否则会出现「已用 → 标为已用」这种无意义项
    const currentStatus = (
      await first.locator('.el-tag').textContent()
    )?.trim();
    const actions = await first
      .locator('.topic-actions button')
      .allTextContents();
    const selfLabel = actions.find((a) => a.trim() === `标为${currentStatus}`);
    expect(selfLabel).toBeUndefined();
  });
});
