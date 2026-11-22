import { describe, expect, it } from 'vitest';
import { PasswordService } from '../src/modules/auth/password.service';

/**
 * 密码哈希。
 *
 * 重点验证三件事：
 * 1. 同一密码两次哈希结果不同（盐随机）
 * 2. 校验对/错密码的结果正确
 * 3. 脏数据不会抛异常（登录接口不能被一条坏记录打成 500）
 */
describe('PasswordService', () => {
  const svc = new PasswordService();

  it('哈希带算法参数与随机盐', async () => {
    const a = await svc.hash('Shuzi@Dev2026');
    const b = await svc.hash('Shuzi@Dev2026');

    expect(a).toMatch(/^scrypt\$\d+\$\d+\$\d+\$/);
    expect(a).not.toBe(b);
    expect(a.split('$')).toHaveLength(6);
  });

  it('正确密码通过，错误密码不通过', async () => {
    const stored = await svc.hash('CorrectHorseBattery');
    await expect(svc.verify('CorrectHorseBattery', stored)).resolves.toBe(true);
    await expect(svc.verify('correcthorsebattery', stored)).resolves.toBe(
      false,
    );
  });

  it('格式损坏的哈希返回 false 而不是抛错', async () => {
    await expect(svc.verify('x', '')).resolves.toBe(false);
    await expect(svc.verify('x', 'bcrypt$abc')).resolves.toBe(false);
    await expect(svc.verify('x', 'scrypt$0$0$0$$')).resolves.toBe(false);
    await expect(svc.verify('x', 'scrypt$32768$8$1$aaaa')).resolves.toBe(false);
  });

  it('参数低于当前强度时需要 rehash', async () => {
    const current = await svc.hash('whatever-value');
    expect(svc.needsRehash(current)).toBe(false);
    expect(svc.needsRehash('scrypt$16384$8$1$c2FsdA==$aGFzaA==')).toBe(true);
    expect(svc.needsRehash('garbage')).toBe(true);
  });

  it('生成的随机密码长度正确且不含易混淆字符', () => {
    const pwd = svc.generate(16);
    expect(pwd).toHaveLength(16);
    expect(pwd).not.toMatch(/[0O1lI]/);
  });
});
