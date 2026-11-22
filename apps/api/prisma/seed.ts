/**
 * 数据库种子数据。
 *
 * 写入内容：
 * 1. 默认能力路由链（按优先级串联，为后续配 key 预留）
 * 2. 赛道词表留痕（本地维护，不入库也可，这里存一份便于分析）
 *
 * 用法：pnpm db:seed
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * 默认路由链。
 * 注意：这里只写「优先级意图」，实际的 config id 在配置页保存配置后自动填充。
 * 所以这里存的是空链，由配置页的「能力路由链」编辑器维护。
 */
const DEFAULT_ROUTES = [
  { capability: 'hotspot.ranking', chain: [], failoverEnabled: true },
  { capability: 'hotspot.works', chain: [], failoverEnabled: true },
  { capability: 'content.extract', chain: [], failoverEnabled: true },
  { capability: 'content.rewrite', chain: [], failoverEnabled: true },
  { capability: 'llm.chat', chain: [], failoverEnabled: true },
  { capability: 'tts.synthesize', chain: [], failoverEnabled: true },
  { capability: 'asr.transcribe', chain: [], failoverEnabled: true },
  { capability: 'video.generate', chain: [], failoverEnabled: true },
  { capability: 'video.compose', chain: [], failoverEnabled: true },
  { capability: 'publish.video', chain: [], failoverEnabled: true },
  { capability: 'storage.upload', chain: [], failoverEnabled: true },
];

async function main(): Promise<void> {
  console.log('开始写入种子数据…');

  for (const route of DEFAULT_ROUTES) {
    await prisma.capabilityRoute.upsert({
      where: { capability: route.capability },
      create: route,
      update: { failoverEnabled: route.failoverEnabled },
    });
  }
  console.log(`✓ 能力路由 ${DEFAULT_ROUTES.length} 条`);

  const providerCount = await prisma.providerConfig.count();
  console.log(`· 当前服务配置 ${providerCount} 条（请在「服务配置」页面添加）`);

  console.log('种子数据写入完成');
}

main()
  .catch((e) => {
    console.error('种子写入失败：', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
