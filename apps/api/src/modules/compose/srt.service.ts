/**
 * SRT 字幕生成 —— 从口播稿 + 音频时长生成时间轴字幕。
 *
 * 设计依据（借鉴 MoneyPrinterTurbo / AutoClip）：
 * 1. **按标点分句**：中文口播稿按句号/问号/感叹号切分，每句一条字幕。
 *    AutoClip 的「字幕分页」就是这个思路。
 * 2. **按语速分配时间**：中文口播约 4.5 字/秒（可配置）。
 *    每句时长 = 字数 / 语速，再按音频总时长做等比缩放，最后归一化到总时长。
 * 3. **单行字数上限**：竖屏视频一行最多约 16 个汉字，超了要折行。
 *    MoneyPrinterTurbo 用 Pillow 测量换行，我们直接按字符数折行（中文等宽近似）。
 * 4. **最小/最大时长约束**：太短的字幕会闪，太长的会拖。约束在 1.2s ~ 6s。
 *
 * 注意：这是**估算**。真实时间轴应该来自 ASR 的逐字时间戳（asr.transcribe 能力）。
 * 但口播成片场景下，字幕来源就是我们的配音文本本身，估算精度足够。
 */

export interface SrtOptions {
  /** 中文语速（字/秒），默认 4.5 */
  charsPerSecond?: number;
  /** 单行最大字符数，默认 16（竖屏 1080p 约 16-18 字） */
  maxCharsPerLine?: number;
  /** 每条字幕最短显示时长（秒） */
  minDuration?: number;
  /** 每条字幕最长显示时长（秒） */
  maxDuration?: number;
  /** 两条字幕之间的间隔（秒） */
  gap?: number;
}

export interface SrtCue {
  index: number;
  start: number;
  end: number;
  text: string;
}

const DEFAULT_OPTIONS: Required<SrtOptions> = {
  charsPerSecond: 4.5,
  maxCharsPerLine: 16,
  minDuration: 1.2,
  maxDuration: 6,
  gap: 0.08,
};

/** 句末标点（切句依据）。英文句号单独处理，因为它常跟在缩写后面。 */
const SENTENCE_END = /[。！？!?；;]/;
const CLAUSE_BREAK = /[，,、：:]/;
/** 英文句号：后面跟空格或结尾才算句末（避免 "Mr. Smith" 被切开） */
const ENGLISH_PERIOD = /\.(\s|$)/;

/**
 * 把口播稿切成句子。
 *
 * 优先按句末标点切；句子过长时按逗号二次切分，避免出现一整屏的长字幕。
 */
export function splitSentences(text: string, maxChars = 40): string[] {
  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!normalized) return [];

  const sentences: string[] = [];
  let buffer = '';

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    buffer += ch;
    const isEnd = SENTENCE_END.test(ch);
    // 英文句号：后面是空格或文本结尾才算句末
    const isEnPeriod =
      ch === '.' && ENGLISH_PERIOD.test(normalized.slice(i, i + 2));
    const isClause = CLAUSE_BREAK.test(ch);
    const len = buffer.trim().length;

    // 句末标点 → 切分（只要不是空句就切，不能设长度门槛，
    // 否则「一。二。三。」这种短句会被吞掉）
    if ((isEnd || isEnPeriod) && len > 0) {
      const s = buffer.trim();
      if (s) sentences.push(s);
      buffer = '';
    } else if (len >= maxChars) {
      // 超长无标点 → 强制切
      const s = buffer.trim();
      if (s) sentences.push(s);
      buffer = '';
    } else if (isClause && len >= maxChars * 0.7) {
      // 长句中的逗号也切一刀，避免字幕过长
      const s = buffer.trim();
      if (s) sentences.push(s);
      buffer = '';
    }
  }
  if (buffer.trim()) sentences.push(buffer.trim());

  return sentences;
}

/**
 * 把一句话按最大字符数折行。
 * 中文按字数折，英文按单词折。
 */
export function wrapText(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;

  // 纯中文场景：直接按字数折
  const isMostlyCJK = /[一-鿿]/.test(clean);
  if (isMostlyCJK) {
    const lines: string[] = [];
    for (let i = 0; i < clean.length; i += maxChars) {
      lines.push(clean.slice(i, i + maxChars));
    }
    return lines.join('\n');
  }

  // 英文场景：按单词折
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if (line.length + w.length + 1 > maxChars && line) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines.join('\n');
}

/** 时间码格式化：00:00:00,000 */
function formatTimestamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const milli = ms % 1000;
  return (
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:` +
    `${String(s).padStart(2, '0')},${String(milli).padStart(3, '0')}`
  );
}

/**
 * 生成 SRT 字幕条目。
 *
 * @param script 口播稿全文
 * @param audioDuration 配音音频时长（秒）
 */
export function generateSrtCues(
  script: string,
  audioDuration: number,
  options: SrtOptions = {},
): SrtCue[] {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const sentences = splitSentences(script);

  if (sentences.length === 0) return [];

  // 第一遍：按语速估算每句时长
  const rawDurations = sentences.map((s) => {
    // 去掉标点，中文标点不发音
    const spoken = s.replace(/[。，！？!?；;：:、]/g, '').length;
    return Math.max(0.4, spoken / opts.charsPerSecond);
  });

  const rawTotal = rawDurations.reduce((a, b) => a + b, 0);

  // 第二遍：确定总时长基准
  //
  // 有音频时长 → 按音频时长等比缩放（音频是唯一准确依据）
  // 无音频时长 → 直接用语速估算值（配音还没生成时的预估场景）
  const hasKnownDuration = audioDuration > 0;
  const gapsTotal = opts.gap * (sentences.length - 1);
  const available = hasKnownDuration
    ? Math.max(0.1, audioDuration - gapsTotal)
    : Math.max(0.1, rawTotal);
  const scale = rawTotal > 0 ? available / rawTotal : 1;

  const cues: SrtCue[] = [];
  let cursor = 0;

  sentences.forEach((sentence, i) => {
    const remainingSlots = sentences.length - i;
    // 剩余可用时间（后面还有句子要占）
    const remainingTime = hasKnownDuration
      ? audioDuration - cursor
      : available - cursor;

    let duration = rawDurations[i]! * scale;

    // 上限：不超过单条最长时长
    duration = Math.min(duration, opts.maxDuration);

    // 给后面的句子留出至少 minDuration 的空间
    const reservedForRest = (remainingSlots - 1) * opts.minDuration;
    duration = Math.min(duration, remainingTime - reservedForRest);

    // 下限：保证为正。音频太短装不下这么多句子时按剩余时间均分，
    // 绝不产生负时长。
    const floor = Math.min(opts.minDuration, remainingTime / remainingSlots);
    duration = Math.max(duration, floor, 0.05);

    const end = Math.min(cursor + duration, audioDuration || Infinity);
    cues.push({
      index: i + 1,
      start: Number(cursor.toFixed(3)),
      end: Number(Math.max(end, cursor).toFixed(3)),
      text: wrapText(sentence, opts.maxCharsPerLine),
    });

    cursor = Math.min(
      end + opts.gap,
      hasKnownDuration ? audioDuration : available,
    );
  });

  return cues;
}

/**
 * 生成标准 SRT 文件内容。
 *
 * 格式：
 * ```
 * 1
 * 00:00:00,000 --> 00:00:03,500
 * 第一句字幕
 *
 * 2
 * ...
 * ```
 */
export function toSrt(cues: SrtCue[]): string {
  return (
    cues
      .map(
        (c) =>
          `${c.index}\n` +
          `${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n` +
          `${c.text}\n`,
      )
      .join('\n') + '\n'
  );
}

/** 一步到位：口播稿 → SRT 文本 */
export function buildSrt(
  script: string,
  audioDuration: number,
  options?: SrtOptions,
): string {
  return toSrt(generateSrtCues(script, audioDuration, options));
}

/**
 * 生成 ASS 字幕（比 SRT 更好控制样式）。
 *
 * 用 ASS 的好处：能精确指定字体、字号、描边、阴影、位置，
 * 而 SRT 烧录时这些都得靠 ffmpeg 的 force_style 转写，参数很长且易错。
 */
export function toAss(
  cues: SrtCue[],
  options: {
    width?: number;
    height?: number;
    fontName?: string;
    fontSize?: number;
    primaryColor?: string;
    outlineColor?: string;
    backColor?: string;
  } = {},
): string {
  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const fontName = options.fontName ?? 'Microsoft YaHei';
  const fontSize = options.fontSize ?? 64;
  const primaryColor = options.primaryColor ?? '&H00FFFFFF';
  const outlineColor = options.outlineColor ?? '&H00000000';
  const backColor = options.backColor ?? '&H80000000';

  // MarginV：底部字幕距离底边的距离（1080x1920 用 260 比较合适）
  const marginV = Math.round(height * 0.135);
  const marginH = Math.round(width * 0.06);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},${primaryColor},${primaryColor},${outlineColor},${backColor},0,0,0,0,100,100,0,0,1,4,2,2,${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');

  const events = cues
    .map((c) => {
      // ASS 时间格式：H:MM:SS.cc
      const start = formatAssTimestamp(c.start);
      const end = formatAssTimestamp(c.end);
      // ASS 里换行用 \N
      const text = c.text.replace(/\n/g, '\\N');
      return `Dialogue: 0,${start},${end},Default,,0,0,0,,${text}`;
    })
    .join('\n');

  return `${header}\n${events}\n`;
}

function formatAssTimestamp(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}
