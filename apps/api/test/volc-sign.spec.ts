import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signVolcRequest } from '../src/modules/generation/providers/volc-sign';

/**
 * 火山引擎 V4 签名。
 *
 * 没有官方测试向量可用，这里锁三件容易写错的事：
 *   1. Authorization 头结构（Credential / SignedHeaders / Signature 三段）
 *   2. query 必须按 key 排序并 RFC3986 编码
 *   3. 同一输入结果稳定；body 变一个字节签名就变（防「签名没算 body」这类 bug）
 */
const base = {
  accessKey: 'AKLTtest',
  secretKey: 'secret-test',
  region: 'cn-north-1',
  service: 'cv',
  method: 'POST',
  host: 'visual.volcengineapi.com',
  path: '/',
  query: { Action: 'CVSubmitTask', Version: '2022-08-31' },
  body: JSON.stringify({ req_key: 'demo', audio_url: 'https://x/a.mp3' }),
  now: new Date('2026-11-25T09:30:00.000Z'),
};

describe('signVolcRequest', () => {
  it('生成的 Authorization 结构符合规范', () => {
    const h = signVolcRequest(base);
    expect(h.Authorization).toMatch(
      /^HMAC-SHA256 Credential=AKLTtest\/20261125\/cn-north-1\/cv\/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=[0-9a-f]{64}$/,
    );
    expect(h['X-Date']).toBe('20261125T093000Z');
    expect(h['X-Content-Sha256']).toHaveLength(64);
    expect(h.Host).toBe('visual.volcengineapi.com');
  });

  it('同样输入签名稳定', () => {
    const a = signVolcRequest(base);
    const b = signVolcRequest(base);
    expect(a.Authorization).toBe(b.Authorization);
  });

  it('body 改动会导致签名变化（说明 body 参与了计算）', () => {
    const a = signVolcRequest(base);
    const b = signVolcRequest({
      ...base,
      body: JSON.stringify({ req_key: 'demo', audio_url: 'https://x/b.mp3' }),
    });
    expect(a.Authorization).not.toBe(b.Authorization);
  });

  it('query 顺序不影响签名（内部会排序）', () => {
    const a = signVolcRequest(base);
    const b = signVolcRequest({
      ...base,
      query: { Version: '2022-08-31', Action: 'CVSubmitTask' },
    });
    expect(a.Authorization).toBe(b.Authorization);
  });

  it('签名与手工按规范推导的结果一致', () => {
    // 手工复算，防止实现与文档规范漂移
    const xDate = '20261125T093000Z';
    const shortDate = '20261125';
    const payloadHash = createHash('sha256').update(base.body).digest('hex');
    const canonicalRequest = [
      'POST',
      '/',
      'Action=CVSubmitTask&Version=2022-08-31',
      `content-type:application/json\nhost:${base.host}\nx-content-sha256:${payloadHash}\nx-date:${xDate}\n`,
      'content-type;host;x-content-sha256;x-date',
      payloadHash,
    ].join('\n');
    const scope = `${shortDate}/${base.region}/${base.service}/request`;
    const stringToSign = [
      'HMAC-SHA256',
      xDate,
      scope,
      createHash('sha256').update(canonicalRequest).digest('hex'),
    ].join('\n');
    const kDate = createHmac('sha256', base.secretKey)
      .update(shortDate)
      .digest();
    const kRegion = createHmac('sha256', kDate).update(base.region).digest();
    const kService = createHmac('sha256', kRegion)
      .update(base.service)
      .digest();
    const kSigning = createHmac('sha256', kService).update('request').digest();
    const expected = createHmac('sha256', kSigning)
      .update(stringToSign)
      .digest('hex');

    expect(signVolcRequest(base).Authorization).toContain(
      `Signature=${expected}`,
    );
  });
});
