import { Injectable } from '@nestjs/common';
import {
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

/**
 * 密码哈希服务。
 *
 * 选 scrypt 而不是 bcrypt/argon2：
 * 1. node:crypto 内置，零原生依赖 —— 不会在 Docker alpine 里编译失败，
 *    也不会像 bcrypt 那样因 prebuild 缺失导致 pnpm install 卡住；
 * 2. 内存硬（N=32768 约 32MB/次），抗 GPU 爆破能力足够管理端使用；
 * 3. 参数与盐都写在哈希串里，将来换算法（如 argon2id）可以按用户逐步升级。
 *
 * 存储格式：scrypt$N$r$p$saltBase64$hashBase64
 */
@Injectable()
export class PasswordService {
  private readonly N = 32768;
  private readonly r = 8;
  private readonly p = 1;
  private readonly keyLen = 64;
  /** 显式给出 maxmem，默认 32MB 在 N=32768 时正好卡边界会报错 */
  private readonly maxmem = 128 * 1024 * 1024;

  async hash(plain: string): Promise<string> {
    const salt = randomBytes(16);
    const derived = await scrypt(plain, salt, this.keyLen, {
      N: this.N,
      r: this.r,
      p: this.p,
      maxmem: this.maxmem,
    });
    return [
      'scrypt',
      this.N,
      this.r,
      this.p,
      salt.toString('base64'),
      derived.toString('base64'),
    ].join('$');
  }

  /**
   * 校验密码。
   *
   * 任何异常（格式不对、参数损坏）都返回 false，不抛错 ——
   * 否则一个脏的 passwordHash 会把登录接口打成 500，
   * 日志里还会留下「密码比对异常」的误导信息。
   */
  async verify(plain: string, stored: string): Promise<boolean> {
    try {
      const parts = stored.split('$');
      if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

      const N = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const saltPart = parts[4];
      const hashPart = parts[5];
      if (!saltPart || !hashPart) return false;
      const salt = Buffer.from(saltPart, 'base64');
      const expected = Buffer.from(hashPart, 'base64');
      if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) {
        return false;
      }

      const derived = await scrypt(plain, salt, expected.length, {
        N,
        r,
        p,
        maxmem: this.maxmem,
      });
      if (derived.length !== expected.length) return false;
      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  /** 参数是否已过期（将来提升 N 时可让用户登录时无感升级） */
  needsRehash(stored: string): boolean {
    const parts = stored.split('$');
    if (parts.length !== 6) return true;
    return (
      parts[0] !== 'scrypt' ||
      Number(parts[1]) < this.N ||
      Number(parts[2]) < this.r
    );
  }

  /** 生成随机初始密码（超管初始化、重置密码时用） */
  generate(length = 16): string {
    // 去掉容易混淆的 0/O/1/l/I
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const bytes = randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += alphabet[(bytes[i] ?? 0) % alphabet.length];
    }
    return out;
  }
}
