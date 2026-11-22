import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request, Response } from 'express';

/**
 * 链路追踪：为每个请求生成 requestId，贯穿日志、审计与上游调用。
 * 前端在响应头 X-Request-Id 里拿到，便于报障时对齐日志。
 */
@Injectable()
export class TraceInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { requestId?: string }>();
    const res = http.getResponse<Response>();

    const requestId = req.headers['x-request-id']?.toString() || randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startedAt = Date.now();
    return next.handle().pipe(
      tap({
        finalize: () => {
          const ms = Date.now() - startedAt;
          const status = res.statusCode;
          const level =
            status >= 500 ? 'error' : status >= 400 ? 'warn' : 'log';
          const fn =
            level === 'error'
              ? console.error
              : level === 'warn'
                ? console.warn
                : console.log;
          fn(
            `[${requestId}] ${req.method} ${req.originalUrl} ${status} ${ms}ms`,
          );
        },
      }),
    );
  }
}
