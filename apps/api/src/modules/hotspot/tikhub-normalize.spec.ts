import { describe, expect, it } from 'vitest';
import { toRankItem, toWork } from './tikhub-normalize';

/**
 * TikHub 归一化的 workUrl 校验回归。
 *
 * 与红狐同因：上游字段可能塞占位文案/非链接值，
 * 透传给前端后 window.open 会把中文当相对路径 → localhost → 弹回热点首页。
 */
describe('tikhub workUrl 只放行真链接', () => {
  it('占位文案不视为链接', () => {
    const w = toWork({ videoUrl: '视频链接暂不可用' }, 'shipinhao', 'x');
    expect(w.workUrl).toBeUndefined();
  });

  it('合法链接放行（多候选取值）', () => {
    const w = toWork({ share_url: 'https://v.example.com/1' }, 'douyin', 'x');
    expect(w.workUrl).toBe('https://v.example.com/1');
  });

  it('热榜条目同样过滤脏值', () => {
    expect(toRankItem({ word_url: '暂无' }, 0).workUrl).toBeUndefined();
    expect(toRankItem({ url: 'https://e.com/2' }, 0).workUrl).toBe(
      'https://e.com/2',
    );
  });
});
