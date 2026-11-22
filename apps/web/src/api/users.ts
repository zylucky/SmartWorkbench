import type {
  CreateUserInput,
  PagedResult,
  RoleBrief,
  UpdateUserInput,
  UserView,
} from '@shuzi/contracts';
import { get, post, put, del } from './client';

/** 账号管理（仅 system:user） */
export function fetchUsers(params: {
  keyword?: string;
  page?: number;
  pageSize?: number;
}): Promise<PagedResult<UserView>> {
  const query = new URLSearchParams();
  if (params.keyword) query.set('keyword', params.keyword);
  query.set('page', String(params.page ?? 1));
  query.set('pageSize', String(params.pageSize ?? 20));
  return get<PagedResult<UserView>>(`/users?${query.toString()}`);
}

export function createUser(input: CreateUserInput): Promise<UserView> {
  return post<UserView>('/users', input);
}

export function updateUser(
  id: string,
  input: UpdateUserInput,
): Promise<UserView> {
  return put<UserView>(`/users/${id}`, input);
}

export function deleteUser(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/users/${id}`);
}

export function resetUserPassword(
  id: string,
  newPassword: string,
): Promise<{ ok: boolean }> {
  return post<{ ok: boolean }>(`/users/${id}/reset-password`, { newPassword });
}

/** 角色下拉用（角色接口本身需要 system:role；账号页用它取角色列表） */
export interface RoleOption extends RoleBrief {
  isBuiltin: boolean;
}
