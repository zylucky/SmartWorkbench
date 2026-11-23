import { describe, expect, it } from 'vitest';
import {
  extractList,
  toExtractPayload,
  toRankItem,
  toWork,
} from '../src/modules/hotspot/tikhub-normalize';

/**
 * TikHub 归一化测试。
 *
 * 重点验证「多候选取值」策略：上游字段命名不统一，
 * 同一语义的多个候选名任一命中都要能正确映射。
 */
describe('tikhub-normalize', () => {
  describe('extractList', () => {
    it('data 直接是数组', () => {
      expect(extractList({ data: [{ a: 1 }] })).toHaveLength(1);
    });

    it('data.list 包装', () => {
      const list = extractList({ data: { list: [{ a: 1 }, { a: 2 }] } });
      expect(list).toHaveLength(2);
    });

    it('data.aweme_list 包装（抖音风格）', () => {
      const list = extractList({ data: { aweme_list: [{ id: 1 }] } });
      expect(list).toHaveLength(1);
    });

    it('空响应返回空数组', () => {
      expect(extractList({ code: 200, data: null })).toEqual([]);
    });
  });

  describe('toWork', () => {
    it('camelCase 字段（视频号风格）', () => {
      const w = toWork(
        {
          id: '123',
          title: '测试标题',
          nickname: '作者甲',
          coverUrl: 'https://img/1.jpg',
          shareUrl: 'https://weixin.qq.com/sph/abc',
          likeCount: 100,
          commentCount: 5,
          shareCount: 2,
          followerCount: 999,
          topics: ['#AI', '#测试'],
        },
        'shipinhao',
        '小红书',
      );
      expect(w.title).toBe('测试标题');
      expect(w.author).toBe('作者甲');
      expect(w.workUrl).toBe('https://weixin.qq.com/sph/abc');
      expect(w.likeCount).toBe(100);
      expect(w.authorFans).toBe(999);
      expect(w.topics).toEqual(['AI', '测试']);
    });

    it('snake_case 字段（抖音风格）与嵌套封面', () => {
      const w = toWork(
        {
          aweme_id: '777',
          desc: '正文文案',
          author: { nickname: '作者乙' },
          video: { cover: { url_list: ['https://img/2.jpg'] } },
          statistics: {},
          like_count: 10,
          digg_count: 11,
          comment_count: 3,
          forward_count: 4,
          play_count: 1000,
          create_time: 1700000000,
        },
        'douyin',
        '美食',
      );
      expect(w.id).toBe('777');
      // desc 无 title 时顶上标题
      expect(w.title).toBe('正文文案');
      expect(w.viewCount).toBe(1000);
      expect(w.publishedAt).toMatch(/^2023/);
    });

    it('id 缺失时生成占位 id，不产生空串', () => {
      const w = toWork({}, 'douyin', '');
      expect(w.id).not.toBe('');
    });
  });

  describe('toRankItem', () => {
    it('热榜字段（word/hotValue 风格）', () => {
      const r = toRankItem(
        {
          word: '某热点话题',
          hotValue: 123456,
          wordCover: { url_list: ['https://img/3.jpg'] },
        },
        0,
      );
      expect(r.rank).toBe(1);
      expect(r.title).toBe('某热点话题');
      expect(r.likeCount).toBe(123456);
      expect(r.coverUrl).toBe('https://img/3.jpg');
      expect(r.source).toBe('tikhub');
    });

    it('无排名字段时用下标补位', () => {
      expect(toRankItem({ title: 'x' }, 4).rank).toBe(5);
    });
  });

  describe('toExtractPayload', () => {
    it('详情描述拼成 pickOriginalText 可识别的形状', () => {
      const p = toExtractPayload({
        data: { title: '标题', description: '正文文案' },
      });
      expect(p.text).toContain('正文文案');
      expect(p.description).toBe('正文文案');
    });
  });
});
