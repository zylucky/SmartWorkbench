import { describe, expect, it } from 'vitest';
import {
  describeVolcTtsError,
  volcResourceIdForVoice,
} from '../src/modules/generation/providers/tts.provider';

/**
 * 火山语音合成的错误翻译。
 *
 * 线上真实报错：
 *   403 / code 3001 / [resource_id=volc.service_type.10029] requested resource not granted
 * 这**不是** Token 错（Token 错会返回 authenticate 类错误），
 * 而是账号没开通服务或没领该音色。原来的「鉴权失败」提示会把人带偏。
 */
describe('describeVolcTtsError', () => {
  it('3001 resource not granted → 指向控制台开通与音色下单', () => {
    const hint = describeVolcTtsError(
      3001,
      '[resource_id=volc.service_type.10029] requested resource not granted',
    );
    expect(hint?.code).toBe('AUTH_FAILED');
    expect(hint?.text).toContain('开通');
    expect(hint?.text).toContain('领取');
  });

  it('音色不存在（3050）提示核对音色 ID', () => {
    const hint = describeVolcTtsError(3050, 'voice not found');
    expect(hint?.code).toBe('INVALID_ARGUMENT');
    expect(hint?.text).toContain('音色');
  });

  it('额度用尽 → QUOTA_EXHAUSTED', () => {
    expect(
      describeVolcTtsError(3003, 'quota exceeded for types: x_lifetime')?.code,
    ).toBe('QUOTA_EXHAUSTED');
  });

  it('未知错误不乱猜', () => {
    expect(describeVolcTtsError(9999, 'something odd')).toBeNull();
  });
});

describe('volcResourceIdForVoice', () => {
  it('按音色代际选资源 ID', () => {
    // 3.0 音色（*_v3_uranus_*）：必须先于 uranus 判断，否则会误判成 2.0
    expect(volcResourceIdForVoice('multi_female_stokie_v3_uranus_bigtts')).toBe(
      'seed-tts-3.0',
    );
    expect(
      volcResourceIdForVoice('multi_male_yangguangjieshuonan_v3_uranus_bigtts'),
    ).toBe('seed-tts-3.0');
    expect(volcResourceIdForVoice('zh_female_vv_uranus_bigtts')).toBe(
      'seed-tts-2.0',
    );
    expect(volcResourceIdForVoice('zh_male_youyoujunzi_uranus_bigtts')).toBe(
      'seed-tts-2.0',
    );
    expect(volcResourceIdForVoice('zh_female_shuangkuaisisi_moon_bigtts')).toBe(
      'seed-tts-1.0',
    );
    expect(volcResourceIdForVoice('BV001_streaming')).toBe('seed-tts-1.0');
    expect(volcResourceIdForVoice('S_abc123')).toBe('seed-icl-2.0');
  });
});

describe('V3 错误码', () => {
  it('45000000 音色无权限提示版本匹配', () => {
    const hint = describeVolcTtsError(45000000, 'speaker permission denied');
    expect(hint?.code).toBe('AUTH_FAILED');
    expect(hint?.text).toContain('音色');
    expect(hint?.text).toContain('版本');
  });

  it('55000000 资源不匹配提示音色代际', () => {
    const hint = describeVolcTtsError(55000000, 'resource ID is mismatch');
    expect(hint?.code).toBe('INVALID_ARGUMENT');
    expect(hint?.text).toContain('资源 ID');
  });
});
