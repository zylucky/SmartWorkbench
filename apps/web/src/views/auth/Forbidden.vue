<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

/** 403：已登录但没有该页面权限 */
const router = useRouter();
const auth = useAuthStore();
</script>

<template>
  <div class="fb-page">
    <div class="fb-card">
      <div class="fb-code">403</div>
      <h1 class="fb-title">没有访问权限</h1>
      <p class="fb-desc">
        当前账号的角色未获得该页面的权限。如需使用，请联系超级管理员在
        「系统管理 → 角色权限」中调整。
      </p>
      <div class="fb-actions">
        <el-button
          type="primary"
          @click="router.replace(auth.firstAvailablePath())"
        >
          返回可访问页面
        </el-button>
        <el-button text @click="router.back()">返回上一页</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fb-page {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.fb-card {
  max-width: 460px;
  text-align: center;
}

.fb-code {
  font-size: 44px;
  font-weight: 600;
  color: #c9cdd4;
  letter-spacing: 2px;
}

.fb-title {
  margin: 8px 0 10px;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.fb-desc {
  margin: 0 0 22px;
  font-size: 15px;
  line-height: 1.8;
  color: #646a73;
}

.fb-actions {
  display: flex;
  justify-content: center;
  gap: 8px;
}
</style>
