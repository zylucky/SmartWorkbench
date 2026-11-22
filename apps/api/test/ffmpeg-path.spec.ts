import {
  accessSync,
  chmodSync,
  constants,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveBinaryPath } from '../src/modules/compose/ffmpeg-path';

/**
 * FFmpeg 路径探测的回归测试。
 *
 * 重点覆盖一个真实踩过的坑：
 * `@ffprobe-installer/ffprobe` 的二进制是 postinstall 脚本解压出来的，
 * 执行位由脚本加上。而 `pnpm deploy --prod` 只拷文件、不跑生命周期脚本，
 * 容器里的 ffprobe 权限是 644 —— 文件在，spawn 直接 EACCES。
 *
 * 探测逻辑如果只查「存在」，就会一路放行到真正执行时才崩。
 */
describe('resolveBinaryPath', () => {
  const cleanup: string[] = [];

  afterEach(() => {
    for (const f of cleanup.splice(0)) {
      try {
        chmodSync(f, 0o755);
      } catch {
        /* 忽略 */
      }
    }
    delete process.env['TEST_FFMPEG_PATH'];
  });

  function makeBinary(mode: number): string {
    const dir = mkdtempSync(join(tmpdir(), 'shuzi-ffmpeg-test-'));
    const file = join(dir, 'ffmpeg');
    writeFileSync(file, '#!/bin/sh\necho fake\n');
    chmodSync(file, mode);
    cleanup.push(file);
    return file;
  }

  it('环境变量指定的文件不存在时返回 undefined', () => {
    process.env['TEST_FFMPEG_PATH'] = join(tmpdir(), 'definitely-not-here');
    expect(
      resolveBinaryPath('TEST_FFMPEG_PATH', 'no-such-package-xyz', 'ffmpeg'),
    ).toBeUndefined();
  });

  it('空的环境变量值会被忽略（当作未指定）', () => {
    process.env['TEST_FFMPEG_PATH'] = '';
    expect(
      resolveBinaryPath('TEST_FFMPEG_PATH', 'no-such-package-xyz', 'ffmpeg'),
    ).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    '文件存在但没有执行位时，自动补上并返回该路径',
    () => {
      const file = makeBinary(0o644);
      // 补位前确实不可执行
      expect(() => accessSync(file, constants.X_OK)).toThrow();

      process.env['TEST_FFMPEG_PATH'] = file;
      const resolved = resolveBinaryPath(
        'TEST_FFMPEG_PATH',
        'no-such-package-xyz',
        'ffmpeg',
      );

      expect(resolved).toBe(file);
      // 补位后可以执行了
      expect(() => accessSync(file, constants.X_OK)).not.toThrow();
    },
  );

  it.skipIf(process.platform === 'win32')(
    '已有执行位的文件正常返回，不会被改动',
    () => {
      const file = makeBinary(0o755);
      process.env['TEST_FFMPEG_PATH'] = file;
      expect(
        resolveBinaryPath('TEST_FFMPEG_PATH', 'no-such-package-xyz', 'ffmpeg'),
      ).toBe(file);
    },
  );
});
