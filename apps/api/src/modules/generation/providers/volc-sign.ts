import { createHash, createHmac } from 'node:crypto';

/**
 * 火山引擎 V4 签名（Header 场景）。
 *
 * 视觉智能（Service=cv）全部走这套：AK/SK 派生签名，不认 Bearer Token。
 * 算法与 AWS SigV4 同源，差异是固定用 HMAC-SHA256、Credential 以 /request 结尾。
 *
 * 参考：火山引擎《API 签名调用指南 · 公共参数》与《签名方法》。
 */

export interface VolcSignInput {
  accessKey: string;
  secretKey: string;
  /** 视觉智能固定 cn-north-1 */
  region: string;
  /** 视觉智能固定 cv */
  service: string;
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  /** 请求体原文（签名要它的 sha256） */
  body: string;
  /** 便于测试注入固定时间 */
  now?: Date;
}

export interface VolcSignedHeaders {
  Host: string;
  'Content-Type': string;
  'X-Date': string;
  'X-Content-Sha256': string;
  Authorization: string;
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** RFC3986：签名里的 query 必须严格编码（空格 → %20，不是 +） */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 20261125T093000Z 形式的 UTC 时间 */
function formatXDate(now: Date): string {
  const iso = now.toISOString(); // 2026-11-25T09:30:00.000Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(
    11,
    13,
  )}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

export function signVolcRequest(input: VolcSignInput): VolcSignedHeaders {
  const xDate = formatXDate(input.now ?? new Date());
  const shortDate = xDate.slice(0, 8);
  const payloadHash = sha256Hex(input.body);

  // 1) 规范化 query：按 key 升序，key/value 都要编码
  const canonicalQuery = Object.keys(input.query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(input.query[k] ?? '')}`)
    .join('&');

  // 2) 参与签名的 header：必须小写、按字典序，且 host / x-date 必含
  const signedHeaders = 'content-type;host;x-content-sha256;x-date';
  const canonicalHeaders =
    'content-type:application/json\n' +
    `host:${input.host}\n` +
    `x-content-sha256:${payloadHash}\n` +
    `x-date:${xDate}\n`;

  // 3) CanonicalRequest
  const canonicalRequest = [
    input.method.toUpperCase(),
    input.path || '/',
    canonicalQuery,
    canonicalHeaders, // 自带结尾换行，拼接后与规范一致
    signedHeaders,
    payloadHash,
  ].join('\n');

  // 4) StringToSign
  const credentialScope = `${shortDate}/${input.region}/${input.service}/request`;
  const stringToSign = [
    'HMAC-SHA256',
    xDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  // 5) 派生签名密钥：SK → date → region → service → request
  const kDate = hmac(input.secretKey, shortDate);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, input.service);
  const kSigning = hmac(kService, 'request');
  const signature = createHmac('sha256', kSigning)
    .update(stringToSign)
    .digest('hex');

  return {
    Host: input.host,
    'Content-Type': 'application/json',
    'X-Date': xDate,
    'X-Content-Sha256': payloadHash,
    Authorization: `HMAC-SHA256 Credential=${input.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
