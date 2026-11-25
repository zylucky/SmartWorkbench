import { createHash, createHmac } from 'node:crypto';

/**
 * 腾讯云 API 3.0 签名（TC3-HMAC-SHA256）。
 *
 * 用于「智能数智人 IVH」的 /v2/ivh/... 接口：这些接口是 path 风格，
 * Action 在路径里，不需要 X-TC-Action；但 TC3 签名仍然必须带上
 * content-type 与 host，且 Date 必须取 **UTC** 日期。
 *
 * 与火山 V4 的差异：
 *   - 派生密钥以固定串 "TC3" 前缀拼接 SecretKey
 *   - 规范头必须包含 content-type（火山只要求 host 与 x-content-sha256）
 */

export interface Tc3SignInput {
  secretId: string;
  secretKey: string;
  /** 产品名，如 ivh / cvm */
  service: string;
  host: string;
  /** 请求路径，默认 '/'；IVH 为 /v2/ivh/... */
  path?: string;
  method?: string;
  query?: Record<string, string>;
  /** 额外参与签名的头（如 x-tc-action），键会被转小写 */
  headers?: Record<string, string>;
  body?: string;
  /** Unix 秒级时间戳，缺省取当前时间 */
  timestamp?: number;
}

export interface Tc3SignedHeaders {
  Authorization: string;
  host: string;
  'content-type': string;
  'x-tc-timestamp': string;
  [key: string]: string;
}

const ALGORITHM = 'TC3-HMAC-SHA256';

/** RFC3986 编码（TC3 要求） */
function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

/** 时间戳 → UTC 日期（yyyy-mm-dd）。东八区凌晨时若用本地日期必然签名失败 */
export function tc3Date(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

/**
 * 只构造签名要素，不发请求 —— 供单测对照官方示例向量。
 * 官方文档「签名方法 v3」示例的 HashedCanonicalRequest 为
 * 7019a55be8395899b900fb5564e4200d984910f34794a27cb3fb7d10ff6a1e84。
 */
export function buildTc3Canonical(input: Tc3SignInput): {
  timestamp: number;
  date: string;
  canonicalRequest: string;
  signedHeaders: string;
  credentialScope: string;
  stringToSign: string;
  headers: Record<string, string>;
} {
  const timestamp = input.timestamp ?? Math.floor(Date.now() / 1000);
  const date = tc3Date(timestamp);
  const method = (input.method ?? 'POST').toUpperCase();
  const path = input.path || '/';
  const payload = input.body ?? '';

  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    host: input.host,
    ...Object.fromEntries(
      Object.entries(input.headers ?? {}).map(([k, v]) => [
        k.toLowerCase(),
        String(v),
      ]),
    ),
  };

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys
    .map((k) => `${k}:${String(headers[k]).trim().toLowerCase()}\n`)
    .join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalQuery = Object.keys(input.query ?? {})
    .sort()
    .map(
      (k) => `${rfc3986(k)}=${rfc3986(String((input.query ?? {})[k] ?? ''))}`,
    )
    .join('&');

  const canonicalRequest = [
    method,
    path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    sha256Hex(payload),
  ].join('\n');

  const credentialScope = `${date}/${input.service}/tc3_request`;
  const stringToSign = [
    ALGORITHM,
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  return {
    timestamp,
    date,
    canonicalRequest,
    signedHeaders,
    credentialScope,
    stringToSign,
    headers,
  };
}

export function signTc3(input: Tc3SignInput): Tc3SignedHeaders {
  const { timestamp, credentialScope, stringToSign, headers, signedHeaders } =
    buildTc3Canonical(input);
  const date = tc3Date(timestamp);

  const secretDate = hmac(`TC3${input.secretKey}`, date);
  const secretService = hmac(secretDate, input.service);
  const secretSigning = hmac(secretService, 'tc3_request');
  const signature = createHmac('sha256', secretSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return {
    ...headers,
    Authorization:
      `${ALGORITHM} Credential=${input.secretId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    host: headers.host ?? input.host,
    'content-type':
      headers['content-type'] ?? 'application/json; charset=utf-8',
    'x-tc-timestamp': String(timestamp),
  };
}
