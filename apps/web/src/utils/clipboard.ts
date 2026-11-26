/**
 * 复制文本到剪贴板。
 *
 * 优先 Clipboard API，失败退回 `execCommand('copy')`：
 * 部署环境常是 http（非安全上下文），此时 `navigator.clipboard` 不可用，
 * 直接调用会抛错或静默失败，必须留兜底。
 *
 * @returns 是否复制成功
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走兜底
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
