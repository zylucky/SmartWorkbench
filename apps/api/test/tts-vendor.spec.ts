import { describe, expect, it } from 'vitest';
import { CloudTtsProvider } from '../src/modules/generation/providers/tts.provider';

/**
 * 语音合成：默认服务商与老配置推断。
 *
 * 默认值从阿里云改成火山后，**老配置不能跟着变** —— 否则会把
 * 一条连阿里云、只填了阿里域名的配置误判成火山，一点测试就全挂。
 */
describe('语音合成服务商推断', () => {
  const provider = new CloudTtsProvider();

  it('按已保存的域名反推服务商', () => {
    expect(
      provider.inferOptions({
        baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com',
      }),
    ).toEqual({ vendor: 'aliyun' });
    expect(
      provider.inferOptions({ baseUrl: 'https://openspeech.bytedance.com' }),
    ).toEqual({ vendor: 'volcengine' });
    expect(
      provider.inferOptions({ baseUrl: 'https://api.minimax.chat' }),
    ).toEqual({ vendor: 'minimax' });
    expect(
      provider.inferOptions({ baseUrl: 'https://api.elevenlabs.io' }),
    ).toEqual({ vendor: 'elevenlabs' });
  });

  it('已有 vendor 时不覆盖用户选择', () => {
    expect(provider.inferOptions({ vendor: 'aliyun' })).toEqual({});
  });

  it('音色选项按服务商隔离，不会混在一起', () => {
    const voice = provider.descriptor.fields.find(
      (f) => f.key === 'defaultVoice',
    );
    const options = (voice?.options ?? []) as Array<{
      value: string;
      when?: { field: string; values: string[] };
    }>;
    expect(options.length).toBeGreaterThan(10);
    for (const o of options) {
      expect(o.when?.field).toBe('vendor');
      expect(o.when?.values).toHaveLength(1);
    }
    // 每个厂商都至少有一个音色，否则切过去下拉会是空的
    const vendors = new Set(options.flatMap((o) => o.when?.values ?? []));
    expect(vendors).toEqual(
      new Set(['volcengine', 'aliyun', 'minimax', 'elevenlabs']),
    );
  });

  it('新配置默认火山，默认音色也是火山的', () => {
    const fields = provider.descriptor.fields;
    expect(fields.find((f) => f.key === 'vendor')?.defaultValue).toBe(
      'volcengine',
    );
    const voice = fields.find((f) => f.key === 'defaultVoice');
    expect(String(voice?.defaultValue).startsWith('zh_')).toBe(true);
    expect(provider.descriptor.applyUrl).toContain('volcengine.com');
  });
});
