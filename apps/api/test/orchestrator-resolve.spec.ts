import { describe, expect, it } from 'vitest';
import {
  resolveTemplateValue,
  type StepResult,
} from '../src/modules/generation/orchestrator.service';

/**
 * 管线模板取值。
 *
 * 线上真实故障：配音步骤报「待合成文本为空」——
 * `{{steps.script.output}}` 被解析成了 output.output（undefined），
 * 而不是产出本体。约定是「路径相对步骤结果对象」：
 * output → 产出本体，output.url → 产出的 url 字段。
 */
describe('resolveTemplateValue', () => {
  const results = new Map<string, StepResult>([
    [
      'script',
      {
        stepId: 'script',
        capability: 'llm.chat',
        operation: 'generate_script',
        output: '第一句口播稿。',
        status: 'success',
        durationMs: 1,
      },
    ],
    [
      'voice',
      {
        stepId: 'voice',
        capability: 'tts.synthesize',
        operation: 'synthesize',
        output: {
          url: '/abs/storage/uploads/voice.mp3',
          durationSec: 5,
          size: 1024,
        },
        status: 'success',
        durationMs: 1,
      },
    ],
    [
      'broken',
      {
        stepId: 'broken',
        capability: 'tts.synthesize',
        operation: 'synthesize',
        output: null,
        status: 'failed',
        durationMs: 1,
      },
    ],
  ]);

  it('{{steps.x.output}} 取产出本体（字符串文案）', () => {
    expect(resolveTemplateValue('{{steps.script.output}}', results, {})).toBe(
      '第一句口播稿。',
    );
  });

  it('{{steps.x.output.字段}} 取产出里的字段', () => {
    expect(
      resolveTemplateValue('{{steps.voice.output.url}}', results, {}),
    ).toBe('/abs/storage/uploads/voice.mp3');
    expect(
      resolveTemplateValue('{{steps.voice.output.durationSec}}', results, {}),
    ).toBe(5);
  });

  it('{{ctx.x}} 取运行入参', () => {
    expect(
      resolveTemplateValue('{{ctx.topic}}', results, { topic: '三件事' }),
    ).toBe('三件事');
  });

  it('非模板字符串原样返回，缺失步骤返回 undefined', () => {
    expect(resolveTemplateValue('固定文本', results, {})).toBe('固定文本');
    expect(resolveTemplateValue('{{steps.nope.output}}', results, {})).toBe(
      undefined,
    );
    expect(
      resolveTemplateValue('{{steps.broken.output}}', results, {}),
    ).toBeNull();
  });
});
