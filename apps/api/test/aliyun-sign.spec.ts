import { describe, expect, it } from 'vitest';
import {
  acs3Date,
  signAcs3Request,
} from '../src/modules/generation/providers/aliyun-sign';

/**
 * 阿里云 ACS3-HMAC-SHA256 签名。
 *
 * 这个算法有官方可复现向量：文档示例用占位凭证
 * （YourAccessKeyId / YourAccessKeySecret）算出了完整签名，
 * 所以这里能做**真正的端到端校验**，而不只是结构断言。
 */
const official = {
  accessKeyId: 'YourAccessKeyId',
  accessKeySecret: 'YourAccessKeySecret',
  host: 'ecs.cn-shanghai.aliyuncs.com',
  service: 'ecs',
  action: 'RunInstances',
  version: '2014-05-26',
  query: {
    ImageId: 'win2019_1809_x64_dtc_zh-cn_40G_alibase_20230811.vhd',
    RegionId: 'cn-shanghai',
  },
  now: new Date('2023-10-26T10:22:32Z'),
  nonce: '3156853299f313e23d1673dc12e1703d',
};

describe('signAcs3Request', () => {
  it('签名与官方示例一致', () => {
    const h = signAcs3Request(official);
    expect(h.Authorization).toBe(
      'ACS3-HMAC-SHA256 Credential=YourAccessKeyId,' +
        'SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,' +
        'Signature=06563a9e1b43f5dfe96b81484da74bceab24a1d853912eee15083a6f0f3283c0',
    );
  });

  it('date 为秒级 ISO8601 UTC', () => {
    expect(acs3Date(new Date('2023-10-26T10:22:32.456Z'))).toBe(
      '2023-10-26T10:22:32Z',
    );
  });

  it('空 body 的 sha256 是空串哈希', () => {
    const h = signAcs3Request(official);
    expect(h['x-acs-content-sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('form body 时带 content-type 并参与签名', () => {
    const h = signAcs3Request({
      ...official,
      action: 'SubmitAvatarVideoJob',
      service: 'ice',
      host: 'ice.cn-hangzhou.aliyuncs.com',
      version: '2020-11-09',
      query: {},
      body: 'InputConfig=%7B%22Text%22%3A%22hello%22%7D',
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(h['content-type']).toBe('application/x-www-form-urlencoded');
    expect(h.Authorization).toContain('content-type;');
    expect(h.Authorization).not.toBe(signAcs3Request(official).Authorization);
  });
});
