/**
 * 主密钥轮换脚本（S6）。
 *
 * ## 为什么要轮换
 *
 * `PROVIDER_MASTER_KEY` 是所有服务商凭据的加密根。它一旦泄露
 * （比如误提交到仓库、在聊天里贴过、离职同事手里有），
 * 数据库里所有 API Key 都等于明文。轮换就是把这个根换掉。
 *
 * ## 用法
 *
 * ```bash
 * # 1. 生成新密钥
 * NEW=$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
 *
 * # 2. 先干跑一遍，确认所有配置都能用旧密钥解开
 * node apps/api/dist/scripts/rotate-key.js --old-key "$OLD" --new-key "$NEW" --dry-run
 *
 * # 3. 确认无误后真跑
 * node apps/api/dist/scripts/rotate-key.js --old-key "$OLD" --new-key "$NEW"
 *
 * # 4. 把新密钥写进 .env 的 PROVIDER_MASTER_KEY，重启服务
 * ```
 *
 * ## 安全设计：先全量解密，再事务写入
 *
 * 如果边解密边写库，中途有一条失败（比如某条密文损坏），
 * 就会出现「一部分用新密钥、一部分用旧密钥」的状态 ——
 * 那时无论用哪把密钥启动，都有一半配置解不开，等于生产事故。
 *
 * 所以流程是：
 *   阶段 1：把所有配置用旧密钥解到内存，任何一条失败就整体中止，**不写库**
 *   阶段 2：全部成功后，在一个事务里统一写入
 *
 * 这样要么全换，要么一个字节都没动。
 */

import { PrismaClient } from '@prisma/client';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SecretStore } from '../providers/secret.store';

interface Args {
  oldKey?: string;
  newKey?: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--old-key') args.oldKey = argv[++i];
    else if (a === '--new-key') args.newKey = argv[++i];
  }
  return args;
}

/** 从当前目录向上找 .env（最多 5 层） */
function findEnvFile(): string | undefined {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  const envFile = findEnvFile();
  if (envFile) process.loadEnvFile(envFile);

  const oldKey = args.oldKey ?? process.env['OLD_PROVIDER_MASTER_KEY'];
  const newKey = args.newKey ?? process.env['NEW_PROVIDER_MASTER_KEY'];

  if (!oldKey || !newKey) {
    console.error(
      '缺少密钥。用法：\n' +
        '  node apps/api/dist/scripts/rotate-key.js --old-key <旧密钥> --new-key <新密钥> [--dry-run]\n' +
        '也可以用环境变量 OLD_PROVIDER_MASTER_KEY / NEW_PROVIDER_MASTER_KEY 传入。',
    );
    process.exit(1);
  }
  if (oldKey === newKey) {
    console.error('新旧密钥相同，无需轮换。');
    process.exit(1);
  }

  // 构造两个 Store：旧密钥解密、新密钥加密
  let oldStore: SecretStore;
  let newStore: SecretStore;
  try {
    oldStore = SecretStore.withKey(oldKey);
    newStore = SecretStore.withKey(newKey);
  } catch (e) {
    console.error(`密钥格式错误：${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const configs = await prisma.providerConfig.findMany();
    console.log(
      `共 ${configs.length} 条服务配置${args.dryRun ? '（干跑模式）' : ''}\n`,
    );

    // ── 阶段 1：全量解密到内存，失败即中止 ──
    const pending: Array<{ id: string; name: string; encrypted: string }> = [];
    const errors: Array<{ id: string; name: string; reason: string }> = [];
    let skipped = 0;

    for (const c of configs) {
      // 空密文 = 这条配置本来就没有密钥（免 Key 的服务商），不需要轮换
      if (!c.encryptedSecrets) {
        skipped++;
        continue;
      }
      try {
        const plain = oldStore.decrypt(c.encryptedSecrets);
        pending.push({
          id: c.id,
          name: c.name,
          encrypted: newStore.encrypt(plain),
        });
      } catch (e) {
        errors.push({
          id: c.id,
          name: c.name,
          reason: e instanceof Error ? e.message : String(e),
        });
      }
    }

    if (errors.length > 0) {
      console.error(
        `✗ ${errors.length} 条配置用旧密钥解不开，已中止（数据库未做任何修改）：`,
      );
      for (const e of errors) {
        console.error(`    ${e.id} (${e.name}): ${e.reason}`);
      }
      console.error(
        '\n常见原因：旧密钥不对，或该条密文是在更早的另一把密钥下加密的。\n' +
          '排查清楚再重跑 —— 强行跳过会让那条配置永久不可用。',
      );
      process.exitCode = 1;
      return;
    }

    console.log(`✓ ${pending.length} 条可轮换，${skipped} 条无密钥（跳过）`);

    if (args.dryRun) {
      console.log('\n干跑完成：所有密文都能用旧密钥解开，且新密钥可正常加密。');
      console.log('去掉 --dry-run 重跑即可真正写入。');
      return;
    }

    // ── 阶段 2：事务写入，要么全成要么全不动 ──
    await prisma.$transaction(
      pending.map((p) =>
        prisma.providerConfig.update({
          where: { id: p.id },
          data: { encryptedSecrets: p.encrypted },
        }),
      ),
    );

    console.log(`\n✓ 已用新密钥重新加密 ${pending.length} 条配置`);

    // 自检：用新密钥解一遍，确认真的写对了
    const verify = await prisma.providerConfig.findMany();
    let bad = 0;
    for (const c of verify) {
      if (!c.encryptedSecrets) continue;
      try {
        newStore.decrypt(c.encryptedSecrets);
      } catch {
        bad++;
        console.error(`    自检失败：${c.id} (${c.name}) 用新密钥解不开`);
      }
    }
    if (bad > 0) {
      console.error(
        `\n✗ 有 ${bad} 条自检未通过。**不要**重启服务，先用旧密钥回滚排查。`,
      );
      process.exitCode = 1;
      return;
    }

    console.log('✓ 自检通过：所有配置都能用新密钥解开');
    console.log(
      '\n下一步（重要）：\n' +
        '  1. 把新密钥写进 .env 的 PROVIDER_MASTER_KEY\n' +
        '  2. 重启后端服务\n' +
        '  3. 在「服务配置」页逐个点「连通性测试」，确认都能通\n' +
        '  4. 旧密钥从所有备份/脚本/笔记里清掉',
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main();
