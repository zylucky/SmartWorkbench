import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildCosHttpString,
  signCosRequest,
} from '../src/modules/storage/cos-sign';

/**
 * 腾讯云 COS 请求签名。
 *
 * 用官方「请求签名」示例一（上传对象）的中间量做向量：
 * 文档给出了 HttpString 经 SHA1 后的值，这个值与 SecretKey 无关，
 * 正好锁住我们的头/参编码与排序逻辑。
 */
const official = {
  method: 'PUT',
  path: '/exampleobject(腾讯云)',
  headers: {
    'content-length': '13',
    'content-md5': 'mQ/fVh815F3k6TAUm8m0eg==',
    'content-type': 'text/plain',
    date: 'Thu, 16 May 2019 06:45:51 GMT',
    host: 'examplebucket-1250000000.cos.ap-beijing.myqcloud.com',
    'x-cos-acl': 'private',
    'x-cos-grant-read': 'uin="100000000011"',
  },
};

describe('buildCosHttpString', () => {
  it('HttpString 的 SHA1 与官方示例一致', () => {
    const { httpString, headerList } = buildCosHttpString(official);
    expect(headerList).toBe(
      'content-length;content-md5;content-type;date;host;x-cos-acl;x-cos-grant-read',
    );
    expect(createHash('sha1').update(httpString, 'utf8').digest('hex')).toBe(
      '8b2751e77f43a0995d6e9eb9477f4b685cca4172',
    );
  });

  it('query 参与签名时按字典序拼接', () => {
    const { httpString, urlParamList } = buildCosHttpString({
      method: 'GET',
      path: '/exampleobject',
      headers: { host: 'examplebucket-1250000000.cos.ap-beijing.myqcloud.com' },
      query: { 'response-content-type': 'application/octet-stream', acl: '' },
    });
    expect(urlParamList).toBe('acl;response-content-type');
    expect(httpString).toContain(
      'acl=&response-content-type=application%2Foctet-stream',
    );
  });
});

describe('signCosRequest', () => {
  const base = {
    secretId: 'AKIDQjz3ltompVjBni5LitkWHFlFpwkn9U5q',
    secretKey: 'BQYIM75p8x0iWVFSIgqEKwFprpRSVHlz',
    method: 'PUT',
    path: '/shuzi/2026/11/a.mp3',
    headers: {
      host: 'demo-1250000000.cos.ap-guangzhou.myqcloud.com',
      'content-type': 'audio/mpeg',
      'x-cos-acl': 'public-read',
    },
    now: new Date('2026-11-25T09:30:00.000Z'),
    expiresInSec: 3600,
  };

  it('Authorization 结构符合 COS 规范', () => {
    const s = signCosRequest(base);
    expect(s.authorization).toMatch(
      /^q-sign-algorithm=sha1&q-ak=[^&]+&q-sign-time=\d+;\d+&q-key-time=\d+;\d+&q-header-list=content-type;host;x-cos-acl&q-url-param-list=&q-signature=[0-9a-f]{40}$/,
    );
    expect(s.keyTime).toBe('1795599000;1795602600');
  });

  it('同一输入稳定，换 SK 或加签头都会变', () => {
    const a = signCosRequest(base);
    const b = signCosRequest(base);
    const c = signCosRequest({ ...base, secretKey: 'other' });
    const d = signCosRequest({
      ...base,
      headers: { ...base.headers, 'x-cos-acl': 'private' },
    });
    expect(a.authorization).toBe(b.authorization);
    expect(a.authorization).not.toBe(c.authorization);
    expect(a.authorization).not.toBe(d.authorization);
  });
});
