import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * 凭据加密存储。
 *
 * 设计要点：
 * 1. 密钥明文只在内存中存在，永不落库、永不出网。
 * 2. AES-256-GCM，主密钥来自环境变量 PROVIDER_MASTER_KEY（base64，32 字节）。
 * 3. 每条记录独立 IV，支持同一主密钥加密多条配置。
 * 4. 对外接口永不回传明文，只回传掩码（sk-****abcd）。
 */
@Injectable()
export class SecretStore {
  private readonly masterKey: Buffer;
  /** payload -> 明文。TTL 由调用方控制（Registry 每次调用都解密，但命中缓存即返回） */
  private readonly cache = new Map<string, Record<string, string>>();

  constructor(config: ConfigService) {
    const raw = config.get<string>('PROVIDER_MASTER_KEY');
    if (!raw) {
      throw new Error('缺少 PROVIDER_MASTER_KEY 环境变量，无法启动');
    }
    this.masterKey = SecretStore.parseKey(raw);
  }

  /**
   * 用指定的主密钥构造实例。
   *
   * 给**密钥轮换脚本**用：它需要同时持有新旧两把密钥
   * （旧密钥解密、新密钥重新加密），绕开 ConfigService 才拿得到两把。
   */
  static withKey(masterKeyBase64: string): SecretStore {
    return new SecretStore({
      get: () => masterKeyBase64,
    } as unknown as ConfigService);
  }

  /** 校验并解析主密钥。长度不对时给出可直接执行的生成命令 */
  private static parseKey(raw: string): Buffer {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) {
      throw new Error(
        "PROVIDER_MASTER_KEY 必须是 base64 编码的 32 字节密钥，生成：node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
      );
    }
    return key;
  }

  /** 加密一组 secrets，输出 base64 字符串（iv + tag + 密文） */
  encrypt(secrets: Record<string, string>): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const plain = Buffer.from(JSON.stringify(secrets), 'utf8');
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = Buffer.concat([iv, tag, enc]).toString('base64');
    this.cache.set(payload, secrets);
    return payload;
  }

  /** 解密，命中内存缓存直接返回 */
  decrypt(payload: string): Record<string, string> {
    // 空密文 = 这条配置本来就没有密钥（例如免 Key 的降级源）。
    // 不能当成解密失败抛错，否则整个配置直接不可用。
    if (!payload) return {};

    const cached = this.cache.get(payload);
    if (cached) return cached;

    const buf = Buffer.from(payload, 'base64');
    if (buf.length < 28) {
      throw new Error('密文格式非法');
    }
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(enc), decipher.final()]);
      const out = JSON.parse(plain.toString('utf8')) as Record<string, string>;
      this.cache.set(payload, out);
      return out;
    } catch (e) {
      // GCM 认证失败时 Node 抛的是 "Unsupported state or unable to authenticate data"，
      // 用户看到这句话完全不知道发生了什么。绝大多数情况是主密钥换了但没重新配密钥。
      const raw = e instanceof Error ? e.message : String(e);
      throw new Error(
        `凭据解密失败：主密钥与密文不匹配。` +
          `常见原因是轮换过 PROVIDER_MASTER_KEY，需要在「服务配置」里重新填写该服务商的密钥。` +
          `（原始错误：${raw}）`,
      );
    }
  }

  /** 掩码：sk-abcd****wxyz */
  static mask(value: string): string {
    if (!value) return '';
    if (value.length <= 8) return '****';
    return `${value.slice(0, 4)}****${value.slice(-4)}`;
  }
}
