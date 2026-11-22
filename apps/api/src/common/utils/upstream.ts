/**
 * 外部 API 响应的类型窄化工具。
 *
 * 背景：第三方接口的返回结构不受我们控制，直接 `as any` 会让整条链路失去类型保护。
 * 这里用「先收成 unknown，再按需窄化」的方式替代 —— 符合项目「禁止 any」的硬规范，
 * 同时保留对上游结构的容错能力。
 */

/** 把 unknown 收成 Record<string, unknown> */
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/** 安全取嵌套属性：a.b.c 任一层缺失都返回 undefined */
export function pick(source: unknown, path: string): unknown {
  const parts = path.split('.');
  let cur: unknown = source;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = asRecord(cur)[p];
  }
  return cur;
}

/** 安全取字符串 */
export function pickString(source: unknown, path: string): string {
  const v = pick(source, path);
  return typeof v === 'string' ? v : '';
}

/** 安全取数字 */
export function pickNumber(source: unknown, path: string): number {
  const v = pick(source, path);
  return typeof v === 'number' ? v : 0;
}

/** 安全取数组 */
export function pickArray(source: unknown, path: string): unknown[] {
  const v = pick(source, path);
  return Array.isArray(v) ? v : [];
}
