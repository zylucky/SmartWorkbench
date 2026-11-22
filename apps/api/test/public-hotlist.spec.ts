import { describe, expect, it } from 'vitest';
import {
  parseBaiduHot,
  parseBilibiliPopular,
} from '../src/modules/hotspot/public-hotlist.provider';
import { SecretStore } from '../src/providers/secret.store';
import { type ConfigService } from '@nestjs/config';

/**
 * 公开热榜降级源测试。
 *
 * 这条链路的存在意义：主数据源（红狐）故障时，
 * 热点追踪不能跟着一起白屏。
 */

/** 百度热搜真实响应片段（结构裁剪过） */
const BAIDU_SAMPLE = {
  success: true,
  data: {
    cards: [
      {
        component: 'tabTextList',
        content: [
          {
            content: [
              {
                isTop: true,
                url: 'https://www.baidu.com/s?wd=xxx',
                word: '看五十年的中国就来深圳',
                desc: '摘要',
                hotScore: '4980000',
                index: 1,
              },
              {
                url: 'https://www.baidu.com/s?wd=yyy',
                word: '第二条热搜',
                hotScore: '3200000',
                index: 2,
              },
            ],
          },
        ],
      },
    ],
  },
};

/** B 站热门真实响应片段 */
const BILIBILI_SAMPLE = {
  code: 0,
  message: 'OK',
  data: {
    list: [
      {
        bvid: 'BV1hryaz6E1u',
        title: '《无限暖暖》概念CG | 叩响新声',
        owner: { name: '无限暖暖' },
        stat: { view: 100, like: 16894, reply: 1242, share: 1027 },
        pic: 'http://i1.hdslb.com/x.jpg',
      },
      {
        bvid: 'BV1yGyaz8EXM',
        title: '干员影像',
        owner: { name: '明日方舟终末地' },
        stat: { view: 200, like: 49077, reply: 7964, share: 16481 },
      },
    ],
  },
};

describe('parseBaiduHot', () => {
  it('解析出词条并按顺序编号', () => {
    const items = parseBaiduHot(BAIDU_SAMPLE);
    expect(items).toHaveLength(2);
    expect(items[0]?.rank).toBe(1);
    expect(items[0]?.title).toBe('看五十年的中国就来深圳');
    expect(items[1]?.rank).toBe(2);
    expect(items[0]?.source).toBe('百度热搜');
  });

  it('hotScore 映射到 likeCount', () => {
    const items = parseBaiduHot(BAIDU_SAMPLE);
    expect(items[0]?.likeCount).toBe(4980000);
  });

  it('结构不匹配时返回空数组而不是抛错', () => {
    expect(parseBaiduHot(null)).toEqual([]);
    expect(parseBaiduHot({ data: {} })).toEqual([]);
    expect(parseBaiduHot({ data: { cards: [] } })).toEqual([]);
    expect(parseBaiduHot({ data: { cards: [{}] } })).toEqual([]);
  });

  it('跳过没有标题的条目', () => {
    const items = parseBaiduHot({
      data: {
        cards: [
          { content: [{ content: [{ hotScore: '1' }, { word: '有效' }] }] },
        ],
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe('有效');
    expect(items[0]?.rank).toBe(1);
  });
});

describe('parseBilibiliPopular', () => {
  it('解析标题、UP主与互动量', () => {
    const items = parseBilibiliPopular(BILIBILI_SAMPLE);
    expect(items).toHaveLength(2);
    expect(items[0]?.title).toBe('《无限暖暖》概念CG | 叩响新声');
    expect(items[0]?.author).toBe('无限暖暖');
    expect(items[0]?.likeCount).toBe(16894);
    expect(items[0]?.commentCount).toBe(1242);
    expect(items[0]?.shareCount).toBe(1027);
    expect(items[0]?.source).toBe('哔哩哔哩');
  });

  it('用 bvid 拼出可跳转的视频地址', () => {
    const items = parseBilibiliPopular(BILIBILI_SAMPLE);
    expect(items[0]?.workUrl).toBe(
      'https://www.bilibili.com/video/BV1hryaz6E1u',
    );
  });

  it('结构不匹配时返回空数组', () => {
    expect(parseBilibiliPopular(null)).toEqual([]);
    expect(parseBilibiliPopular({ data: {} })).toEqual([]);
    expect(parseBilibiliPopular({ data: { list: [] } })).toEqual([]);
  });
});

describe('SecretStore —— 免密钥配置', () => {
  const store = new SecretStore({
    get: () => 'ZGV2LW9ubHktb25seS1rZXktMzItYnl0ZXMtMDAwMDA=',
  } as unknown as ConfigService);

  it('空密文视为「本配置没有密钥」，返回空对象而不是抛错', () => {
    // 免 Key 的降级源就是这种配置。
    // 早期版本这里直接抛「凭据解密失败」，导致降级源永远调不通。
    expect(store.decrypt('')).toEqual({});
  });

  it('正常密文可解密回原文', () => {
    const encrypted = store.encrypt({ apiKey: 'ak_test_123456' });
    expect(store.decrypt(encrypted)).toEqual({ apiKey: 'ak_test_123456' });
  });

  it('掩码保留前 4 后 4 位', () => {
    expect(SecretStore.mask('ak_test_0123456789abcdef')).toBe('ak_t****cdef');
  });

  it('主密钥不匹配时给出可操作的提示，而不是裸露的 crypto 错误', () => {
    // 模拟「轮换过 PROVIDER_MASTER_KEY 但没重新配密钥」——
    // 真实场景下 Node 会抛 "Unsupported state or unable to authenticate data"，
    // 用户看到这句话完全不知道该怎么办。
    const otherStore = SecretStore.withKey(
      Buffer.from('another-test-key-32-bytes-000000').toString('base64'),
    );
    const encrypted = otherStore.encrypt({ apiKey: 'ak_test_123456' });

    expect(() => store.decrypt(encrypted)).toThrow(/凭据解密失败/);
    expect(() => store.decrypt(encrypted)).toThrow(/PROVIDER_MASTER_KEY/);
  });

  it('withKey 与 ConfigService 构造出的实例行为一致', () => {
    const a = SecretStore.withKey(
      'ZGV2LW9ubHktb25seS1rZXktMzItYnl0ZXMtMDAwMDA=',
    );
    const encrypted = store.encrypt({ token: 'abc' });
    // 同一把密钥的两个实例可以互相解密
    expect(a.decrypt(encrypted)).toEqual({ token: 'abc' });
  });
});
