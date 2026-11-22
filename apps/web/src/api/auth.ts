import type {
  AuthUser,
  ChangePasswordInput,
  LoginInput,
  LoginResult,
  MenuNode,
  SessionView,
} from '@shuzi/contracts';
import { get, post, del } from './client';

/**
 * 认证接口。
 *
 * 注意：登录成功后服务端通过 Set-Cookie 下发会话，
 * 响应体里没有 token —— 前端不需要、也不应该保存令牌。
 */
export function login(input: LoginInput): Promise<LoginResult> {
  return post<LoginResult>('/auth/login', input, { timeout: 20_000 });
}

export function logout(): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>('/auth/logout');
}

export function fetchMe(): Promise<{ user: AuthUser; menus: MenuNode[] }> {
  return get<{ user: AuthUser; menus: MenuNode[] }>('/auth/me');
}

export function changePassword(
  input: ChangePasswordInput,
): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>('/auth/password', input);
}

export function fetchSessions(): Promise<SessionView[]> {
  return get<SessionView[]>('/auth/sessions');
}

export function revokeSession(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/auth/sessions/${id}`);
}

export function revokeUserSessions(
  userId: string,
): Promise<{ ok: boolean; count: number }> {
  return post<{ ok: boolean; count: number }>(
    `/auth/sessions/revoke-user/${userId}`,
  );
}
