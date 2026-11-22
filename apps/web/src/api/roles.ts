import type {
  CreateRoleInput,
  MenuNode,
  RoleView,
  UpdateRoleInput,
} from '@shuzi/contracts';
import { get, post, put, del } from './client';

/** 角色与权限（仅 system:role） */
export function fetchRoles(): Promise<RoleView[]> {
  return get<RoleView[]>('/roles');
}

export function createRole(input: CreateRoleInput): Promise<RoleView> {
  return post<RoleView>('/roles', input);
}

export function updateRole(
  id: string,
  input: UpdateRoleInput,
): Promise<RoleView> {
  return put<RoleView>(`/roles/${id}`, input);
}

export function deleteRole(id: string): Promise<{ ok: boolean }> {
  return del<{ ok: boolean }>(`/roles/${id}`);
}

export function fetchMenuTree(): Promise<MenuNode[]> {
  return get<MenuNode[]>('/menus');
}
