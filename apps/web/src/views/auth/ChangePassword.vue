<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth';
import { ApiRequestError } from '@/api/client';

/**
 * 修改密码。
 *
 * 两种进入方式：
 * - 首次登录/被重置后强制改密（forced=1，不给返回入口）
 * - 用户从右上角主动进入（可返回工作台）
 *
 * 改密成功后后端会踢掉其它设备，当前会话保留。
 */
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const forced = computed(
  () => route.query.forced === '1' || auth.user?.mustChangePassword === true,
);

const form = reactive({ oldPassword: '', newPassword: '', confirm: '' });
const submitting = ref(false);
const errorText = ref('');

async function submit(): Promise<void> {
  errorText.value = '';

  if (form.newPassword.length < 12) {
    errorText.value = '新密码至少 12 位';
    return;
  }
  if (form.newPassword !== form.confirm) {
    errorText.value = '两次输入的新密码不一致';
    return;
  }
  if (form.newPassword === form.oldPassword) {
    errorText.value = '新密码不能与原密码相同';
    return;
  }

  submitting.value = true;
  try {
    await auth.changePassword(form.oldPassword, form.newPassword);
    ElMessage.success('密码已更新');
    await router.replace(auth.firstAvailablePath());
  } catch (e) {
    errorText.value =
      e instanceof ApiRequestError ? e.message : '修改失败，请稍后重试';
    ElMessage.error(errorText.value);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="cp-page">
    <div class="cp-card">
      <h1 class="cp-title">{{ forced ? '设置新密码' : '修改密码' }}</h1>
      <p class="cp-sub">
        {{
          forced
            ? '当前为初始密码或已被管理员重置，需修改后才能使用工作台。'
            : '修改后其它设备会被强制下线，当前设备保持登录。'
        }}
      </p>

      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="原密码">
          <el-input
            v-model="form.oldPassword"
            type="password"
            show-password
            size="large"
            autocomplete="current-password"
          />
        </el-form-item>
        <el-form-item label="新密码（至少 12 位）">
          <el-input
            v-model="form.newPassword"
            type="password"
            show-password
            size="large"
            autocomplete="new-password"
          />
        </el-form-item>
        <el-form-item label="确认新密码">
          <el-input
            v-model="form.confirm"
            type="password"
            show-password
            size="large"
            autocomplete="new-password"
            @keyup.enter="submit"
          />
        </el-form-item>

        <div v-if="errorText" class="cp-error">{{ errorText }}</div>

        <el-button
          type="primary"
          size="large"
          class="cp-btn"
          :loading="submitting"
          native-type="submit"
        >
          保存并继续
        </el-button>

        <el-button
          v-if="!forced"
          text
          class="cp-back"
          @click="router.push(auth.firstAvailablePath())"
        >
          返回工作台
        </el-button>
      </el-form>
    </div>
  </div>
</template>

<style scoped>
.cp-page {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f7fa;
  padding: 24px;
}

.cp-card {
  width: 100%;
  max-width: 420px;
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 14px;
  padding: 36px 32px;
}

.cp-title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.cp-sub {
  margin: 8px 0 24px;
  font-size: 12px;
  line-height: 1.7;
  color: #8f959e;
}

.cp-error {
  margin: -6px 0 12px;
  font-size: 12px;
  color: #d54941;
}

.cp-btn {
  width: 100%;
}

.cp-back {
  width: 100%;
  margin: 8px 0 0;
  color: #646a73;
}
</style>
