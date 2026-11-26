import { describe, expect, it } from 'vitest';
import { mapSortToRedFox, toRankItem, toWork } from './redfox-normalize';

/**
 * 排序映射回归测试。
 *
 * 背景：热点追踪页面「点最新没变化」的根因之一是排序值没有正确传到上游——
 * 红狐 searchWork 只认中文排序词，传英文会**静默回退默认序**。
 * 这里锁死映射关系，防止再次回归。
 */
describe('mapSortToRedFox', () => {
  it('latest → 最新', () => {
    expect(mapSortToRedFox('latest')).toBe('最新');
  });

  it('most_liked → 最多点赞', () => {
    expect(mapSortToRedFox('most_liked')).toBe('最多点赞');
  });

  it('most_collected → 最多收藏', () => {
    expect(mapSortToRedFox('most_collected')).toBe('最多收藏');
  });

  it('comprehensive / 未知值 → 综合', () => {
    expect(mapSortToRedFox('comprehensive')).toBe('综合');
    expect(mapSortToRedFox('whatever')).toBe('综合');
    expect(mapSortToRedFox(undefined)).toBe('综合');
    expect(mapSortToRedFox('')).toBe('综合');
  });

  it('非英文枚举一律兜底综合（含中文误传）', () => {
    // service 层统一传英文枚举；万一上游层被误传中文，也不应抛错
    expect(mapSortToRedFox('最新')).toBe('综合');
  });
});

/**
 * workUrl 回归测试。
 *
 * 背景：红狐 searchWork 的 videoUrl 字段装的是占位提示文案
 * （「广域库的video URL 返回请前往…接口」）而非链接。原样透传后，
 * 前端 window.open 把中文当相对路径打开 localhost → 路由兜底弹回热点首页，
 * 用户看到的就是「点打开作品跳到 localhost 又回来了」。
 */
describe('workUrl 只放行真链接', () => {
  it('占位提示文案不视为链接', () => {
    const w = toWork({
      videoUrl:
        '广域库的video URL 返回请前往可以提供eid /object ID 去下载视频链接的接口 ',
    });
    expect(w.workUrl).toBeUndefined();
  });

  it('合法 http(s) 链接放行', () => {
    expect(
      toWork({ videoUrl: 'https://channels.weixin.qq.com/x' }).workUrl,
    ).toBe('https://channels.weixin.qq.com/x');
    expect(toWork({ url: 'http://example.com/a' }).workUrl).toBe(
      'http://example.com/a',
    );
  });

  it('oid+nid 可拼出 feed 链接', () => {
    const w = toWork({ oid: 'abc', nid: '123' });
    expect(w.workUrl).toBe(
      'https://channels.weixin.qq.com/web/pages/feed?oid=abc&nid=123',
    );
  });

  it('热榜条目同样过滤脏值', () => {
    expect(toRankItem({ videoUrl: '暂无链接' }).workUrl).toBeUndefined();
    expect(toRankItem({ workUrl: 'https://e.com/1' }).workUrl).toBe(
      'https://e.com/1',
    );
  });
});

/**
 * 缺失指标必须留 undefined。
 *
 * 上游（视频号 / 抖音的作品流）都不返回收藏数和浏览数。以前用 default(0) 兜底，
 * 前端就会显示「收藏 0」「浏览 0」——把「没有这项数据」显示成了「这项数据是 0」。
 * 现在约定：没给就不填，渲染层据此隐藏整项。
 */
describe('缺失指标留空而不是 0', () => {
  it('作品缺收藏/浏览时不补 0', () => {
    const w = toWork({
      title: 'x',
      likeCount: 10,
      commentCount: 2,
      shareCount: 3,
    });
    expect(w.likeCount).toBe(10);
    expect(w.commentCount).toBe(2);
    expect(w.shareCount).toBe(3);
    expect(w.collectCount).toBeUndefined();
    expect(w.viewCount).toBeUndefined();
  });

  it('上游真的返回 0 时保留 0（不是缺失）', () => {
    const w = toWork({ title: 'x', likeCount: 0, collectCount: 0 });
    expect(w.likeCount).toBe(0);
    expect(w.collectCount).toBe(0);
  });

  it('热榜条目同样不补 0', () => {
    const r = toRankItem({ title: '热榜项', likeCount: 88 });
    expect(r.likeCount).toBe(88);
    expect(r.commentCount).toBeUndefined();
    expect(r.shareCount).toBeUndefined();
  });
});

/**
 * 分平台拼链接。
 *
 * 实测：抖音作品网页地址就是 `/video/{aweme_id}`（photoId 即 aweme_id），
 * 浏览器直接可打开；视频号没有公开 web 播放页，channels 接口一律「非法请求」，
 * 所以视频号的 photoId **不能**套抖音规则。
 */
describe('作品链接按平台生成', () => {
  it('抖音：photoId 拼出 douyin.com/video 地址', () => {
    const w = toWork({ photoId: '7638852676570139940', title: 'x' }, 'douyin');
    expect(w.workUrl).toBe('https://www.douyin.com/video/7638852676570139940');
  });

  it('视频号：同样的 photoId 不拼链接', () => {
    const w = toWork({ photoId: '13663339705748739364' }, 'shipinhao');
    expect(w.workUrl).toBeUndefined();
  });

  it('抖音：photoId 非纯数字时不拼（防脏值进 URL）', () => {
    expect(toWork({ photoId: 'abc-123' }, 'douyin').workUrl).toBeUndefined();
    expect(toWork({}, 'douyin').workUrl).toBeUndefined();
  });

  it('上游给了真链接时优先用上游的', () => {
    const w = toWork(
      { photoId: '7638852676570139940', url: 'https://v.douyin.com/abc/' },
      'douyin',
    );
    expect(w.workUrl).toBe('https://v.douyin.com/abc/');
  });
});
