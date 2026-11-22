<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { AuditLogView } from '@shuzi/contracts';
import { fetchAuditLogs } from '@/api/audit';
import { toastError } from '@/api/client';

/**
 * 操作日志（只读）。
 *
 * 不提供删除入口 —— 审计日志可删就失去意义。
 * action 用前缀匹配，如输入 user 可筛出所有账号相关操作。
 */
const rows = ref<AuditLogView[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const action = ref('');
const actor = ref('');
const loading = ref(false);

/** 动作码 → 中文，未收录的直接显示原码，避免日志因为新增动作显示空白 */
const ACTION_LABELS: Record<string, string> = {
  login: '登录',
  'login.failed': '登录失败',
  logout: '退出登录',
  'password.change': '修改密码',
  'session.revoke': '踢下线（单设备）',
  'session.revoke_user': '踢下线（全部设备）',
  'user.create': '创建账号',
  'user.update': '修改账号',
  'user.delete': '删除账号',
  'user.reset_password': '重置密码',
  'role.create': '创建角色',
  'role.update': '修改角色权限',
  'role.delete': '删除角色',
};

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await fetchAuditLogs({
      page: page.value,
      pageSize: pageSize.value,
      action: action.value.trim() || undefined,
      actor: actor.value.trim() || undefined,
    });
    rows.value = res.items;
    total.value = res.pagination.total;
  } catch (e) {
    toastError(e);
  } finally {
    loading.value = false;
  }
}

function search(): void {
  page.value = 1;
  void load();
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function actionTone(a: string): 'success' | 'danger' | 'warning' | 'info' {
  if (a.includes('failed')) return 'danger';
  if (a.startsWith('user.') || a.startsWith('role.')) return 'warning';
  if (a === 'login' || a === 'logout') return 'success';
  return 'info';
}

function detailText(detail: unknown): string {
  if (!detail) return '';
  if (typeof detail === 'string') return detail;
  try {
    return Object.entries(detail as Record<string, unknown>)
      .map(
        ([k, v]) =>
          `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
      )
      .join(' · ');
  } catch {
    return '';
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1 class="title">操作日志</h1>
        <p class="sub">
          登录、账号与角色变更都会留痕，共
          {{ total }} 条。日志只读，不提供删除。
        </p>
      </div>
      <el-button text @click="load">刷新</el-button>
    </header>

    <div class="toolbar">
      <el-input
        v-model="actor"
        class="filter"
        placeholder="操作人（账号或 ID）"
        clearable
        @keyup.enter="search"
      />
      <el-input
        v-model="action"
        class="filter"
        placeholder="动作，如 login / user / role"
        clearable
        @keyup.enter="search"
      />
      <el-button type="primary" @click="search">查询</el-button>
    </div>

    <el-table v-loading="loading" :data="rows" class="table">
      <el-table-column label="时间" width="180">
        <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作人" width="140">
        <template #default="{ row }">{{ row.actorName || '—' }}</template>
      </el-table-column>
      <el-table-column label="动作" width="150">
        <template #default="{ row }">
          <el-tag :type="actionTone(row.action)" effect="plain" size="small">
            {{ ACTION_LABELS[row.action] ?? row.action }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="对象" width="120">
        <template #default="{ row }">
          {{ row.targetType || '—' }}
        </template>
      </el-table-column>
      <el-table-column label="详情" min-width="260">
        <template #default="{ row }">
          <span class="detail">{{ detailText(row.detail) || '—' }}</span>
          <div v-if="row.targetId" class="detail-id">{{ row.targetId }}</div>
        </template>
      </el-table-column>
      <el-table-column label="IP" width="140">
        <template #default="{ row }">{{ row.ip || '—' }}</template>
      </el-table-column>
    </el-table>

    <div class="pager">
      <el-pagination
        v-model:current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="prev, pager, next, total"
        background
        @current-change="load"
      />
    </div>
  </div>
</template>

<style scoped>
.page {
  padding: 20px 24px 32px;
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 16px;
}

.title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #1f2329;
}

.sub {
  margin: 6px 0 0;
  font-size: 14px;
  color: #8f959e;
}

.toolbar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.filter {
  width: 240px;
}

.table {
  border: 1px solid #e5e6eb;
  border-radius: 8px;
}

.detail {
  font-size: 14px;
  color: #4e5969;
}

.detail-id {
  font-size: 12px;
  color: #c0c4cc;
  margin-top: 2px;
}

.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}
</style>
