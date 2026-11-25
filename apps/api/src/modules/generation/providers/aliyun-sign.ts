import { createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * 阿里云 OpenAPI V3 签名（ACS3-HMAC-SHA256）。
 *
 * 用于「智能媒体服务 ICE」的数字人接口（RPC 风格，Action/Version 放请求头）。
 *
 * 与 AWS SigV4 的关键差异：**不做多级密钥派生**，
 * Signature = HMAC-SHA256(AccessKeySecret, StringToSign)。
 *
 * 参与签名的头只有三类：host、content-type、x-acs-*，
 * 且必须与实际发送的头完全一致（值去首尾空格、键小写）。
 */

export interface Acs3SignInput {
  accessKeyId: string;
  accessKeySecret: string;
  host: string;
  /** 产品名：ice */
  service: string;
  /** API 名：SubmitAvatarVideoJob */
  action: string;
  /** API 版本：2020-11-09 */
  version: string;
  method?: string;
  /** RPC 风格固定 '/' */
  path?: string;
  query?: Record<string, string>;
  /** 请求体（form-urlencoded 或 JSON 字符串） */
  body?: string;
  contentType?: string;
  /** ISO8601 UTC，测试可注入 */
  now?: Date;
  /** 防重放随机串，缺省自动生成；测试可注入以获得确定性签名 */
  nonce?: string;
}

export interface Acs3SignedHeaders {
  Authorization: string;
  host: string;
  'x-acs-action': string;
  'x-acs-version': string;
  'x-acs-date': string;
  'x-acs-content-sha256': string;
  'x-acs-signature-nonce': string;
  [key: string]: string;
}

const ALGORITHM = 'ACS3-HMAC-SHA256';

/** RFC3986 编码：%7E 还原为 ~，* 编码为 %2A */
function percentEncode(s: string): string {
  return encodeURIComponent(s)
    .replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/%7E/g, '~');
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

/** 2023-10-26T10:22:32Z（秒级，无毫秒） */
export function acs3Date(now: Date): string {
  return `${now.toISOString().slice(0, 19)}Z`;
}

export function signAcs3Request(input: Acs3SignInput): Acs3SignedHeaders {
  const now = input.now ?? new Date();
  const body = input.body ?? '';
  const payloadHash = sha256Hex(body);

  const headers: Record<string, string> = {
    host: input.host,
    'x-acs-action': input.action,
    'x-acs-version': input.version,
    'x-acs-date': acs3Date(now),
    'x-acs-content-sha256': payloadHash,
    'x-acs-signature-nonce': input.nonce ?? randomBytes(16).toString('hex'),
  };
  if (body || input.contentType) {
    headers['content-type'] =
      input.contentType ?? 'application/x-www-form-urlencoded';
  }

  // 只签 host / content-type / x-acs-*
  const signable = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .filter(
      (k) => k === 'host' || k === 'content-type' || k.startsWith('x-acs-'),
    )
    .sort();
  const canonicalHeaders = signable
    .map((k) => `${k}:${String(headers[k] ?? '').trim()}\n`)
    .join('');
  const signedHeaders = signable.join(';');

  const canonicalQuery = Object.keys(input.query ?? {})
    .sort()
    .map(
      (k) =>
        `${percentEncode(k)}=${percentEncode(String((input.query ?? {})[k] ?? ''))}`,
    )
    .join('&');

  const canonicalRequest = [
    (input.method ?? 'POST').toUpperCase(),
    input.path || '/',
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = `${ALGORITHM}\n${sha256Hex(canonicalRequest)}`;
  const signature = createHmac('sha256', input.accessKeySecret)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return {
    ...headers,
    Authorization:
      `${ALGORITHM} Credential=${input.accessKeyId},` +
      `SignedHeaders=${signedHeaders},Signature=${signature}`,
    host: input.host,
    'x-acs-action': input.action,
    'x-acs-version': input.version,
    'x-acs-date': headers['x-acs-date'] ?? '',
    'x-acs-content-sha256': payloadHash,
    'x-acs-signature-nonce': headers['x-acs-signature-nonce'] ?? '',
  };
}
