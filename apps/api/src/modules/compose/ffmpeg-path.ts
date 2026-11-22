import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
/**
 * FFmpeg 路径自动探测。
 *
 * 解决用户的真实痛点：Windows 上装完 FFmpeg 还要手动加 PATH，
 * 很多人不知道，或者加了没生效导致「成片功能不可用」。
 *
 * 探测顺序：
 *  1. 环境变量 FFMPEG_PATH / FFPROBE_PATH（用户显式指定，优先级最高）
 *  2. npm 静态包 @ffmpeg-installer/ffmpeg（随项目安装，零配置）
 *  3. 系统 PATH 里的 ffmpeg
 *  4. Windows 常见安装目录
 *
 * 设计原则：**能找到就用，找不到给出可操作的错误提示**，
 * 而不是让用户面对「spawn ffmpeg ENOENT」这种天书。
 */

/** Windows 上 ffmpeg 的常见安装位置 */
const WINDOWS_COMMON_PATHS = [
  'C:\\ffmpeg\\bin',
  'C:\\Program Files\\ffmpeg\\bin',
  'C:\\Program Files (x86)\\ffmpeg\\bin',
  join(process.env['LOCALAPPDATA'] ?? '', 'Microsoft', 'WinGet', 'Packages'),
];

/**
 * 解析 npm 静态包里的二进制路径。
 *
 * 难点：编译后的代码在 `apps/api/dist/` 下，
 * 而静态包装在仓库根的 `node_modules`。
 * `createRequire(__filename)` 只能看到 dist 附近的目录，
 * 所以要用 `paths` 显式指定从根目录开始找。
 */
function fromNpmPackage(pkg: string): string | undefined {
  // __dirname 在源码运行时是 apps/api/src/modules/compose，
  // 编译后是 apps/api/dist/modules/compose。
  // 两种情况下往上 3 层都是 apps/api，
  // 而 node_modules 在 apps/api/node_modules 与根 node_modules 两处。
  const searchPaths = [
    join(__dirname, '..', '..', '..', 'node_modules'),
    join(__dirname, '..', '..', '..', '..', 'node_modules'),
    join(process.cwd(), 'node_modules'),
    join(process.cwd(), '..', 'node_modules'),
  ];

  for (const base of searchPaths) {
    try {
      const require = createRequire(join(base, 'noop.js'));
      const mod = require(pkg) as { path?: string };
      if (mod?.path && existsSync(mod.path)) return mod.path;
    } catch {
      // 这个路径下找不到，继续下一个
    }
  }
  return undefined;
}

/** 在 PATH 里查找可执行文件 */
function fromPath(binName: string): string | undefined {
  const pathEnv = process.env.PATH ?? '';
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of pathEnv.split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, binName + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Windows 常见安装目录 */
function fromCommonPaths(binName: string): string | undefined {
  for (const dir of WINDOWS_COMMON_PATHS) {
    if (!dir) continue;
    for (const ext of process.platform === 'win32' ? ['.exe', ''] : ['']) {
      const candidate = join(dir, binName + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * 探测 ffmpeg 可执行文件路径。
 * @param envKey 环境变量名（FFMPEG_PATH / FFPROBE_PATH）
 * @param npmPkg npm 静态包名
 * @param binName 可执行文件名
 */
export function resolveBinaryPath(
  envKey: string,
  npmPkg: string,
  binName: string,
): string | undefined {
  // 1. 环境变量
  const fromEnv = process.env[envKey];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  // 2. npm 静态包
  const fromPkg = fromNpmPackage(npmPkg);
  if (fromPkg) return fromPkg;

  // 3. PATH
  const fromPathResult = fromPath(binName);
  if (fromPathResult) return fromPathResult;

  // 4. 常见安装目录
  return fromCommonPaths(binName);
}

/** 探测 ffmpeg */
export function resolveFfmpegPath(): string | undefined {
  return resolveBinaryPath('FFMPEG_PATH', '@ffmpeg-installer/ffmpeg', 'ffmpeg');
}

/** 探测 ffprobe */
export function resolveFfprobePath(): string | undefined {
  return resolveBinaryPath(
    'FFPROBE_PATH',
    '@ffprobe-installer/ffprobe',
    'ffprobe',
  );
}

/** 给用户的安装指引（探测失败时展示） */
export const FFMPEG_INSTALL_GUIDE = [
  '方式一（推荐，无需配置）：在项目根目录执行 `pnpm add -D @ffmpeg-installer/ffmpeg @ffprobe-installer/ffprobe`，程序会自动使用',
  '方式二（Windows）：从 https://www.gyan.dev/ffmpeg/builds/ 下载，解压后把 bin 目录加入系统 PATH',
  '方式三（macOS）：brew install ffmpeg',
  '方式四（Linux）：apt install ffmpeg',
  '也可以在 .env 里配置 FFMPEG_PATH 与 FFPROBE_PATH 指向可执行文件',
].join('\n');
