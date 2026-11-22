import { onBeforeUnmount, ref } from 'vue';
import { API_BASE } from '@/api/client';
import type { SseEvent } from '@shuzi/contracts';

/**
 * SSE 订阅封装。
 *
 * 用法：
 *   const { connect, disconnect } = useSSE()
 *   connect(runId, (evt) => { ... })
 *
 * 断线自动重连（指数退避，最多 5 次），
 * 因为管线执行可能持续数分钟，中间经过网关重连是常态。
 */
export function useSSE() {
  const connected = ref(false);
  const error = ref<string>('');
  let source: EventSource | null = null;
  let retry = 0;
  let closed = false;

  function disconnect(): void {
    closed = true;
    source?.close();
    source = null;
    connected.value = false;
  }

  function connect(
    runId: string,
    onEvent: (evt: SseEvent) => void,
    endpoint = 'runs',
  ): void {
    closed = false;
    retry = 0;
    open(runId, onEvent, endpoint);
  }

  function open(
    runId: string,
    onEvent: (evt: SseEvent) => void,
    endpoint: string,
  ): void {
    const url = `${API_BASE}/events/${endpoint}/${encodeURIComponent(runId)}`;
    source = new EventSource(url, { withCredentials: true });

    source.onopen = () => {
      connected.value = true;
      error.value = '';
      retry = 0;
    };

    source.onmessage = (e) => {
      try {
        onEvent(JSON.parse(e.data) as SseEvent);
      } catch {
        // 忽略非 JSON 心跳
      }
    };

    source.onerror = () => {
      connected.value = false;
      source?.close();
      source = null;

      if (closed) return;
      if (retry >= 5) {
        error.value = '实时连接已断开';
        return;
      }
      retry += 1;
      const delay = Math.min(1000 * 2 ** (retry - 1), 10_000);
      setTimeout(() => {
        if (!closed) open(runId, onEvent, endpoint);
      }, delay);
    };
  }

  onBeforeUnmount(() => {
    closed = true;
    source?.close();
    source = null;
  });

  return { connected, error, connect, disconnect };
}
