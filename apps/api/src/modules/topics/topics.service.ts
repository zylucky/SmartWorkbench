import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  CreateTopicRequest,
  Topic,
  TopicSource,
  TopicStatus,
  UpdateTopicRequest,
} from '@shuzi/contracts';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 选题池。
 *
 * ## 为什么不复用 `contents` 表
 *
 * `contents` 是上游作品的**缓存** —— 会被刷新、覆盖、清理。
 * 选题是用户自己的**产出**：带状态流转、可能改过文案、不能丢。
 * 混在一张表最典型的翻车场景是「刷新热点把用户收藏冲掉了」。
 *
 * ## 降级
 *
 * 数据库不可用时写操作抛错（明确告诉用户要起库），
 * 读操作返回空列表（页面还能打开，不是白屏）。
 */
@Injectable()
export class TopicsService {
  constructor(private readonly prisma: PrismaService) {}

  /** 新增选题 */
  async create(req: CreateTopicRequest): Promise<Topic> {
    const row = await this.prisma.guarded(() =>
      this.prisma.topic.create({
        data: {
          userId: 'demo',
          title: req.title,
          source: req.source,
          sourceTitle: req.sourceTitle,
          sourceUrl: req.sourceUrl,
          platform: req.platform,
          track: req.track,
          script: req.script,
          tags: req.tags,
          status: req.status,
        },
      }),
    );
    return toTopic(row);
  }

  /** 列表：按状态筛选 + 关键词模糊匹配标题/文案 */
  async list(query: {
    status?: string;
    keyword?: string;
    page: number;
    pageSize: number;
  }): Promise<{
    items: Topic[];
    pagination: { page: number; pageSize: number; total: number };
  }> {
    if (!this.prisma.isConnected) {
      return {
        items: [],
        pagination: { page: query.page, pageSize: query.pageSize, total: 0 },
      };
    }

    const where: Prisma.TopicWhereInput = { userId: 'demo' };
    if (query.status && query.status !== 'all') {
      where.status = query.status;
    }
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      // Postgres 的 contains 默认区分大小写，用 mode: 'insensitive' 更适合中文混排场景
      where.OR = [
        { title: { contains: kw, mode: 'insensitive' } },
        { script: { contains: kw, mode: 'insensitive' } },
        { sourceTitle: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.topic.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.topic.count({ where }),
    ]);

    return {
      items: rows.map(toTopic),
      pagination: { page: query.page, pageSize: query.pageSize, total },
    };
  }

  /** 更新（状态流转、改文案、改标签都走这里） */
  async update(id: string, req: UpdateTopicRequest): Promise<Topic> {
    const existing = await this.prisma.guarded(() =>
      this.prisma.topic.findUnique({ where: { id } }),
    );
    if (!existing) {
      throw new NotFoundException(`选题 ${id} 不存在`);
    }

    const row = await this.prisma.guarded(() =>
      this.prisma.topic.update({
        where: { id },
        data: {
          ...(req.title !== undefined ? { title: req.title } : {}),
          ...(req.script !== undefined ? { script: req.script } : {}),
          ...(req.tags !== undefined ? { tags: req.tags } : {}),
          ...(req.status !== undefined ? { status: req.status } : {}),
          ...(req.track !== undefined ? { track: req.track } : {}),
          ...(req.platform !== undefined ? { platform: req.platform } : {}),
        },
      }),
    );
    return toTopic(row);
  }

  /** 删除 */
  async remove(id: string): Promise<{ ok: boolean }> {
    try {
      await this.prisma.guarded(() =>
        this.prisma.topic.delete({ where: { id } }),
      );
      return { ok: true };
    } catch {
      // Prisma 删不存在的记录会抛 P2025，这里转成 404 语义
      throw new NotFoundException(`选题 ${id} 不存在`);
    }
  }
}

/* ────────────────────────── 映射 ────────────────────────── */

function toTopic(row: {
  id: string;
  title: string;
  source: string;
  sourceTitle: string | null;
  sourceUrl: string | null;
  platform: string | null;
  track: string | null;
  script: string | null;
  tags: string[];
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): Topic {
  return {
    id: row.id,
    title: row.title,
    // 数据库里存的是字符串，读出来收敛到枚举（脏数据兜底成 manual）
    source: (['hotspot', 'manual', 'generation'] as const).includes(
      row.source as TopicSource,
    )
      ? (row.source as TopicSource)
      : 'manual',
    sourceTitle: row.sourceTitle ?? undefined,
    sourceUrl: row.sourceUrl ?? undefined,
    platform: row.platform ?? undefined,
    track: row.track ?? undefined,
    script: row.script ?? undefined,
    tags: row.tags ?? [],
    status: (['draft', 'ready', 'used', 'archived'] as const).includes(
      row.status as TopicStatus,
    )
      ? (row.status as TopicStatus)
      : 'draft',
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
