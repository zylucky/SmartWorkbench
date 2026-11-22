import type { Directive } from 'vue';
import { useAuthStore } from '@/stores/auth';

/**
 * v-perm="'settings:write'" —— 无权限时隐藏元素。
 *
 * 注意：这只是体验优化，不是安全边界。
 * 后端守卫会独立校验，前端改 DOM 也拿不到数据。
 *
 * 用 display:none 而不是移除节点：权限可能在会话中被管理员调整，
 * 重新渲染时还能恢复显示。
 */
export const vPerm: Directive<HTMLElement, string> = {
  mounted(el, binding) {
    apply(el, binding.value);
  },
  updated(el, binding) {
    apply(el, binding.value);
  },
};

function apply(el: HTMLElement, permission: string | undefined): void {
  if (!permission) return;
  const auth = useAuthStore();
  el.style.display = auth.can(permission) ? '' : 'none';
}
