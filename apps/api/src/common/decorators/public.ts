import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/** 标记为免鉴权接口。MVP 阶段鉴权未开启，预留扩展点。 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
