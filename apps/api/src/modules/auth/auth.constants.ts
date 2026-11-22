/**
 * 鉴权常量。
 *
 * Cookie 名带项目前缀，避免与同域其他应用的 Cookie 冲突；
 * 元数据 key 用命名空间形式，防止与其他装饰器撞车。
 */

/** 会话 Cookie 名 */
export const SESSION_COOKIE = 'sw_session';

/** @Public() 的元数据 key */
export const IS_PUBLIC_KEY = 'auth:public';

/** @RequirePermission() 的元数据 key */
export const PERMISSION_KEY = 'auth:permission';

/**
 * 会话策略默认值，均可由环境变量覆盖。
 *
 * - 空闲超时：连续 2 小时没有任何请求即失效（管理端常见诉求）
 * - 绝对超时：无论是否活跃，12 小时后必须重新登录
 */
export const DEFAULT_IDLE_MINUTES = 120;
export const DEFAULT_TTL_HOURS = 12;

/**
 * 测试环境逃生开关。
 *
 * 现有的接口集成测试直接用 supertest 打 AppModule，没有登录态。
 * 全部改造成登录流程成本高、收益低 —— 它们测的是业务逻辑，不是鉴权。
 *
 * 所以：NODE_ENV=test 时守卫默认放行，除非显式 AUTH_ENFORCE_IN_TEST=true
 * （鉴权自身的测试用这个开关跑真实拦截）。
 * 生产环境 NODE_ENV 永远不是 test，这条分支不可能被误开。
 */
export function isAuthBypassed(): boolean {
  return (
    process.env.NODE_ENV === 'test' &&
    process.env.AUTH_ENFORCE_IN_TEST !== 'true'
  );
}
