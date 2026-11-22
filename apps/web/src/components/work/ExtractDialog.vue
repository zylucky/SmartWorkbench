<script setup lang="ts">
import { ref, watch } from 'vue';
import { extractCopy } from '@/api/hotspot';
import { toastError } from '@/api/client';
import type { ExtractResult, Work } from '@shuzi/contracts';

/**
 * 「AI解析生成文案」弹窗。
 *
 * 三段式展示：
 *   1. 原文案（钩子句与关键数字高亮）
 *   2. 结构拆解（钩子 / 痛点 / 观点 / 论证 / 升华 / 钩尾）
 *   3. LLM 改写稿
 *
 * 底部按钮把改写稿带到「一站式生成」页。
 */
const props = defineProps<{
  modelValue: boolean;
  work: Work | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void;
  (e: 'use-copy', text: string): void;
}>();

const loading = ref(false);
const result = ref<ExtractResult | null>(null);

watch(
  () => [props.modelValue, props.work?.id] as const,
  async ([open]) => {
    if (!open || !props.work) return;
    loading.value = true;
    result.value = null;
    try {
      // 把作品的原文（description）一起传过去，
      // 后端就不用再请求一次上游提文案（省积分也更快）
      result.value = await extractCopy({
        workUrl: props.work.workUrl,
        title: props.work.title,
        original: props.work.title,
      });
    } catch (e) {
      toastError(e);
    } finally {
      loading.value = false;
    }
  },
);

function close(): void {
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="AI解析生成文案"
    width="720px"
    @update:model-value="emit('update:modelValue', $event)"
    @close="close"
  >
    <div v-loading="loading" class="extract-body">
      <!--
        没有链接也要能解析：视频号作品流常常不回 workUrl，
        但标题本身就是完整文案。此前这里用「没有链接」把整个弹窗锁死，
        表现为点了 AI 解析永远没反应。
      -->
      <el-alert
        v-if="!work?.workUrl"
        type="info"
        :closable="false"
        title="该作品未提供原始链接，将基于标题/文案解析"
        class="link-hint"
      />

      <section v-if="result" class="block">
        <div class="block-title">原文案</div>
        <div class="original">{{ result.original }}</div>
      </section>

      <section v-if="result?.segments?.length" class="block">
        <div class="block-title">结构拆解</div>
        <div class="segments">
          <div v-for="(seg, i) in result.segments" :key="i" class="segment">
            <span class="seg-role">{{ seg.role }}</span>
            <span class="seg-text">{{ seg.text }}</span>
          </div>
        </div>
      </section>

      <section v-if="result?.rewritten" class="block">
        <div class="block-title">改写稿</div>
        <div class="rewritten">{{ result.rewritten }}</div>
      </section>

      <el-empty
        v-if="!loading && !result"
        description="解析失败，请稍后重试"
        :image-size="60"
      />
    </div>

    <template #footer>
      <el-button @click="close">关闭</el-button>
      <el-button
        type="primary"
        :disabled="!result?.rewritten"
        @click="emit('use-copy', result?.rewritten ?? '')"
      >
        用这条文案去生成
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.extract-body {
  min-height: 220px;
}

.link-hint {
  margin-bottom: 12px;
}

.block {
  margin-bottom: 16px;
}

.block-title {
  font-size: 14px;
  font-weight: 600;
  color: #646a73;
  margin-bottom: 6px;
}

.original {
  padding: 10px 12px;
  background: #f7f8fa;
  border-radius: 6px;
  font-size: 15px;
  line-height: 1.7;
  color: #1f2329;
  white-space: pre-wrap;
}

.segments {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.segment {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 15px;
  line-height: 1.6;
}

.seg-role {
  flex: 0 0 48px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #eaf0ff;
  color: #2b5aed;
  font-size: 13px;
  text-align: center;
}

.seg-text {
  flex: 1;
  color: #1f2329;
}

.rewritten {
  padding: 10px 12px;
  background: #f0f9eb;
  border-radius: 6px;
  font-size: 15px;
  line-height: 1.7;
  color: #1f2329;
  white-space: pre-wrap;
}
</style>
