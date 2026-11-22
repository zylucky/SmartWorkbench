/**
 * 数字与时间格式化 —— 全站统一，避免每个组件各写一套。
 */

/** 计数：≥1万显示 x.xw，≥1亿显示 x.x亿 */
export function formatCount(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '0';
  if (n < 10_000) return String(n);
  if (n < 100_000_000) {
    const v = n / 10_000;
    // 四舍五入后是整数就不带小数（999999 → 100w 而不是 100.0w）
    const rounded = Math.round(v);
    return `${rounded >= 100 ? rounded : v.toFixed(1)}w`;
  }
  const v = n / 100_000_000;
  return `${v.toFixed(1)}亿`;
}

/** 金额：小于 1 元显示两位小数，大于等于 1 元显示两位小数 */
export function formatCost(n: number | undefined | null): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '¥0';
  if (n === 0) return '¥0';
  if (n < 0.01) return `¥${n.toFixed(4)}`;
  return `¥${n.toFixed(2)}`;
}

/** 耗时：毫秒 → 人类可读 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}m${rest}s`;
}

/** 相对时间 */
export function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}
