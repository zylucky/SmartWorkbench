import { describe, expect, it } from 'vitest';
import {
  buildTc3Canonical,
  signTc3,
  tc3Date,
} from '../src/modules/generation/providers/tc3-sign';

/**
 * 腾讯云 TC3-HMAC-SHA256 签名。
 *
 * 用官方文档「签名方法 v3」的示例做向量校验：示例里的 SecretId/SecretKey
 * 被脱敏，但 CanonicalRequest 的哈希是公开的，足以锁住规范请求串的拼接、
 * 头排序与小写规则。
 */
const official = {
  secretId: 'AKIDEXAMPLE',
  secretKey: 'Gu5t9xGARNpq86cd98joQYCN3EXAMPLE',
  service: 'cvm',
  host: 'cvm.tencentcloudapi.com',
  path: '/',
  body: '{"Limit": 1, "Filters": [{"Values": ["\\u672a\\u547d\\u540d"], "Name": "instance-name"}]}',
  headers: { 'X-TC-Action': 'DescribeInstances' },
  timestamp: 1551113065,
};

describe('buildTc3Canonical', () => {
  it('规范请求串与官方示例哈希一致', () => {
    const built = buildTc3Canonical(official);
    expect(built.signedHeaders).toBe('content-type;host;x-tc-action');
    // 头值要转小写（官方的 X-TC-Action: DescribeInstances → describeinstances）
    expect(built.canonicalRequest).toContain('x-tc-action:describeinstances\n');
    // 官方示例的 HashedCanonicalRequest
    expect(built.stringToSign.split('\n').pop()).toBe(
      '7019a55be8395899b900fb5564e4200d984910f34794a27cb3fb7d10ff6a1e84',
    );
  });

  it('日期取 UTC（东八区 02-26 01:11 仍是 02-25）', () => {
    expect(tc3Date(1551113065)).toBe('2019-02-25');
    expect(tc3Date(1700000000)).toBe('2023-11-14');
  });
});

describe('signTc3', () => {
  it('Authorization 结构符合 TC3', () => {
    const h = signTc3(official);
    expect(h.Authorization).toMatch(
      /^TC3-HMAC-SHA256 Credential=AKIDEXAMPLE\/2019-02-25\/cvm\/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=[0-9a-f]{64}$/,
    );
    expect(h['x-tc-timestamp']).toBe('1551113065');
    expect(h.host).toBe('cvm.tencentcloudapi.com');
  });

  it('同一输入稳定，换 SK 签名变化', () => {
    const a = signTc3(official);
    const b = signTc3(official);
    const c = signTc3({ ...official, secretKey: 'another-secret' });
    expect(a.Authorization).toBe(b.Authorization);
    expect(a.Authorization).not.toBe(c.Authorization);
  });
});
