<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { RoleView, UserView } from '@shuzi/contracts';
import {
  createUser,
  deleteUser,
  fetchUsers,
  resetUserPassword,
  updateUser,
} from '@/api/users';
import { fetchRoles } from '@/api/roles';
import { toastError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

/**
 * 账号管理。
 *
 * 没有注册入口：新成员由超管在这里创建，初始密码交给本人后
 * 首次登录会被强制改密。
 */
const auth = useAuthStore();

const rows = ref<UserView[]>([]);
const roles = ref<RoleView[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const keyword = ref('');
const loading = ref(false);

const dialogVisible = ref(false);
const editing = ref<UserView | null>(null);
const submitting = ref(false);
const form = reactive({
  username: '',
  displayName: '',
  password: '',
  roleIds: [] as string[],
  mustChangePassword: true,
});

const resetVisible = ref(false);
const resetTarget = ref<UserView | null>(null);
const resetPassword = ref('');

const dialogTitle = computed(() =>
  editing.value ? `编辑账号 · ${editing.value.username}` : '新建账号',
);

async function load(): Promise<void> {
  loading.value = true;
  try {
    const res = await fetchUsers({
      keyword: keyword.value.trim() || undefined,
      page: page.value,
      pageSize: pageSize.value,
    });
    rows.value = res.items;
    total.value = res.pagination.total;
  } catch (e) {
    toastError(e);
  } finally {
    loading.value = false;
  }
}

async function loadRoles(): Promise<void> {
  try {
    roles.value = await fetchRoles();
  } catch {
    // 没有 system:role 权限时角色列表拿不到，页面其余功能仍可用
    roles.value = [];
  }
}

onMounted(async () => {
  await Promise.all([load(), loadRoles()]);
});

function openCreate(): void {
  editing.value = null;
  form.username = '';
  form.displayName = '';
  form.password = '';
  form.roleIds = [];
  form.mustChangePassword = true;
  dialogVisible.value = true;
}

function openEdit(row: UserView): void {
  editing.value = row;
  form.username = row.username;
  form.displayName = row.displayName;
  form.password = '';
  form.roleIds = row.roles.map((r) => r.id);
  form.mustChangePassword = row.mustChangePassword;
  dialogVisible.value = true;
}

function validate(): string {
  if (!editing.value) {
    if (!/^[a-zA-Z0-9_.-]{3,64}$/.test(form.username.trim())) {
      return '账号需 3-64 位，仅限字母、数字、下划线、点、短横线';
    }
    if (form.password.length < 12) return '初始密码至少 12 位';
  }
  if (!form.displayName.trim()) return '请填写姓名';
  if (form.roleIds.length === 0) return '请至少分配一个角色';
  return '';
}

async function submit(): Promise<void> {
  const err = validate();
  if (err) {
    ElMessage.warning(err);
    return;
  }

  submitting.value = true;
  try {
    if (editing.value) {
      await updateUser(editing.value.id, {
        displayName: form.displayName.trim(),
        roleIds: form.roleIds,
      });
      ElMessage.success('已保存');
    } else {
      await createUser({
        username: form.username.trim(),
        displayName: form.displayName.trim(),
        password: form.password,
        roleIds: form.roleIds,
        mustChangePassword: form.mustChangePassword,
      });
      ElMessage.success('账号已创建，请把初始密码交给本人');
    }
    dialogVisible.value = false;
    await load();
  } catch (e) {
    toastError(e);
  } finally {
    submitting.value = false;
  }
}

async function toggleStatus(row: UserView): Promise<void> {
  const next = row.status === 'active' ? 'disabled' : 'active';
  const label = next === 'disabled' ? '禁用' : '启用';
  try {
    await ElMessageBox.confirm(
      next === 'disabled'
        ? `禁用后「${row.displayName}」会立即被踢下线，且无法再登录。`
        : `启用后「${row.displayName}」可以重新登录。`,
      `${label}账号`,
      { type: 'warning', confirmButtonText: label, cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await updateUser(row.id, { status: next });
    ElMessage.success(`已${label}`);
    await load();
  } catch (e) {
    toastError(e);
  }
}

function openReset(row: UserView): void {
  resetTarget.value = row;
  resetPassword.value = '';
  resetVisible.value = true;
}

async function submitReset(): Promise<void> {
  if (!resetTarget.value) return;
  if (resetPassword.value.length < 12) {
    ElMessage.warning('新密码至少 12 位');
    return;
  }
  submitting.value = true;
  try {
    await resetUserPassword(resetTarget.value.id, resetPassword.value);
    ElMessage.success('密码已重置，该账号所有设备已下线');
    resetVisible.value = false;
  } catch (e) {
    toastError(e);
  } finally {
    submitting.value = false;
  }
}

async function remove(row: UserView): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除后「${row.displayName}」的账号与登录会话会一并清除，此操作不可恢复。`,
      '删除账号',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }

  try {
    await deleteUser(row.id);
    ElMessage.success('账号已删除');
    await load();
  } catch (e) {
    toastError(e);
  }
}

function roleLabel(row: UserView): string {
  return row.roles.map((r) => r.name).join('、') || '—';
}

function formatTime(value?: string): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function isSelf(row: UserView): boolean {
  return row.id === auth.user?.id;
}
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1 class="title">账号管理</h1>
        <p class="sub">
          共
          {{ total }}
          个账号。无注册入口，新成员由这里创建；禁用或重置密码会立即踢下线。
        </p>
      </div>
      <el-button type="primary" @click="openCreate">新建账号</el-button>
    </header>

    <div class="toolbar">
      <el-input
        v-model="keyword"
        placeholder="搜索账号或姓名"
        clearable
        class="search"
        :prefix-icon="'Search'"
        @keyup.enter="((page = 1), load())"
        @clear="((page = 1), load())"
      />
      <el-button @click="((page = 1), load())">查询</el-button>
      <el-button text @click="load">刷新</el-button>
    </div>

    <el-table v-loading="loading" :data="rows" class="table" row-key="id">
      <el-table-column label="账号" min-width="150">
        <template #default="{ row }">
          <div class="cell-main">{{ row.username }}</div>
          <div class="cell-sub">{{ row.displayName }}</div>
        </template>
      </el-table-column>
      <el-table-column label="角色" min-width="140">
        <template #default="{ row }">{{ roleLabel(row) }}</template>
      </el-table-column>
      <el-table-column label="状态" width="110">
        <template #default="{ row }">
          <el-tag
            :type="row.status === 'active' ? 'success' : 'info'"
            effect="plain"
            size="small"
          >
            {{ row.status === 'active' ? '正常' : '已禁用' }}
          </el-tag>
          <el-tag
            v-if="row.mustChangePassword"
            type="warning"
            effect="plain"
            size="small"
            class="tag-gap"
          >
            待改密
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="最后登录" min-width="180">
        <template #default="{ row }">
          <div class="cell-main">{{ formatTime(row.lastLoginAt) }}</div>
          <div v-if="row.lastLoginIp" class="cell-sub">
            IP {{ row.lastLoginIp }}
          </div>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="250" fixed="right">
        <template #default="{ row }">
          <div class="row-actions">
            <el-button link type="primary" @click="openEdit(row)"
              >编辑</el-button
            >
            <el-button link type="primary" @click="openReset(row)"
              >重置密码</el-button
            >
            <el-button
              link
              :type="row.status === 'active' ? 'warning' : 'success'"
              :disabled="isSelf(row)"
              @click="toggleStatus(row)"
            >
              {{ row.status === 'active' ? '禁用' : '启用' }}
            </el-button>
            <el-button
              link
              type="danger"
              :disabled="isSelf(row)"
              @click="remove(row)"
            >
              删除
            </el-button>
          </div>
        </template>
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

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="480px">
      <el-form label-position="top">
        <el-form-item label="账号">
          <el-input
            v-model="form.username"
            :disabled="Boolean(editing)"
            placeholder="字母、数字、下划线，3-64 位"
          />
        </el-form-item>
        <el-form-item label="姓名">
          <el-input v-model="form.displayName" placeholder="用于审计日志显示" />
        </el-form-item>
        <el-form-item v-if="!editing" label="初始密码（至少 12 位）">
          <el-input v-model="form.password" type="password" show-password />
        </el-form-item>
        <el-form-item label="角色">
          <el-select
            v-model="form.roleIds"
            multiple
            class="full"
            placeholder="选择角色"
          >
            <el-option
              v-for="r in roles"
              :key="r.id"
              :label="`${r.name}（${r.code}）`"
              :value="r.id"
            />
          </el-select>
          <div v-if="roles.length === 0" class="hint">
            未能读取角色列表（当前账号可能没有「角色权限」权限）
          </div>
        </el-form-item>
        <el-form-item v-if="!editing">
          <el-checkbox v-model="form.mustChangePassword">
            首次登录强制修改密码（推荐）
          </el-checkbox>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submit"
          >保存</el-button
        >
      </template>
    </el-dialog>

    <el-dialog v-model="resetVisible" title="重置密码" width="420px">
      <p class="dialog-tip">
        为「{{
          resetTarget?.displayName
        }}」设置新密码。重置后该账号所有设备会立即下线，
        并且下次登录需再次修改密码。
      </p>
      <el-input
        v-model="resetPassword"
        type="password"
        show-password
        placeholder="新密码，至少 12 位"
      />
      <template #footer>
        <el-button @click="resetVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submitReset"
          >确认重置</el-button
        >
      </template>
    </el-dialog>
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
  gap: 16px;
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
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.search {
  width: 260px;
}

.table {
  border: 1px solid #e5e6eb;
  border-radius: 8px;
}

.cell-main {
  font-size: 15px;
  color: #1f2329;
}

.cell-sub {
  font-size: 13px;
  color: #8f959e;
  margin-top: 2px;
}

.tag-gap {
  margin-left: 4px;
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.full {
  width: 100%;
}

.hint,
.dialog-tip {
  font-size: 14px;
  color: #8f959e;
  line-height: 1.7;
}

.dialog-tip {
  margin: 0 0 12px;
}
</style>
