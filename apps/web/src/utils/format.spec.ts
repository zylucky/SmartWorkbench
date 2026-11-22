import { describe, expect, it } from 'vitest';
import {
  formatCount,
  formatCost,
  formatDuration,
  formatRelativeTime,
} from './format';

/**
 * 格式化函数测试。
 *
 * 这些函数在界面上到处用，算错了会直接影响用户对数据的判断
 * （比如「互动量 12.3w」显示成「123」），必须有测试。
 */
describe('formatCount', () => {
  it('小于 1 万显示原数', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(9999)).toBe('9999');
  });

  it('1 万以上显示 w', () => {
    expect(formatCount(10000)).toBe('1.0w');
    expect(formatCount(12345)).toBe('1.2w');
    // 10 万以上去掉小数（避免 "100.0w" 这种冗余写法）
    expect(formatCount(999999)).toBe('100w');
    expect(formatCount(1000000)).toBe('100w');
  });

  it('1 亿以上显示亿', () => {
    expect(formatCount(100_000_000)).toBe('1.0亿');
    expect(formatCount(123_456_789)).toBe('1.2亿');
  });

  it('undefined / null / NaN 返回 0', () => {
    expect(formatCount(undefined)).toBe('0');
    expect(formatCount(null)).toBe('0');
    expect(formatCount(Number.NaN)).toBe('0');
  });
});

describe('formatCost', () => {
  it('0 显示 ¥0', () => {
    expect(formatCost(0)).toBe('¥0');
  });

  it('小于 0.01 显示 4 位小数（混剪成本很便宜）', () => {
    expect(formatCost(0.007)).toBe('¥0.0070');
  });

  it('大于等于 0.01 显示 2 位小数', () => {
    expect(formatCost(0.07)).toBe('¥0.07');
    expect(formatCost(12.345)).toBe('¥12.35');
  });

  it('undefined 返回 ¥0', () => {
    expect(formatCost(undefined)).toBe('¥0');
  });
});

describe('formatDuration', () => {
  it('毫秒', () => {
    expect(formatDuration(500)).toBe('500ms');
  });

  it('秒', () => {
    expect(formatDuration(1500)).toBe('1.5s');
  });

  it('分秒', () => {
    expect(formatDuration(65_000)).toBe('1m5s');
  });
});

describe('formatRelativeTime', () => {
  it('刚才是 1 分钟内', () => {
    const iso = new Date(Date.now() - 30_000).toISOString();
    expect(formatRelativeTime(iso)).toBe('刚刚');
  });

  it('分钟', () => {
    const iso = new Date(Date.now() - 5 * 60_000).toISOString();
    expect(formatRelativeTime(iso)).toContain('分钟前');
  });

  it('小时', () => {
    const iso = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(formatRelativeTime(iso)).toContain('小时前');
  });

  it('天', () => {
    const iso = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect(formatRelativeTime(iso)).toContain('天前');
  });

  it('空值返回空串', () => {
    expect(formatRelativeTime(undefined)).toBe('');
  });
});
