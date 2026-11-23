import axios, {
  type AxiosError,
  type AxiosInstance,
  type AxiosRequestConfig,
} from 'axios';
import { ElMessage } from 'element-plus';
import type { ApiError, ProviderErrorCode } from '@shuzi/contracts';

/**
 * Axios 实例 —— 全局统一处理认证、错误码归一、traceId。
 *
 * 设计要点：
 * 1. baseURL 用相对路径 '/api/v1'，由 Vite 代理转发到后端。
 *    这样开发与生产行为一致，不需要靠环境变量切换。
 * 2. 后端错误响应体固定为 { code, message, detail?, requestId? }，
 *    拦截器把它转成 ApiError 抛给业务层，业务只按 code 分支。
 * 3. requestId 从响应头取回，便于报障时对齐后端日志。
 */

export const API_BASE = '/api/v1';

/** 错误码 → 用户可读提示 */
const CODE_MESSAGES: Record<ProviderErrorCode, string> = {
  CONFIG_MISSING: '该能力尚未配置服务商，请到「服务配置」添加',
  AUTH_FAILED: '服务商的 API Key 无效或已过期',
  QUOTA_EXHAUSTED: '服务商额度已用尽，已尝试自动降级但备用通道也失败',
  RATE_LIMITED: '请求过于频繁，正在自动重试',
  UPSTREAM_ERROR: '上游服务异常，请稍后再试',
  TIMEOUT: '调用超时，请稍后再试',
  INVALID_ARGUMENT: '参数有误',
  NOT_FOUND: '请求的内容不存在',
  UNKNOWN: '发生未知错误',
  UNAUTHENTICATED: '登录已过期，请重新登录',
  FORBIDDEN: '当前账号没有该操作权限',
};

export class ApiRequestError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string,
    public readonly requestId?: string,
    public readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

const instance: AxiosInstance = axios.create({
  baseURL: API_BASE,
  timeout: 60_000,
  // 会话走 HttpOnly Cookie，必须允许携带凭据
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});

/** 请求拦截：注入 traceId 与租户信息 */
instance.interceptors.request.use((config) => {
  config.headers.set('X-Client', 'smart-workbench-web');
  // 配合后端 Origin 校验，作为 CSRF 的第二道防线
  config.headers.set('X-Requested-With', 'XMLHttpRequest');
  return config;
});

/** 响应拦截：归一错误体 */
instance.interceptors.response.use(
  (response) => response,
  (error: AxiosError<ApiError>) => {
    const status = error.response?.status ?? 0;
    const payload = error.response?.data;
    const requestId =
      (error.response?.headers?.['x-request-id'] as string | undefined) ??
      payload?.requestId;

    /**
     * 401 = 登录态失效（过期 / 被踢 / 改密后其它设备）。
     * 统一清理并跳登录页；登录接口自身的 401 是「账号密码错」，不跳转。
     * 这里用动态 import，避免 store ↔ client 的循环依赖。
     */
    if (
      status === 401 &&
      !String(error.config?.url ?? '').includes('/auth/login')
    ) {
      void handleUnauthorized();
    }

    // 网络层错误（后端没起来）
    if (!error.response) {
      const netErr = new ApiRequestError(
        'UPSTREAM_ERROR',
        '无法连接后端服务，请确认 API 已启动',
        undefined,
        error.message,
      );
      return Promise.reject(netErr);
    }

    // 后端返回了标准错误体
    if (payload && typeof payload === 'object' && 'code' in payload) {
      return Promise.reject(
        new ApiRequestError(
          payload.code,
          translateRuntimeMsg(payload.message || CODE_MESSAGES[payload.code]),
          payload.requestId ?? requestId,
          payload.detail,
        ),
      );
    }

    // 非标准错误体（例如反向代理返回的 HTML 错误页）
    return Promise.reject(
      new ApiRequestError('UNKNOWN', `请求失败 (HTTP ${status})`, requestId),
    );
  },
);

/** 统一提示：业务层不想自己处理时调用 */
export function toastError(err: unknown): void {
  if (err instanceof ApiRequestError) {
    ElMessage.error({
      message: err.message || CODE_MESSAGES[err.code],
      duration: 4000,
      showClose: true,
    });
    return;
  }
  ElMessage.error(err instanceof Error ? err.message : '发生未知错误');
}

export async function get<T>(
  url: string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await instance.get<T>(url, config);
  return res.data;
}

export async function post<T>(
  url: string,
  data?: unknown,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await instance.post<T>(url, data, config);
  return res.data;
}

export async function put<T>(
  url: string,
  data?: unknown,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await instance.put<T>(url, data, config);
  return res.data;
}

/** 局部更新（选题池的状态流转用它，不必传全量字段） */
export async function patch<T>(
  url: string,
  data?: unknown,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await instance.patch<T>(url, data, config);
  return res.data;
}

export async function del<T>(
  url: string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const res = await instance.delete<T>(url, config);
  return res.data;
}

export { instance as http };

/**
 * 兜底翻译：后端个别链路（或旧版本）可能把 undici 的英文
 * "This operation was aborted" 之类的运行时错误直接透传过来，
 * 这里统一换成中文，避免用户在列表空态里看到英文堆栈味文案。
 */
function translateRuntimeMsg(msg: string): string {
  if (/aborted|AbortError/i.test(msg)) return '请求超时，请稍后重试';
  if (/timeout of \d+ms exceeded/i.test(msg)) return '请求超时，请稍后重试';
  if (/Failed to fetch|Network Error|ECONNRESET|ETIMEDOUT/i.test(msg)) {
    return '连接服务失败，请检查网络后重试';
  }
  return msg;
}

/** 登录态失效：清理本地状态并跳登录页（保留原地址便于回跳） */
async function handleUnauthorized(): Promise<void> {
  try {
    const { useAuthStore } = await import('@/stores/auth');
    useAuthStore().resetLocal();
  } catch {
    // store 尚未初始化时忽略
  }
  if (!window.location.pathname.startsWith('/login')) {
    const redirect = encodeURIComponent(
      window.location.pathname + window.location.search,
    );
    window.location.replace(`/login?redirect=${redirect}`);
  }
}
