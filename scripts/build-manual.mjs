#!/usr/bin/env node
/**
 * 把 docs/user-manual.md 编译成可阅读 / 可打印的 HTML。
 *
 * 为什么自己写：项目里没有 Markdown 渲染依赖，而手册只需要支持
 * 标题 / 段落 / 表格 / 列表 / 引用 / 代码块 / 图片 / 少量行内标记，
 * 一个 150 行的转换器比引入整套渲染库更可控，也不会因库升级改变排版。
 *
 * 用法：
 *   node scripts/build-manual.mjs
 * 产出：
 *   docs/user-manual.html（图片以 base64 内嵌，单文件可直接发送 / 打印 PDF）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MD = join(root, 'docs/user-manual.md');
const OUT = join(root, 'docs/user-manual.html');

const md = readFileSync(MD, 'utf8');
// 兼容 CRLF：Windows 下文本工具容易把文件写成 \r\n，
// 而 `.*$` 不匹配 \r，会让标题分支失配（曾导致死循环）
const lines = md.split(/\r?\n/);

/** 标题 → 锚点（对齐 GitHub 风格，便于目录跳转） */
function slugify(text) {
  return text
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .toLowerCase();
}

function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 行内标记：代码、加粗、链接 */
function inline(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label, href) => {
    const h = href.startsWith('#') ? href : href;
    return `<a href="${h}">${label}</a>`;
  });
  return out;
}

/** 图片：读取本地文件转 base64，缺失时保留 alt 提示 */
function imageTag(alt, src) {
  const file = join(root, 'docs', src.replace(/^\.\//, ''));
  if (!existsSync(file)) {
    return `<div class="missing-img">[图片缺失] ${escapeHtml(src)}</div>`;
  }
  const b64 = readFileSync(file).toString('base64');
  return `<figure><img alt="${escapeHtml(alt)}" src="data:image/png;base64,${b64}" /><figcaption>${escapeHtml(alt)}</figcaption></figure>`;
}

const html = [];
let i = 0;
while (i < lines.length) {
  const line = lines[i];

  // 代码块
  if (line.startsWith('```')) {
    const buf = [];
    i++;
    while (i < lines.length && !lines[i].startsWith('```')) {
      buf.push(lines[i]);
      i++;
    }
    i++; // 跳过结束围栏
    html.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
    continue;
  }

  // 标题
  const h = /^(#{1,4})\s+(.*)$/.exec(line);
  if (h) {
    const level = h[1].length;
    const text = h[2];
    const id = slugify(text);
    html.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
    i++;
    continue;
  }

  // 分隔线
  if (/^---+$/.test(line.trim())) {
    html.push('<hr />');
    i++;
    continue;
  }

  // 表格
  if (line.trim().startsWith('|')) {
    const rows = [];
    while (i < lines.length && lines[i].trim().startsWith('|')) {
      rows.push(lines[i].trim());
      i++;
    }
    const parseRow = (r) =>
      r
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
    const head = parseRow(rows[0]);
    const body = rows.slice(2).map(parseRow);
    html.push('<table>');
    html.push(
      `<thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>`,
    );
    html.push('<tbody>');
    for (const r of body) {
      html.push(`<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`);
    }
    html.push('</tbody></table>');
    continue;
  }

  // 引用
  if (line.startsWith('>')) {
    const buf = [];
    while (
      i < lines.length &&
      (lines[i].startsWith('>') || lines[i].trim() === '')
    ) {
      if (lines[i].trim() === '' && !(lines[i + 1] ?? '').startsWith('>'))
        break;
      buf.push(lines[i].replace(/^>\s?/, ''));
      i++;
    }
    const inner = [];
    let j = 0;
    while (j < buf.length) {
      const l = buf[j];
      if (l.trim().startsWith('- ')) {
        const items = [];
        while (j < buf.length && buf[j].trim().startsWith('- ')) {
          items.push(`<li>${inline(buf[j].trim().slice(2))}</li>`);
          j++;
        }
        inner.push(`<ul>${items.join('')}</ul>`);
        continue;
      }
      if (l.trim() === '') {
        j++;
        continue;
      }
      const para = [];
      while (
        j < buf.length &&
        buf[j].trim() !== '' &&
        !buf[j].trim().startsWith('- ')
      ) {
        para.push(buf[j].trim());
        j++;
      }
      inner.push(`<p>${inline(para.join(' '))}</p>`);
    }
    html.push(`<blockquote>${inner.join('')}</blockquote>`);
    continue;
  }

  // 图片单独成段
  const img = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());
  if (img) {
    html.push(imageTag(img[1], img[2]));
    i++;
    continue;
  }

  // 列表（含嵌套一层：以两个空格缩进识别）
  if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
    const ordered = /^\s*\d+\.\s+/.test(line);
    const items = [];
    while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
      const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
      const indent = m[1].length;
      const text = m[3];
      i++;
      if (indent >= 2 && items.length) {
        items[items.length - 1].sub.push(text);
      } else {
        items.push({ text, sub: [] });
      }
    }
    const tag = ordered ? 'ol' : 'ul';
    html.push(`<${tag}>`);
    for (const it of items) {
      let s = `<li>${inline(it.text)}`;
      if (it.sub.length) {
        s += `<ul>${it.sub.map((x) => `<li>${inline(x)}</li>`).join('')}</ul>`;
      }
      html.push(`${s}</li>`);
    }
    html.push(`</${tag}>`);
    continue;
  }

  // 空行
  if (line.trim() === '') {
    i++;
    continue;
  }

  // 段落（合并连续行）
  const para = [];
  while (
    i < lines.length &&
    lines[i].trim() !== '' &&
    !/^(#{1,4}\s|```|\||>|\s*([-*]|\d+\.)\s|!\[)/.test(lines[i])
  ) {
    para.push(lines[i].trim());
    i++;
  }
  if (para.length === 0) {
    // 兜底：任何没被上面分支消费的行都当普通段落，绝不让 i 停住
    html.push(`<p>${inline(line.trim())}</p>`);
    i++;
    continue;
  }
  html.push(`<p>${inline(para.join(' '))}</p>`);
}

const doc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>智能工作台 · 用户使用手册</title>
<style>
  :root {
    --text: #1f2329;
    --muted: #646a73;
    --line: #e5e6eb;
    --brand: #2b5aed;
    --bg: #f5f7fa;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 40px 16px 80px;
    background: var(--bg);
    color: var(--text);
    font: 15px/1.75 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC',
      'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif;
  }
  .page {
    max-width: 940px;
    margin: 0 auto;
    background: #fff;
    padding: 56px 64px 72px;
    border-radius: 12px;
    box-shadow: 0 10px 40px rgb(15 23 42 / 8%);
  }
  h1 { font-size: 30px; margin: 0 0 18px; letter-spacing: 0.5px; }
  h2 {
    font-size: 22px;
    margin: 44px 0 14px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--line);
  }
  h3 { font-size: 17px; margin: 30px 0 10px; }
  h4 { font-size: 15px; margin: 22px 0 8px; }
  p { margin: 10px 0; }
  a { color: var(--brand); text-decoration: none; }
  a:hover { text-decoration: underline; }
  code {
    background: #f2f3f5;
    padding: 1px 5px;
    border-radius: 4px;
    font-size: 13px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  pre {
    background: #0f172a;
    color: #e2e8f0;
    padding: 14px 16px;
    border-radius: 8px;
    overflow-x: auto;
    font-size: 13px;
    line-height: 1.6;
  }
  pre code { background: none; color: inherit; padding: 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 14px 0 18px;
    font-size: 14px;
  }
  th, td {
    border: 1px solid var(--line);
    padding: 9px 12px;
    text-align: left;
    vertical-align: top;
  }
  th { background: #f7f8fa; font-weight: 600; }
  tr:nth-child(even) td { background: #fcfcfd; }
  blockquote {
    margin: 16px 0;
    padding: 12px 16px;
    background: #f7f9ff;
    border-left: 3px solid var(--brand);
    border-radius: 0 8px 8px 0;
    color: #3d4655;
  }
  blockquote p { margin: 6px 0; }
  blockquote ul { margin: 6px 0; padding-left: 20px; }
  ul, ol { padding-left: 22px; margin: 10px 0; }
  li { margin: 4px 0; }
  figure { margin: 18px 0 22px; }
  figure img {
    width: 100%;
    display: block;
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 6px 18px rgb(15 23 42 / 8%);
  }
  figcaption {
    margin-top: 8px;
    font-size: 13px;
    color: var(--muted);
    text-align: center;
  }
  hr {
    border: none;
    border-top: 1px solid var(--line);
    margin: 32px 0;
  }
  .missing-img {
    padding: 12px;
    border: 1px dashed #f0a3a3;
    color: #c0392b;
    border-radius: 6px;
    font-size: 13px;
  }
  @media print {
    body { background: #fff; padding: 0; }
    .page { box-shadow: none; border-radius: 0; padding: 0 8mm; max-width: none; }
    h2 { page-break-after: avoid; }
    table, figure, pre { page-break-inside: avoid; }
  }
  @media (max-width: 720px) {
    .page { padding: 28px 20px 40px; }
    h1 { font-size: 24px; }
  }
</style>
</head>
<body>
  <main class="page">
${html.join('\n')}
  </main>
</body>
</html>
`;

writeFileSync(OUT, doc, 'utf8');
const kb = Math.round(Buffer.byteLength(doc) / 1024);
console.log(`已生成 ${OUT}（${kb} KB）`);
