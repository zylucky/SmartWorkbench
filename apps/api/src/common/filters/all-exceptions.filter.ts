import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProviderError } from '@shuzi/contracts';
import type { ApiError, ProviderErrorCode } from '@shuzi/contracts';

/**
 * 统一异常过滤器。
 *
 * 目标：前端只需按 `code` 分支，不解析文案、不区分异常类型。
 * 上游 401 → AUTH_FAILED、402 → QUOTA_EXHAUSTED、429 → RATE_LIMITED、5xx → UPSTREAM_ERROR。
 *
 * 注意：生产环境不返回 `detail`，避免泄漏上游响应体（含对方的内部信息）。
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const { code, message, status, detail } = this.normalize(exception);
    const requestId = (req as Request & { requestId?: string }).requestId;

    if (status >= 500) {
      this.logger.error(
        `${req.method} ${req.url} → ${status} ${code}: ${message}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(
        `${req.method} ${req.url} → ${status} ${code}: ${message}`,
      );
    }

    const body: ApiError = {
      code,
      message,
      ...(detail !== undefined && process.env.NODE_ENV !== 'production'
        ? { detail }
        : {}),
      ...(requestId ? { requestId } : {}),
    };

    res.status(status).json(body);
  }

  private normalize(exception: unknown): {
    code: ProviderErrorCode;
    message: string;
    status: number;
    detail?: unknown;
  } {
    if (exception instanceof ProviderError) {
      return {
        code: exception.code,
        message: exception.message,
        status: this.statusOf(exception.code),
        detail: exception.upstreamDetail,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const msg =
        typeof payload === 'string'
          ? payload
          : ((payload as { message?: string | string[] })?.message ??
            exception.message);
      return {
        code: this.codeOfStatus(status),
        message: Array.isArray(msg) ? msg.join('; ') : msg,
        status,
      };
    }

    // Zod 校验管道抛出的参数错误 → INVALID_ARGUMENT（400）
    if (
      exception instanceof Error &&
      /参数校验失败|Invalid input|Invalid string|expected .*, received/.test(
        exception.message,
      )
    ) {
      return {
        code: 'INVALID_ARGUMENT',
        message: exception.message,
        status: HttpStatus.BAD_REQUEST,
        detail: exception.stack,
      };
    }

    if (exception instanceof Error) {
      return {
        code: 'UNKNOWN',
        message: humanizeRuntimeError(exception) || '服务内部错误',
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        detail: exception.stack,
      };
    }

    return {
      code: 'UNKNOWN',
      message: '服务内部错误',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
    };
  }

  /** 错误码 → HTTP 状态码 */
  private statusOf(code: ProviderErrorCode): number {
    switch (code) {
      case 'CONFIG_MISSING':
        return HttpStatus.PRECONDITION_FAILED;
      case 'AUTH_FAILED':
        /**
         * 注意：这里**不能**用 401。
         * 401 现在专指「登录态失效」，前端收到就跳登录页；
         * 上游服务商 Key 无效属于业务错误，用 422 区分开，
         * 否则用户会莫名其妙被踢出工作台。
         */
        return HttpStatus.UNPROCESSABLE_ENTITY;
      case 'UNAUTHENTICATED':
        return HttpStatus.UNAUTHORIZED;
      case 'FORBIDDEN':
        return HttpStatus.FORBIDDEN;
      case 'QUOTA_EXHAUSTED':
        return HttpStatus.PAYMENT_REQUIRED;
      case 'RATE_LIMITED':
        return HttpStatus.TOO_MANY_REQUESTS;
      case 'TIMEOUT':
        return HttpStatus.GATEWAY_TIMEOUT;
      case 'INVALID_ARGUMENT':
        return HttpStatus.BAD_REQUEST;
      case 'NOT_FOUND':
        return HttpStatus.NOT_FOUND;
      default:
        return HttpStatus.BAD_GATEWAY;
    }
  }

  private codeOfStatus(status: number): ProviderErrorCode {
    if (status === 401) return 'UNAUTHENTICATED';
    if (status === 403) return 'FORBIDDEN';
    if (status === 400) return 'INVALID_ARGUMENT';
    if (status === 402) return 'QUOTA_EXHAUSTED';
    if (status === 404) return 'NOT_FOUND';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'UPSTREAM_ERROR';
    return 'UNKNOWN';
  }
}

/**
 * 把运行时抛出的英文错误翻译成用户可读的中文。
 *
 * 典型来源：undici/fetch 的 AbortError（"This operation was aborted"）、
 * axios 的 "timeout of Xms exceeded"、系统网络错误码。
 * 翻不出来的走调用方的兜底文案，原始信息保留在日志与 detail 里。
 */
function humanizeRuntimeError(e: Error): string {
  const msg = e.message || '';
  if (
    e.name === 'AbortError' ||
    e.name === 'TimeoutError' ||
    /aborted/i.test(msg)
  ) {
    return '请求超时，请稍后重试';
  }
  if (/timeout of \d+ms exceeded/i.test(msg)) {
    return '请求超时，请稍后重试';
  }
  if (
    /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(
      msg,
    )
  ) {
    return '连接上游服务失败，请检查网络后重试';
  }
  // 含中文的消息认为是我们自己抛的（后端文案都是中文），原样透出
  return /[\u4e00-\u9fa5]/.test(msg) ? msg : '';
}
