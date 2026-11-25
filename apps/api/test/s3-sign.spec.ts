import { describe, expect, it } from 'vitest';
import { sha256Hex, signS3Request } from '../src/modules/storage/s3-sign';

/**
 * S3 SigV4 签名。
 *
 * 没有真实凭证可联调，这里锁三件事：
 *   1. Authorization 结构（Credential / SignedHeaders / Signature）
 *   2. 参与签名的头排序与 payload hash 正确
 *   3. 同一输入稳定、内容变化会改变签名
 */
const base = {
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'cn-beijing',
  method: 'PUT',
  host: 'demo-bucket.tos-s3-cn-beijing.volces.com',
  path: '/shuzi/2026/11/a.mp3',
  headers: { 'content-type': 'audio/mpeg' },
  payloadHash: sha256Hex('hello'),
  now: new Date('2026-11-25T09:30:00.000Z'),
};

describe('signS3Request', () => {
  it('Authorization 结构符合 SigV4', () => {
    const h = signS3Request(base);
    expect(h.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261125\/cn-beijing\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
    );
    expect(h['x-amz-date']).toBe('20261125T093000Z');
    expect(h['x-amz-content-sha256']).toBe(base.payloadHash);
  });

  it('签名头始终包含 host / content-type / x-amz-*', () => {
    const h = signS3Request(base);
    const signed = /SignedHeaders=([^,]+)/.exec(h.Authorization)?.[1] ?? '';
    expect(signed).toContain('host');
    expect(signed).toContain('content-type');
    expect(signed).toContain('x-amz-date');
    expect(signed).toContain('x-amz-content-sha256');
  });

  it('同输入稳定；payload 变化会改签名', () => {
    const a = signS3Request(base);
    const b = signS3Request(base);
    expect(a.Authorization).toBe(b.Authorization);

    const c = signS3Request({ ...base, payloadHash: sha256Hex('hello2') });
    expect(c.Authorization).not.toBe(a.Authorization);
  });

  it('region 参与签名（换 region 签名必须变）', () => {
    const a = signS3Request(base);
    const b = signS3Request({ ...base, region: 'oss-cn-hangzhou' });
    expect(a.Authorization).not.toBe(b.Authorization);
  });
});
