import { ref, shallowRef } from 'vue';
import { toastError } from '@/api/client';

/**
 * 请求状态机：统一管理 loading / error / data。
 *
 * 用法：
 *   const { data, loading, error, run } = useRequest(fetchTracks)
 *   await run()
 */
export function useRequest<T, A extends unknown[] = []>(
  fn: (...args: A) => Promise<T>,
  options: { silent?: boolean } = {},
) {
  const data = shallowRef<T | null>(null);
  const loading = ref(false);
  const error = ref<string>('');

  async function run(...args: A): Promise<T | null> {
    loading.value = true;
    error.value = '';
    try {
      const res = await fn(...args);
      data.value = res;
      return res;
    } catch (e) {
      error.value = e instanceof Error ? e.message : '请求失败';
      if (!options.silent) toastError(e);
      return null;
    } finally {
      loading.value = false;
    }
  }

  return { data, loading, error, run };
}
