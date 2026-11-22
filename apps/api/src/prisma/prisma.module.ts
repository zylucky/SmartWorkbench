import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaService } from './prisma.service';

/**
 * Prisma 全局模块。
 * 全局可用，业务模块无需重复 import。
 *
 * 导入 ConfigModule 是因为 PrismaService 构造时需要读 DB_REQUIRED
 * 来决定「数据库连不上是否阻断启动」。
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
