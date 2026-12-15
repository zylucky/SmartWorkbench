import { createHash, createHmac } from 'node:crypto';

/**
 * 腾讯云 COS 请求签名（XML API，q-sign-algorithm=sha1）。
 *
 * 为什么不用我们已有的 S3 SigV4 签名：COS 的 S3 兼容端点只覆盖部分接口，
 * 且对 `x-amz-*` 头与分块上传的支持有差异；原生 XML API 签名是官方主推、
 * 所有厂商地域都稳定的路径。
 *
 * 算法（官方文档「请求签名」）：
 *   KeyTime      = start;end（Unix 秒）
 *   SignKey      = HMAC-SHA1(SecretKey, KeyTime)
 *   HttpString   = method\nuriPathname\nHttpParameters\nHttpHeaders\n
 *   StringToSign = "sha1\n" + KeyTime + "\n" + SHA1(HttpString) + "\n"
 *   Signature    = HMAC-SHA1(SignKey, StringToSign)
 *
 * 注意：HttpString 里的 uriPathname 用**未编码**的原始路径，
 * 实际请求 URL 里再编码一次（官方示例即如此）。
 */

export interface CosSignInput {
  secretId: string;
  secretKey: string;
  method: string;
  /** 原始路径，如 /shuzi/2026/11/a.mp3 */
  path: string;
  /** 参与签名的头（键会被转小写），至少含 host；建议含 content-type */
  headers: Record<string, string>;
  /** 查询参数（PUT Object 一般不需要） */
  query?: Record<string, string>;
  /** 签名有效期（秒），默认 1 小时 */
  expiresInSec?: number;
  /** 指定签名起始时间（测试用） */
  now?: Date;
}

export interface CosSignature {
  /** 直接放进 Authorization 头的完整串 */
  authorization: string;
  keyTime: string;
  signedHeaderList: string;
}

/** RFC3986 编码：COS 要求把 !'()* 也编码 */
function urlEncode(s: string): string {
  return encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha1Hex(data: string): string {
  return createHash('sha1').update(data, 'utf8').digest('hex');
}

function hmacSha1(key: string, data: string): string {
  return createHmac('sha1', key).update(data, 'utf8').digest('hex');
}

export function signCosRequest(input: CosSignInput): CosSignature {
  const start = Math.floor((input.now?.getTime() ?? Date.now()) / 1000);
  const keyTime = `${start};${start + (input.expiresInSec ?? 3600)}`;
  const { httpString, headerList, urlParamList } = buildCosHttpString(input);

  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signKey = hmacSha1(input.secretKey, keyTime);
  const signature = hmacSha1(signKey, stringToSign);

  const authorization =
    'q-sign-algorithm=sha1' +
    `&q-ak=${input.secretId}` +
    `&q-sign-time=${keyTime}` +
    `&q-key-time=${keyTime}` +
    `&q-header-list=${headerList}` +
    `&q-url-param-list=${urlParamList}` +
    `&q-signature=${signature}`;

  return { authorization, keyTime, signedHeaderList: headerList };
}

/**
 * 构造 HttpString 与两个列表 —— 供单测对照官方示例。
 * 官方「请求签名」示例一的 HttpString 经 SHA1 后应为
 * 8b2751e77f43a0995d6e9eb9477f4b685cca4172。
 */
export function buildCosHttpString(
  input: Pick<CosSignInput, 'method' | 'path' | 'headers' | 'query'>,
): { httpString: string; headerList: string; urlParamList: string } {
  // 头：键小写、值 trim；只签我们真正会发送的头
  const headerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(input.headers)) {
    headerMap.set(k.toLowerCase(), String(v).trim());
  }
  const headerKeys = [...headerMap.keys()].sort();
  const httpHeaders = headerKeys
    .map((k) => `${urlEncode(k)}=${urlEncode(headerMap.get(k) ?? '')}`)
    .join('&');
  const headerList = headerKeys.map((k) => urlEncode(k)).join(';');

  const queryMap = new Map<string, string>();
  for (const [k, v] of Object.entries(input.query ?? {})) {
    queryMap.set(k.toLowerCase(), String(v));
  }
  const queryKeys = [...queryMap.keys()].sort();
  const httpParameters = queryKeys
    .map((k) => `${urlEncode(k)}=${urlEncode(queryMap.get(k) ?? '')}`)
    .join('&');
  const urlParamList = queryKeys.map((k) => urlEncode(k)).join(';');

  const httpString =
    `${input.method.toLowerCase()}\n` +
    `${input.path}\n` +
    `${httpParameters}\n` +
    `${httpHeaders}\n`;

  return { httpString, headerList, urlParamList };
}
