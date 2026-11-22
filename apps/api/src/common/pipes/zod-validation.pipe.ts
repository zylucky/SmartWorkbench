import {
  type ArgumentMetadata,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';
import type { ZodType } from 'zod';

/**
 * Zod 校验管道。
 *
 * 用契约包的 schema 做运行时校验，而不是 class-validator 的 DTO 装饰器 ——
 * 这样前端拿到的类型和后端校验用的是同一份定义，不会漂移。
 *
 * 用法（**必须挂在参数上**，不能挂在方法上）：
 *   @Post('estimate')
 *   estimate(@Body(new ZodValidationPipe(estimateRequestSchema)) body: EstimateRequest) { ... }
 *
 * 为什么不能挂方法上：`@UsePipes` 挂在方法上时会对该方法的**所有**参数生效，
 * 包括 `@Param('id')` 拿到的字符串路径参数 —— 拿字符串去校验一个对象 schema
 * 必然失败（"expected object, received string"）。
 */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      throw new Error(`参数校验失败 — ${issues}`);
    }
    return result.data;
  }
}
