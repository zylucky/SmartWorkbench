import { describe, expect, it } from 'vitest';
import { CloudVideoProvider } from '../src/modules/generation/providers/cloud-video.provider';

/**
 * 云端视频：模型必须按服务商隔离。
 *
 * 五家厂商的模型 ID 完全不同（火山是接入点、阿里是 wan 系列…），
 * 混在一个下拉里最容易出现「选了火山的模型、请求发到阿里」。
 */
describe('视频模型按服务商过滤', () => {
  const provider = new CloudVideoProvider();
  const model = provider.descriptor.fields.find((f) => f.key === 'model');
  const options = (model?.options ?? []) as Array<{
    value: string;
    when?: { field: string; values: string[] };
  }>;

  it('每个模型都声明了依赖的服务商', () => {
    expect(options.length).toBeGreaterThanOrEqual(5);
    for (const o of options) {
      expect(o.when?.field).toBe('vendor');
      expect(o.when?.values.length).toBe(1);
    }
  });

  it('每个厂商至少有一个模型可选', () => {
    const vendors = new Set(options.flatMap((o) => o.when?.values ?? []));
    for (const id of [
      'volcengine',
      'dashscope',
      'zhipu',
      'replicate',
      'minimax',
    ]) {
      expect(vendors.has(id)).toBe(true);
    }
  });
});
