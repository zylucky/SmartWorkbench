import type { Pipeline } from '@shuzi/contracts';

/**
 * 内置管线库。
 *
 * MVP 阶段**不含数字人**：画面来源为「文生视频 API」或「素材库检索」。
 * 后期若接回数字人，只需新增一条 `one_stop_avatar` 管线，原有管线不受影响。
 *
 * 每条管线的 step 只声明「要什么能力」，具体走哪个服务商由路由链决定 ——
 * 所以「文案用 DeepSeek、配音用阿里 NLS、画面用 Seedance」可以随意组合。
 */

/**
 * 管线一：口播成片（无数字人）
 * 选题 → 文案 → 配音 → 画面 → 字幕 → 合成
 */
export const PIPELINE_ONE_STOP: Pipeline = {
  id: 'one_stop_speech',
  label: '一键口播成片',
  description: '从选题直接产出可发布的口播短视频。画面来自文生视频 API。',
  costRange: [13, 26],
  params: [
    {
      key: 'topic',
      label: '选题',
      type: 'textarea',
      required: true,
      placeholder: '例如：新手做自媒体第一个月最该做的三件事',
    },
    {
      key: 'style',
      label: '口播风格',
      type: 'select',
      required: false,
      defaultValue: '干货科普',
      options: [
        { label: '干货科普', value: '干货科普' },
        { label: '情绪共鸣', value: '情绪共鸣' },
        { label: '悬念钩子', value: '悬念钩子' },
        { label: '故事叙述', value: '故事叙述' },
      ],
    },
    {
      key: 'durationSec',
      label: '时长（秒）',
      type: 'number',
      required: false,
      defaultValue: 60,
    },
    {
      key: 'voiceId',
      label: '音色',
      type: 'text',
      required: false,
      helpText: '留空 = 用服务配置里的默认音色；也可填克隆音色 ID',
    },
    {
      key: 'aspectRatio',
      label: '画面比例',
      type: 'select',
      required: false,
      defaultValue: '9:16',
      options: [
        { label: '竖屏 9:16', value: '9:16' },
        { label: '横屏 16:9', value: '16:9' },
        { label: '方形 1:1', value: '1:1' },
      ],
    },
    {
      key: 'bgm',
      label: '背景音乐',
      type: 'text',
      required: false,
      placeholder: 'BGM 名称或 URL，留空则不加',
    },
  ],
  steps: [
    {
      id: 'script',
      capability: 'llm.chat',
      operation: 'generate_script',
      label: '生成文案',
      input: {
        topic: '{{ctx.topic}}',
        track: '{{ctx.track}}',
        style: '{{ctx.style}}',
        durationSec: '{{ctx.durationSec}}',
        platform: '{{ctx.platform}}',
      },
      depends: [],
      optional: false,
    },
    {
      id: 'voice',
      capability: 'tts.synthesize',
      operation: 'synthesize',
      label: '配音',
      input: { text: '{{steps.script.output}}', voiceId: '{{ctx.voiceId}}' },
      depends: ['script'],
      optional: false,
    },
    {
      id: 'visual',
      capability: 'video.generate',
      operation: 'textToVideo',
      label: '生成画面',
      // 云端模型单次只出 5-10 秒，长视频按句分段生成后拼接
      segment: {
        from: '{{steps.script.output}}',
        splitBy: 'sentence',
      },
      input: {
        prompt: '{{ctx.visualPrompt}}',
        aspectRatio: '{{ctx.aspectRatio}}',
      },
      depends: ['script'],
      optional: false,
    },
    {
      id: 'subtitle',
      capability: 'asr.transcribe',
      operation: 'transcribe',
      label: '生成字幕',
      input: { audioUrl: '{{steps.voice.output.url}}', withTimestamp: true },
      depends: ['voice'],
      // ASR 失败不阻断，可用脚本原文兜底
      optional: true,
    },
    {
      id: 'compose',
      capability: 'video.compose',
      operation: 'compose',
      label: '合成成片',
      input: {
        audioUrl: '{{steps.voice.output.url}}',
        visuals: '{{steps.visual.output}}',
        subtitle: '{{steps.subtitle.output}}',
        script: '{{steps.script.output}}',
        audioDuration: '{{steps.voice.output.durationSec}}',
        bgm: '{{ctx.bgm}}',
        aspectRatio: '{{ctx.aspectRatio}}',
      },
      depends: ['voice', 'visual'],
      optional: false,
    },
  ],
};

/**
 * 管线二：爆款复刻（从对标视频到成片）
 * 提文案 → 改写 → 配音 → 画面 → 合成
 */
export const PIPELINE_REPLICATE: Pipeline = {
  id: 'replicate_viral',
  label: '爆款复刻成片',
  description: '粘贴一条对标视频链接，解析其文案结构，改写后生成同款视频。',
  costRange: [13, 26],
  params: [
    {
      key: 'sourceUrl',
      label: '对标视频链接',
      type: 'text',
      required: true,
      placeholder: 'https://channels.weixin.qq.com/...',
    },
    {
      key: 'topic',
      label: '改写主题',
      type: 'textarea',
      required: false,
      placeholder: '留空则沿用原文案主题',
    },
    {
      key: 'style',
      label: '改写风格',
      type: 'select',
      required: false,
      defaultValue: '干货科普',
      options: [
        { label: '干货科普', value: '干货科普' },
        { label: '情绪共鸣', value: '情绪共鸣' },
        { label: '悬念钩子', value: '悬念钩子' },
      ],
    },
    {
      key: 'voiceId',
      label: '音色',
      type: 'text',
      required: false,
      helpText: '留空 = 用服务配置里的默认音色；也可填克隆音色 ID',
    },
    {
      key: 'aspectRatio',
      label: '画面比例',
      type: 'select',
      required: false,
      defaultValue: '9:16',
      options: [
        { label: '竖屏 9:16', value: '9:16' },
        { label: '横屏 16:9', value: '16:9' },
      ],
    },
  ],
  steps: [
    {
      id: 'extract',
      capability: 'content.extract',
      operation: 'extractCopy',
      label: '提取原文案',
      input: { url: '{{ctx.sourceUrl}}' },
      depends: [],
      optional: false,
    },
    {
      id: 'rewrite',
      capability: 'content.rewrite',
      operation: 'rewrite',
      label: '改写文案',
      input: {
        original: '{{steps.extract.output.text}}',
        topic: '{{ctx.topic}}',
        style: '{{ctx.style}}',
      },
      depends: ['extract'],
      optional: false,
    },
    {
      id: 'voice',
      capability: 'tts.synthesize',
      operation: 'synthesize',
      label: '配音',
      input: { text: '{{steps.rewrite.output}}', voiceId: '{{ctx.voiceId}}' },
      depends: ['rewrite'],
      optional: false,
    },
    {
      id: 'visual',
      capability: 'video.generate',
      operation: 'textToVideo',
      label: '生成画面',
      segment: { from: '{{steps.rewrite.output}}', splitBy: 'sentence' },
      input: { aspectRatio: '{{ctx.aspectRatio}}' },
      depends: ['rewrite'],
      optional: false,
    },
    {
      id: 'compose',
      capability: 'video.compose',
      operation: 'compose',
      label: '合成成片',
      input: {
        audioUrl: '{{steps.voice.output.url}}',
        visuals: '{{steps.visual.output}}',
        script: '{{steps.rewrite.output}}',
        bgm: '{{ctx.bgm}}',
      },
      depends: ['voice', 'visual'],
      optional: false,
    },
  ],
};

/**
 * 管线三：素材混剪（无 AI 画面生成，纯素材库）
 * 选题 → 文案 → 配音 → 素材匹配 → 合成
 * 最省成本，适合批量产量。
 */
export const PIPELINE_MIXCUT: Pipeline = {
  id: 'mixcut_batch',
  label: '素材混剪批量出片',
  description: '从本地素材库检索画面并混剪，不调用文生视频，成本最低。',
  costRange: [0.05, 0.1],
  params: [
    {
      key: 'topic',
      label: '选题',
      type: 'textarea',
      required: true,
    },
    {
      key: 'style',
      label: '风格',
      type: 'select',
      required: false,
      defaultValue: '干货科普',
      options: [
        { label: '干货科普', value: '干货科普' },
        { label: '情绪共鸣', value: '情绪共鸣' },
      ],
    },
    {
      key: 'voiceId',
      label: '音色',
      type: 'text',
      required: false,
      helpText: '留空 = 用服务配置里的默认音色；也可填克隆音色 ID',
    },
    {
      key: 'assetLibrary',
      label: '素材库目录',
      type: 'text',
      required: false,
      defaultValue: 'default',
      helpText: '服务端素材库标识',
    },
  ],
  steps: [
    {
      id: 'script',
      capability: 'llm.chat',
      operation: 'generate_script',
      label: '生成文案',
      input: { topic: '{{ctx.topic}}', style: '{{ctx.style}}' },
      depends: [],
      optional: false,
    },
    {
      id: 'voice',
      capability: 'tts.synthesize',
      operation: 'synthesize',
      label: '配音',
      input: { text: '{{steps.script.output}}', voiceId: '{{ctx.voiceId}}' },
      depends: ['script'],
      optional: false,
    },
    {
      id: 'match',
      capability: 'video.compose',
      operation: 'matchClips',
      label: '匹配素材',
      input: {
        script: '{{steps.script.output}}',
        library: '{{ctx.assetLibrary}}',
      },
      depends: ['script'],
      optional: false,
    },
    {
      id: 'compose',
      capability: 'video.compose',
      operation: 'compose',
      label: '合成成片',
      input: {
        audioUrl: '{{steps.voice.output.url}}',
        visuals: '{{steps.match.output}}',
        script: '{{steps.script.output}}',
        bgm: '{{ctx.bgm}}',
      },
      depends: ['voice', 'match'],
      optional: false,
    },
  ],
};

/**
 * 管线四：图文成片（小红书/公众号图文转视频）
 */
export const PIPELINE_ARTICLE_VIDEO: Pipeline = {
  id: 'article_to_video',
  label: '图文转视频',
  description: '把长文/公众号文章转成口播短视频。',
  costRange: [1.5, 4],
  params: [
    {
      key: 'sourceUrl',
      label: '文章链接',
      type: 'text',
      required: true,
    },
    {
      key: 'style',
      label: '风格',
      type: 'select',
      required: false,
      defaultValue: '干货科普',
      options: [
        { label: '干货科普', value: '干货科普' },
        { label: '故事叙述', value: '故事叙述' },
      ],
    },
    {
      key: 'voiceId',
      label: '音色',
      type: 'text',
      required: false,
      helpText: '留空 = 用服务配置里的默认音色；也可填克隆音色 ID',
    },
    {
      key: 'aspectRatio',
      label: '画面比例',
      type: 'select',
      required: false,
      defaultValue: '9:16',
      options: [
        { label: '竖屏 9:16', value: '9:16' },
        { label: '方形 1:1', value: '1:1' },
      ],
    },
  ],
  steps: [
    {
      id: 'extract',
      capability: 'content.extract',
      operation: 'extractCopy',
      label: '提取正文',
      input: { url: '{{ctx.sourceUrl}}' },
      depends: [],
      optional: false,
    },
    {
      id: 'outline',
      capability: 'llm.chat',
      operation: 'outline',
      label: '提炼大纲',
      input: { content: '{{steps.extract.output.text}}' },
      depends: ['extract'],
      optional: false,
    },
    {
      id: 'script',
      capability: 'llm.chat',
      operation: 'generate_script',
      label: '生成口播稿',
      input: { outline: '{{steps.outline.output}}', style: '{{ctx.style}}' },
      depends: ['outline'],
      optional: false,
    },
    {
      id: 'voice',
      capability: 'tts.synthesize',
      operation: 'synthesize',
      label: '配音',
      input: { text: '{{steps.script.output}}', voiceId: '{{ctx.voiceId}}' },
      depends: ['script'],
      optional: false,
    },
    {
      id: 'compose',
      capability: 'video.compose',
      operation: 'composeFromImages',
      label: '合成成片',
      input: {
        audioUrl: '{{steps.voice.output.url}}',
        script: '{{steps.script.output}}',
        imageRatio: '{{ctx.aspectRatio}}',
      },
      depends: ['voice'],
      optional: false,
    },
  ],
};

/**
 * 管线五：数字人口播成片（火山引擎 OmniHuman / 克隆数字人）。
 *
 * 与传统口播的差别只在「画面」：这里由数字人出镜，视频自带音频，
 * 因此最后一步就是 avatar.render，不再叠本地合成（避免二次混音）。
 *
 * 前置条件（缺一个都跑不通，前端会在步骤上标「缺少配置」）：
 *   1. 语音合成：且产物必须是**公网可访问的音频 URL**（OmniHuman 只收 URL）
 *   2. 数字人：火山 AK/SK + 人像图片 URL（或克隆形象 ID）
 *   3. 音频时长 < 60 秒（建议 ≤15 秒，超过效果明显下降）
 */
const PIPELINE_DIGITAL_HUMAN: Pipeline = {
  id: 'digital_human_speech',
  label: '数字人口播成片',
  description:
    '文案 → 配音 → 数字人出镜（火山 / 腾讯 / 阿里，按配置路由），适合口播账号',
  costRange: [0.8, 1.2],
  params: [
    {
      key: 'topic',
      label: '选题',
      type: 'textarea',
      required: true,
      placeholder: '一句话说明要讲什么',
    },
    {
      key: 'style',
      label: '口播风格',
      type: 'select',
      defaultValue: '干货科普',
      options: [
        { label: '干货科普', value: '干货科普' },
        { label: '情绪共鸣', value: '情绪共鸣' },
        { label: '悬念钩子', value: '悬念钩子' },
        { label: '故事叙述', value: '故事叙述' },
      ],
    },
    {
      key: 'durationSec',
      label: '时长（秒）',
      type: 'number',
      defaultValue: 15,
      helpText: '数字人接口要求音频 < 60 秒，建议 ≤15 秒以保证口型自然',
    },
    {
      key: 'voiceId',
      label: '音色',
      type: 'text',
      required: false,
      placeholder: '留空 = 用服务配置里的默认音色',
      helpText: '留空 = 用服务配置里的默认音色；也可填克隆音色 ID',
    },
    {
      key: 'imageUrl',
      label: '人像图片 URL',
      type: 'text',
      required: false,
      placeholder: 'https://.../portrait.jpg',
      helpText:
        '留空则使用数字人配置里填的图片；腾讯/阿里的形象由配置决定，忽略此项',
    },
    {
      key: 'prompt',
      label: '画面提示词',
      type: 'text',
      required: false,
      placeholder: '可选，如「自然微笑，轻微点头」',
    },
  ],
  steps: [
    {
      id: 'script',
      capability: 'llm.chat',
      operation: 'generate_script',
      label: '生成文案',
      input: {
        topic: '{{ctx.topic}}',
        style: '{{ctx.style}}',
        durationSec: '{{ctx.durationSec}}',
      },
      depends: [],
      optional: false,
    },
    {
      id: 'voice',
      capability: 'tts.synthesize',
      operation: 'synthesize',
      label: '配音',
      input: { text: '{{steps.script.output}}', voiceId: '{{ctx.voiceId}}' },
      depends: ['script'],
      optional: false,
    },
    {
      // 配音产物是 base64/本地文件；火山只收公网 URL，必须过一遍上传。
      // 腾讯/阿里支持文本驱动，音频上传失败时它们会退回用文案，因此这里
      // 标记为可选：启用对象存储时产出公网地址，未启用也能出片（降级）。
      id: 'upload',
      capability: 'storage.upload',
      operation: 'upload',
      label: '音频上传',
      input: {
        base64: '{{steps.voice.output.audioBase64}}',
        contentType: 'audio/mpeg',
        filename: 'voice.mp3',
      },
      depends: ['voice'],
      optional: true,
    },
    {
      id: 'avatar',
      capability: 'avatar.render',
      operation: 'renderVideo',
      label: '数字人出镜',
      input: {
        audioUrl: '{{steps.upload.output.url}}',
        // 文案兜底：腾讯/阿里可文本驱动，火山会自动忽略
        text: '{{steps.script.output}}',
        imageUrl: '{{ctx.imageUrl}}',
        prompt: '{{ctx.prompt}}',
      },
      depends: ['upload'],
      optional: false,
    },
  ],
};

export const BUILTIN_PIPELINES: Pipeline[] = [
  PIPELINE_ONE_STOP,
  PIPELINE_REPLICATE,
  PIPELINE_MIXCUT,
  PIPELINE_ARTICLE_VIDEO,
  PIPELINE_DIGITAL_HUMAN,
];

export function getPipeline(id: string): Pipeline | undefined {
  return BUILTIN_PIPELINES.find((p) => p.id === id);
}
