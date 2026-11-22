import { Controller, Get, Query } from '@nestjs/common';
import { AuditService } from './audit.service';
import { RequirePermission } from '../auth/auth.decorators';

/**
 * 操作日志查询。
 *
 * 只读接口，不提供删除 —— 审计日志可删就失去了审计意义。
 * 需要清理时走数据库运维，保留操作痕迹。
 */
@Controller('api/v1/audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('system:audit')
  list(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('action') action?: string,
    @Query('actor') actor?: string,
  ) {
    const p = Math.max(1, Number(page) || 1);
    // 单页上限 200，避免一次拉全表
    const size = Math.min(200, Math.max(1, Number(pageSize) || 20));
    return this.audit.list({
      page: p,
      pageSize: size,
      action: action?.trim() || undefined,
      actor: actor?.trim() || undefined,
    });
  }
}
