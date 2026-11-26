import { describe, expect, it } from 'vitest';
import {
  TRACK_TO_UPSTREAM,
  TRACKS,
  UPSTREAM_TO_TRACK,
  tracksByGroup,
} from './tracks';

/**
 * 赛道词表回归测试。
 *
 * 词表是 UI 与上游之间的唯一映射层，改错一个值就会静默返回空数据，
 * 所以把几条关键约束钉住。
 */
describe('赛道词表', () => {
  it('共 28 个赛道，分 5 组', () => {
    expect(TRACKS).toHaveLength(28);
    const groups = tracksByGroup();
    expect(groups).toHaveLength(5);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(28);
  });

  it('首项是「全站热门」且映射到上游「全部」', () => {
    // 上游 category=全部 就是该平台全站热门。
    // 早期叫「小红书」会让人误以为是小红书平台的数据，已改名。
    expect(TRACKS[0]?.label).toBe('全站热门');
    expect(TRACK_TO_UPSTREAM.get('全站热门')).toBe('全部');
    // 旧名不应再出现，否则说明改名被回退了
    expect(TRACK_TO_UPSTREAM.has('小红书')).toBe(false);
  });

  it('正反向映射一一对应', () => {
    for (const t of TRACKS) {
      expect(UPSTREAM_TO_TRACK.get(t.upstream)).toBe(t.label);
    }
  });

  it('展示名不重复（否则 UI 上点了不知道选哪个）', () => {
    const labels = TRACKS.map((t) => t.label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
