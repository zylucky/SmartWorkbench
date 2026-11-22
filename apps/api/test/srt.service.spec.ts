import { describe, expect, it } from 'vitest';
import {
  buildSrt,
  generateSrtCues,
  splitSentences,
  toAss,
  toSrt,
  wrapText,
} from '../src/modules/compose/srt.service';

/**
 * SRT 字幕生成测试。
 *
 * 字幕是成片最容易出问题的地方（时间轴对不上、字幕太长溢出屏幕），
 * 所以这块必须有细粒度测试。
 */
describe('splitSentences', () => {
  it('按中文句末标点切分', () => {
    const s = splitSentences('第一句话。第二句话！第三句话？');
    expect(s).toHaveLength(3);
    expect(s[0]).toBe('第一句话。');
  });

  it('英文句号也切分', () => {
    const s = splitSentences('Hello world. How are you? Fine!');
    expect(s).toHaveLength(3);
  });

  it('空文本返回空数组', () => {
    expect(splitSentences('')).toEqual([]);
    expect(splitSentences('   \n  ')).toEqual([]);
  });

  it('超长句会被切开', () => {
    const long = '啊'.repeat(100);
    const s = splitSentences(long, 40);
    expect(s.length).toBeGreaterThan(1);
    for (const x of s) expect(x.length).toBeLessThanOrEqual(45);
  });

  it('保留标点', () => {
    const s = splitSentences('带标点的一句话。');
    expect(s[0]?.endsWith('。')).toBe(true);
  });
});

describe('wrapText', () => {
  it('短文本不折行', () => {
    expect(wrapText('短句', 16)).toBe('短句');
  });

  it('中文按字数折行', () => {
    const r = wrapText('一二三四五六七八九十', 5);
    expect(r).toBe('一二三四五\n六七八九十');
  });

  it('英文按单词折行，不切断单词', () => {
    const r = wrapText('hello beautiful world', 10);
    expect(r).toContain('\n');
    // 每个折行处不能是单词中间
    for (const line of r.split('\n')) {
      expect(
        line
          .trim()
          .split(' ')
          .every((w) => w.length <= 10),
      ).toBe(true);
    }
  });
});

describe('generateSrtCues', () => {
  const script =
    '新手做自媒体，第一个月最重要的三件事。第一件是明确赛道，不要什么都做。第二件是坚持日更，算法需要稳定的内容输出。第三件是复盘数据，用数据而不是感觉做决策。';

  it('生成的条目数与句子数一致', () => {
    const cues = generateSrtCues(script, 30);
    expect(cues.length).toBe(splitSentences(script).length);
  });

  it('时间轴单调递增且不重叠', () => {
    const cues = generateSrtCues(script, 30);
    for (let i = 1; i < cues.length; i++) {
      expect(cues[i]!.start).toBeGreaterThan(cues[i - 1]!.end);
    }
  });

  it('总时长不超过音频时长', () => {
    const duration = 20;
    const cues = generateSrtCues(script, duration);
    const last = cues[cues.length - 1];
    expect(last).toBeDefined();
    expect(last!.end).toBeLessThanOrEqual(duration + 0.01);
  });

  it('索引从 1 开始连续', () => {
    const cues = generateSrtCues(script, 30);
    cues.forEach((c, i) => {
      expect(c.index).toBe(i + 1);
    });
  });

  it('每条字幕时长在合理区间', () => {
    const cues = generateSrtCues(script, 30);
    for (const c of cues) {
      const d = c.end - c.start;
      expect(d).toBeGreaterThan(0.3);
      expect(d).toBeLessThanOrEqual(6.5);
    }
  });

  it('空脚本文本返回空数组', () => {
    expect(generateSrtCues('', 30)).toEqual([]);
  });

  it('音频时长极短时也不会产生负数时间', () => {
    const cues = generateSrtCues(script, 0.5);
    for (const c of cues) {
      expect(c.start).toBeGreaterThanOrEqual(0);
      expect(c.end).toBeGreaterThanOrEqual(c.start);
    }
  });

  it('语速影响单条时长（音频时长未知时的预估场景）', () => {
    // 音频时长为 0 时不缩放，直接用语速估算
    const fast = generateSrtCues(script, 0, { charsPerSecond: 8 });
    const slow = generateSrtCues(script, 0, { charsPerSecond: 3 });
    expect(fast.length).toBe(slow.length);

    const fastAvg =
      fast.reduce((s, c) => s + (c.end - c.start), 0) / fast.length;
    const slowAvg =
      slow.reduce((s, c) => s + (c.end - c.start), 0) / slow.length;
    expect(fastAvg).toBeLessThan(slowAvg);
  });

  it('有音频时长时按音频等比缩放（语速不影响总时长）', () => {
    const fast = generateSrtCues(script, 30, { charsPerSecond: 8 });
    const slow = generateSrtCues(script, 30, { charsPerSecond: 3 });
    const fastTotal = fast[fast.length - 1]!.end;
    const slowTotal = slow[slow.length - 1]!.end;
    // 两者都以音频时长为准
    expect(fastTotal).toBeLessThanOrEqual(30);
    expect(slowTotal).toBeLessThanOrEqual(30);
  });

  it('无音频时长时也能生成合理的字幕', () => {
    const cues = generateSrtCues(script, 0);
    expect(cues.length).toBeGreaterThan(0);
    for (const c of cues) {
      // 单条时长（不是绝对结束时间）才受 maxDuration 约束
      const d = c.end - c.start;
      expect(c.end).toBeGreaterThan(c.start);
      expect(d).toBeLessThanOrEqual(6.5);
    }
  });
});

describe('toSrt', () => {
  it('格式符合 SRT 规范', () => {
    const cues = generateSrtCues('测试一句话。第二句话。', 6);
    const srt = toSrt(cues);

    // 第一条：序号 + 时间码 + 文本 + 空行
    expect(srt).toMatch(
      /^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/,
    );
    expect(srt).toContain('-->');
    expect(srt.endsWith('\n')).toBe(true);
  });

  it('序号连续', () => {
    const srt = toSrt(generateSrtCues('一。二。三。四。', 10));
    const indices = srt
      .split('\n')
      .filter((l) => /^\d+$/.test(l))
      .map(Number);
    expect(indices).toEqual([1, 2, 3, 4]);
  });

  it('buildSrt 是便捷入口', () => {
    const srt = buildSrt('一句话。', 3);
    expect(srt).toContain('00:00:00,000');
  });
});

describe('toAss', () => {
  it('包含 ASS 必需的段落头', () => {
    const cues = generateSrtCues('测试。', 5);
    const ass = toAss(cues);
    expect(ass).toContain('[Script Info]');
    expect(ass).toContain('[V4+ Styles]');
    expect(ass).toContain('[Events]');
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
  });

  it('Dialogue 行数与条目数一致', () => {
    const cues = generateSrtCues('一。二。三。', 8);
    const ass = toAss(cues);
    const dialogues = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(dialogues).toHaveLength(cues.length);
  });

  it('换行转成 ASS 的 \\N', () => {
    const cues = [{ index: 1, start: 0, end: 2, text: '第一行\n第二行' }];
    const ass = toAss(cues);
    expect(ass).toContain('\\N');
    expect(ass).not.toMatch(/Dialogue:.*\n.*第二行/);
  });

  it('自定义分辨率生效', () => {
    const ass = toAss([], { width: 1920, height: 1080 });
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
  });
});
