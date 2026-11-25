<script setup lang="ts">
import { computed } from 'vue';

/**
 * 动态表单的单个字段控件（由后端 schema 驱动）。
 *
 * 抽出来的目的：基础区和高级区要渲染同一套控件，
 * 复制两份模板以后必然改一处漏一处。
 *
 * 特殊规则：
 * - key 为 model 的字段渲染成可搜索/可自定义的下拉（配合服务商预设的模型清单）；
 * - password 字段永远是密码控件，并带掩码回显。
 */
export interface SchemaFieldDef {
  key: string;
  label: string;
  type: 'text' | 'password' | 'select' | 'switch' | 'textarea' | 'number';
  required?: boolean;
  placeholder?: string;
  helpText?: string;
  options?: Array<{
    label: string;
    value: string;
    link?: string;
    /** 只在另一个字段取到指定值时出现（音色/模型随服务商过滤） */
    when?: { field: string; values: string[] };
  }>;
  secret?: boolean;
  /** 去哪获取这个值（控制台页面） */
  link?: { label: string; url: string };
  /** 候选值可由后端实时拉取 */
  dynamicOptions?: boolean;
  /** 允许输入候选项之外的值，默认允许 */
  allowCustom?: boolean;
}

const props = defineProps<{
  field: SchemaFieldDef;
  modelValue: string | number | boolean | undefined;
  /** 模型下拉的候选值（仅 model 字段生效） */
  modelOptions?: string[];
  /** 已保存密钥掩码（仅 password 字段生效） */
  mask?: string;
  /** 正在拉取云端候选值 */
  remoteLoading?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: string | number | boolean): void;
  /** 请求父组件去云端拉取候选值 */
  (e: 'fetch-options'): void;
}>();

/** model 字段用下拉；其它保持 schema 原类型 */
const isModelSelect = computed(
  () => props.field.key === 'model' && props.field.type === 'text',
);

const options = computed<string[]>(() => {
  const current = typeof props.modelValue === 'string' ? props.modelValue : '';
  const list = props.modelOptions ?? [];
  return current && !list.includes(current) ? [current, ...list] : list;
});

/**
 * 密钥框占位文案。
 *
 * 已保存过 → 提示掩码 + 「留空不变」；
 * 还没保存过（新建实例）→ 别再说「留空保持不变」，那会让人以为不用填。
 */
/** 下拉选中项自带的开通入口（多服务商字段用） */
const optionLink = computed(() => {
  if (props.field.type !== 'select') return undefined;
  const current = String(props.modelValue ?? '');
  return props.field.options?.find((o) => o.value === current)?.link;
});

/** 字段级链接兜底：选中项没有链接时用字段自己的 */
const helpLink = computed(() => {
  if (optionLink.value) {
    return { url: optionLink.value, label: '前往服务商控制台' };
  }
  return props.field.link ?? null;
});

function placeholderFor(): string {
  if (props.field.type === 'password') {
    // 掩码已经在下方绿字里展示，占位只提示「留空=不改」
    return props.mask
      ? '留空保持不变，如需更换直接输入新值'
      : (props.field.placeholder ?? '输入密钥（保存后只显示掩码）');
  }
  return props.field.placeholder ?? '';
}
</script>

<template>
  <div class="sf">
    <!-- 模型：可搜索 + 可自定义输入 -->
    <el-select
      v-if="isModelSelect"
      class="sf-control"
      :model-value="(modelValue as string) ?? ''"
      filterable
      allow-create
      default-first-option
      clearable
      :placeholder="field.placeholder ?? '选择或输入模型名'"
      @update:model-value="emit('update:modelValue', $event as string)"
    >
      <el-option v-for="m in options" :key="m" :label="m" :value="m" />
    </el-select>

    <el-select
      v-else-if="field.type === 'select'"
      class="sf-control"
      :model-value="(modelValue as string) ?? ''"
      filterable
      :allow-create="field.allowCustom !== false"
      default-first-option
      clearable
      :placeholder="field.placeholder ?? '选择或输入自定义值'"
      @update:model-value="emit('update:modelValue', $event as string)"
    >
      <el-option
        v-for="o in field.options ?? []"
        :key="o.value"
        :label="o.label"
        :value="o.value"
      />
    </el-select>

    <el-input-number
      v-else-if="field.type === 'number'"
      class="sf-control"
      :model-value="(modelValue as number) ?? undefined"
      :placeholder="field.placeholder"
      @update:model-value="emit('update:modelValue', $event as number)"
    />

    <el-switch
      v-else-if="field.type === 'switch'"
      :model-value="Boolean(modelValue)"
      @update:model-value="emit('update:modelValue', $event as boolean)"
    />

    <el-input
      v-else-if="field.type === 'textarea'"
      type="textarea"
      :rows="3"
      :model-value="(modelValue as string) ?? ''"
      :placeholder="field.placeholder"
      @update:model-value="emit('update:modelValue', $event as string)"
    />

    <el-input
      v-else-if="field.type === 'password'"
      type="password"
      show-password
      :model-value="(modelValue as string) ?? ''"
      :placeholder="placeholderFor()"
      @update:model-value="emit('update:modelValue', $event as string)"
    />

    <el-input
      v-else
      :model-value="(modelValue as string) ?? ''"
      :placeholder="field.placeholder"
      @update:model-value="emit('update:modelValue', $event as string)"
    />

    <div v-if="field.type === 'password' && mask" class="secret-mask">
      <el-icon class="secret-mask-icon"><CircleCheckFilled /></el-icon>
      当前密钥 {{ mask }} 已保存，留空表示保持不变
    </div>
    <div v-if="field.helpText" class="help">{{ field.helpText }}</div>
    <button
      v-if="field.dynamicOptions"
      type="button"
      class="sf-fetch"
      :disabled="remoteLoading"
      @click="emit('fetch-options')"
    >
      {{ remoteLoading ? '拉取中…' : '拉取云端列表' }}
    </button>
    <a
      v-if="helpLink"
      class="sf-link"
      :href="helpLink.url"
      target="_blank"
      rel="noreferrer noopener"
    >
      {{ helpLink.label }} ↗
    </a>
  </div>
</template>

<style scoped>
/**
 * 关键：`.sf` 是 el-form-item 内容区（display:flex）的 flex 项，
 * 默认 `flex: 0 1 auto` 会按内容收缩 —— 文本输入因为自带最小宽度看不出来，
 * 但 el-select 会被压到只剩箭头宽度，选中值直接被裁掉。
 * 这里显式撑满，所有控件宽度才一致。
 */
.sf {
  width: 100%;
}

.sf-control {
  width: 100%;
}

.secret-mask {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 12px;
  color: #2f9e6e;
}

.secret-mask-icon {
  font-size: 13px;
}

.help {
  margin-top: 2px;
  font-size: 12px;
  color: #8f959e;
  line-height: 1.5;
}

.sf-fetch {
  margin-top: 2px;
  margin-right: 10px;
  padding: 0;
  font-size: 12px;
  color: #2f6bff;
  background: none;
  border: none;
  cursor: pointer;
}

.sf-fetch:disabled {
  color: #a0a6ad;
  cursor: default;
}

.sf-fetch:hover:not(:disabled) {
  text-decoration: underline;
}

.sf-link {
  display: inline-block;
  margin-top: 2px;
  font-size: 12px;
  color: #2f6bff;
  text-decoration: none;
}

.sf-link:hover {
  text-decoration: underline;
}
</style>
