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
  options?: Array<{ label: string; value: string }>;
  secret?: boolean;
}

const props = defineProps<{
  field: SchemaFieldDef;
  modelValue: string | number | boolean | undefined;
  /** 模型下拉的候选值（仅 model 字段生效） */
  modelOptions?: string[];
  /** 已保存密钥掩码（仅 password 字段生效） */
  mask?: string;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', v: string | number | boolean): void;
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

function placeholderFor(): string {
  if (props.field.type === 'password') {
    return props.mask
      ? `已保存：${props.mask}，留空保持不变`
      : (props.field.placeholder ?? '留空表示保持原密钥不变');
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
      clearable
      :placeholder="field.placeholder"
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
  </div>
</template>

<style scoped>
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
</style>
