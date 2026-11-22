<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth';
import { ApiRequestError } from '@/api/client';

/**
 * 登录页。
 *
 * 没有注册入口 —— 账号只能由超管在「系统管理 → 账号管理」创建。
 * 记住的只是账号名，不保存密码（浏览器自己的密码管理器另说）。
 */
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const form = reactive({ username: '', password: '' });
const submitting = ref(false);
const errorText = ref('');

const REMEMBER_KEY = 'sw:last-username';

onMounted(() => {
  const remembered = localStorage.getItem(REMEMBER_KEY);
  if (remembered) form.username = remembered;
});

async function submit(): Promise<void> {
  errorText.value = '';
  if (!form.username.trim() || !form.password) {
    errorText.value = '请输入账号和密码';
    return;
  }

  submitting.value = true;
  try {
    const user = await auth.login({
      username: form.username.trim(),
      password: form.password,
    });
    localStorage.setItem(REMEMBER_KEY, user.username);

    if (user.mustChangePassword) {
      await router.replace({ name: 'change-password', query: { forced: '1' } });
      return;
    }

    const redirect = String(route.query.redirect ?? '');
    await router.replace(redirect || auth.firstAvailablePath());
  } catch (e) {
    errorText.value =
      e instanceof ApiRequestError ? e.message : '登录失败，请稍后重试';
    ElMessage.error(errorText.value);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <section class="brand">
        <div class="brand-logo">
          <svg
            width="34"
            height="34"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="25"
              height="25"
              rx="7"
              fill="#2B5AED"
            />
            <rect x="5.5" y="5.5" width="4" height="17" rx="1.5" fill="white" />
            <rect
              x="12"
              y="5.5"
              width="10.5"
              height="7"
              rx="1.5"
              fill="white"
              fill-opacity="0.92"
            />
            <rect
              x="12"
              y="15.5"
              width="10.5"
              height="7"
              rx="1.5"
              fill="white"
              fill-opacity="0.65"
            />
          </svg>
          <div>
            <div class="brand-cn">智能工作台</div>
            <div class="brand-en">SMART WORKBENCH</div>
          </div>
        </div>

        <h1 class="brand-title">内容生产，从热点到成片</h1>
        <p class="brand-desc">
          热点追踪、一站式生成、成片合成与服务配置，一个工作台完成。
        </p>

        <ul class="brand-points">
          <li><span class="dot" />多角色权限，按岗位开放菜单</li>
          <li><span class="dot" />服务商密钥加密存储，接口只回掩码</li>
          <li><span class="dot" />关键操作留痕，可追溯到人</li>
        </ul>
      </section>

      <section class="panel">
        <h2 class="panel-title">登录</h2>
        <p class="panel-sub">仅限已开通账号的团队成员</p>

        <el-form class="login-form" @submit.prevent="submit">
          <el-form-item label="账号">
            <el-input
              v-model="form.username"
              size="large"
              placeholder="请输入账号"
              autocomplete="username"
              :prefix-icon="'User'"
              @keyup.enter="submit"
            />
          </el-form-item>

          <el-form-item label="密码">
            <el-input
              v-model="form.password"
              type="password"
              size="large"
              placeholder="请输入密码"
              show-password
              autocomplete="current-password"
              :prefix-icon="'Lock'"
              @keyup.enter="submit"
            />
          </el-form-item>

          <div v-if="errorText" class="login-error">{{ errorText }}</div>

          <el-button
            class="login-btn"
            type="primary"
            size="large"
            :loading="submitting"
            native-type="submit"
          >
            登录
          </el-button>
        </el-form>

        <p class="panel-foot">
          没有账号或忘记密码，请联系超级管理员在「账号管理」中创建或重置。
        </p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f7fa;
  padding: 24px;
}

.login-card {
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  width: 100%;
  max-width: 920px;
  min-height: 520px;
  background: #fff;
  border-radius: 16px;
  border: 1px solid #e5e6eb;
  overflow: hidden;
}

.brand {
  padding: 48px 44px;
  background: linear-gradient(160deg, #eef3ff 0%, #f7f9ff 100%);
  display: flex;
  flex-direction: column;
}

.brand-logo {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-cn {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.brand-en {
  font-size: 10px;
  color: #8f959e;
  letter-spacing: 1.4px;
}

.brand-title {
  margin: 52px 0 14px;
  font-size: 28px;
  line-height: 1.4;
  font-weight: 600;
  color: #1f2329;
}

.brand-desc {
  margin: 0;
  font-size: 15px;
  line-height: 1.7;
  color: #646a73;
}

.brand-points {
  list-style: none;
  padding: 0;
  margin: 28px 0 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.brand-points li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: #646a73;
}

.dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: #2b5aed;
  flex: 0 0 4px;
}

.panel {
  padding: 56px 48px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.panel-title {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  color: #1f2329;
}

.panel-sub {
  margin: 8px 0 30px;
  font-size: 14px;
  color: #8f959e;
}

.login-form :deep(.el-form-item__label) {
  font-size: 14px;
  color: #646a73;
}

.login-error {
  margin: -4px 0 12px;
  font-size: 14px;
  color: #d54941;
}

.login-btn {
  width: 100%;
  margin-top: 4px;
}

.panel-foot {
  margin: 18px 0 0;
  font-size: 14px;
  line-height: 1.7;
  color: #8f959e;
}

@media (max-width: 760px) {
  .login-card {
    grid-template-columns: 1fr;
    min-height: auto;
  }
  .brand {
    display: none;
  }
  .panel {
    padding: 36px 24px;
  }
}
</style>
