#!/usr/bin/env node
/**
 * 仓库 Git 配置初始化。
 *
 * 由 `pnpm install` 的 prepare 钩子自动执行（见根 package.json）。
 * 目的：让新人 clone 下来跑一次 `pnpm install`，双远端同步与提交钩子就都就绪，
 * 不用去问「remote 怎么配的」「hook 为什么没跑」。
 *
 * 做四件事：
 * 1. 指向 husky 钩子目录（否则 pre-commit / pre-push 根本不执行）
 * 2. 注册 `git sync` 别名 —— 一次推两个远端
 * 3. 给两个 remote 配 push refspec
 * 4. 探测本地代理端口，给 GitHub 远端配上（国内直连 GitHub 经常超时）
 *
 * 幂等：重复执行不会重复堆配置。
 */
import { execFileSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';

const REMOTES = ['origin', 'github'];

/** 常见的本地代理端口（Clash / Mihomo / v2rayN 等） */
const PROXY_PORTS = [7897, 7890, 10809, 10808, 1080, 8888, 20171, 33210];

function git(args, { silent = false } = {}) {
  try {
    return execFileSync('git', args, {
      stdio: silent ? 'pipe' : 'inherit',
      encoding: 'utf8',
    });
  } catch {
    return '';
  }
}

function remoteExists(name) {
  return git(['remote', 'get-url', name], { silent: true }).trim() !== '';
}

/** 探测本地是否有代理端口在监听 */
function detectProxyPort() {
  return new Promise((resolve) => {
    let index = 0;
    const tryNext = () => {
      if (index >= PROXY_PORTS.length) return resolve(null);
      const port = PROXY_PORTS[index++];
      const socket = createConnection({ host: '127.0.0.1', port });
      const done = (found) => {
        socket.destroy();
        if (found) resolve(port);
        else tryNext();
      };
      socket.setTimeout(600);
      socket.on('connect', () => done(true));
      socket.on('timeout', () => done(false));
      socket.on('error', () => done(false));
    };
    tryNext();
  });
}

async function main() {
  if (!existsSync('.git')) {
    console.log('[setup-git] 不是 Git 仓库，跳过');
    return;
  }

  // 1. husky 钩子目录
  git(['config', 'core.hooksPath', '.husky']);
  console.log('[setup-git] core.hooksPath = .husky');

  // 2. 双远端同步别名
  git([
    'config',
    'alias.sync',
    '!f() { git push origin main && git push github main; }; f',
  ]);
  console.log('[setup-git] 别名 git sync = 一次推到 Gitee + GitHub');

  // 3. push refspec（让 matching 模式能把分支推到每个远端）
  for (const r of REMOTES) {
    if (!remoteExists(r)) continue;
    git(['config', '--replace-all', `remote.${r}.push`, 'refs/heads/*:refs/heads/*']);
  }
  git(['config', 'push.default', 'matching']);
  console.log('[setup-git] push.default = matching（配合两端 refspec）');

  // 4. HTTP 稳定性参数
  //    直连 GitHub 时 schannel 经常 "server closed abruptly"，
  //    关掉 HTTP/2 + 放宽低速超时能显著提高成功率（实测重试即成功）。
  git(['config', 'http.version', 'HTTP/1.1']);
  git(['config', 'http.lowSpeedLimit', '0']);
  git(['config', 'http.lowSpeedTime', '999']);
  git(['config', 'http.postBuffer', '524288000']);

  // 5. GitHub 代理探测（仅在探测到时配置）
  //    国内直连 GitHub 不稳，有代理时走代理更稳；
  //    代理端口探测不到时**不要**配 —— 配了反而每次都立刻失败。
  const port = await detectProxyPort();
  if (port && remoteExists('github')) {
    git(['config', 'remote.github.proxy', `http://127.0.0.1:${port}`]);
    console.log(`[setup-git] 检测到本地代理 ${port}，已给 github 远端配置`);
  } else if (remoteExists('github')) {
    git(['config', '--unset', 'remote.github.proxy']);
    console.log('[setup-git] 未检测到本地代理，GitHub 走直连（失败时开代理再跑一次本脚本）');
  }
}

main().catch((e) => {
  console.log('[setup-git] 跳过：', e.message);
});
