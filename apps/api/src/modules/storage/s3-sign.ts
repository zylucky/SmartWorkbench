import { createHash, createHmac } from 'node:crypto';

/**
 * S3 兼容协议的 SigV4 签名（PUT 上传用）。
 *
 * 为什么用 S3 协议而不是各家的原生 SDK：
 *   - 火山 TOS、阿里 OSS 都提供 S3 兼容端点，MinIO / R2 / B2 也是同一套
 *   - 一套实现覆盖全部，用户只改 endpoint / region / bucket
 *   - 不引入额外 SDK 依赖（只需 node:crypto）
 */

export interface S3SignInput {
  accessKey: string;
  secretKey: string;
  region: string;
  service?: string;
  method: string;
  host: string;
  /** 已编码的路径，如 /bucket/a/b.mp3 */
  path: string;
  query?: Record<string, string>;
  /** 参与签名的请求头（小写键），必须包含 host 与 x-amz-* 相关项 */
  headers: Record<string, string>;
  payloadHash: string;
  now?: Date;
}

export interface S3SignedHeaders {
  /** 必有的几个头单独声明，避免 noUncheckedIndexedAccess 下退化成可选 */
  Authorization: string;
  host: string;
  'x-amz-date': string;
  'x-amz-content-sha256': string;
  [key: string]: string;
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 20261125T093000Z */
function amzDate(now: Date): string {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

export function signS3Request(input: S3SignInput): S3SignedHeaders {
  const service = input.service ?? 's3';
  const stamp = amzDate(input.now ?? new Date());
  const shortDate = stamp.slice(0, 8);
  const scope = `${shortDate}/${input.region}/${service}/aws4_request`;

  const headers: Record<string, string> = {
    ...input.headers,
    host: input.host,
    'x-amz-date': stamp,
    'x-amz-content-sha256': input.payloadHash,
  };

  // 签名头：键小写、值去首尾空白，按字典序排序
  const sortedKeys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  const canonicalHeaders = sortedKeys
    .map(
      (k) =>
        `${k}:${String(headers[k] ?? headers[k.toLowerCase()] ?? '').trim()}\n`,
    )
    .join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalQuery = Object.keys(input.query ?? {})
    .sort()
    .map(
      (k) =>
        `${encodeURIComponent(k)}=${encodeURIComponent((input.query ?? {})[k] ?? '')}`,
    )
    .join('&');

  const canonicalRequest = [
    input.method.toUpperCase(),
    input.path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    stamp,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${input.secretKey}`, shortDate);
  const kRegion = hmac(kDate, input.region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning)
    .update(stringToSign)
    .digest('hex');

  const extra: Record<string, string> = { ...input.headers };
  delete extra.host;
  delete extra['x-amz-date'];
  delete extra['x-amz-content-sha256'];

  return {
    ...extra,
    host: input.host,
    'x-amz-date': stamp,
    'x-amz-content-sha256': input.payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
