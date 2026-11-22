<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { MenuNode, RoleView } from '@shuzi/contracts';
import {
  createRole,
  deleteRole,
  fetchMenuTree,
  fetchRoles,
  updateRole,
} from '@/api/roles';
import { toastError } from '@/api/client';

/**
 * 角色与权限。
 *
 * 权限项来自后端菜单树（含动作节点），勾选即授予。
 * 超级管理员是内置角色，权限固定为全部，只允许改显示名。
 */
const roles = ref<RoleView[]>([]);
const menuTree = ref<MenuNode[]>([]);
const activeId = ref('');
const loading = ref(false);
const saving = ref(false);
const treeRef = ref();
const createTreeRef = ref();

const form = reactive({ name: '', description: '' });

const createVisible = ref(false);
const createForm = reactive({
  code: '',
  name: '',
  description: '',
  menuCodes: [] as string[],
});

const activeRole = computed(() =>
  roles.value.find((r) => r.id === activeId.value),
);
const isBuiltin = computed(() => activeRole.value?.isBuiltin === true);

const treeProps = { label: 'name', children: 'children' };

/**
 * 编辑区树：内置角色的节点禁用勾选。
 * el-tree 的 disabled 只能通过 props 里的函数逐节点控制，没有树级开关。
 */
const editTreeProps = computed(() => ({
  label: 'name',
  children: 'children',
  disabled: () => isBuiltin.value,
}));

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [roleList, tree] = await Promise.all([fetchRoles(), fetchMenuTree()]);
    roles.value = roleList;
    menuTree.value = tree;
    if (!activeId.value && roleList.length > 0) {
      activeId.value = roleList[0]?.id ?? '';
    }
    await applyActive();
  } catch (e) {
    toastError(e);
  } finally {
    loading.value = false;
  }
}

async function applyActive(): Promise<void> {
  const role = activeRole.value;
  if (!role) return;
  form.name = role.name;
  form.description = role.description;
  await nextTick();
  // 超级管理员展示全部勾选（不可改）
  const keys = role.isBuiltin
    ? collectAllCodes(menuTree.value)
    : role.menuCodes;
  treeRef.value?.setCheckedKeys(keys, false);
}

function collectAllCodes(nodes: MenuNode[]): string[] {
  const out: string[] = [];
  const walk = (list: MenuNode[]): void => {
    for (const n of list) {
      out.push(n.code);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

async function selectRole(id: string): Promise<void> {
  activeId.value = id;
  await applyActive();
}

async function save(): Promise<void> {
  const role = activeRole.value;
  if (!role) return;
  if (!form.name.trim()) {
    ElMessage.warning('请填写角色名称');
    return;
  }

  saving.value = true;
  try {
    const checked: string[] = treeRef.value?.getCheckedKeys() ?? [];
    await updateRole(role.id, {
      name: form.name.trim(),
      description: form.description.trim(),
      ...(role.isBuiltin ? {} : { menuCodes: checked }),
    });
    ElMessage.success('已保存');
    await load();
  } catch (e) {
    toastError(e);
  } finally {
    saving.value = false;
  }
}

function openCreate(): void {
  createForm.code = '';
  createForm.name = '';
  createForm.description = '';
  createForm.menuCodes = [];
  createVisible.value = true;
}

async function submitCreate(): Promise<void> {
  if (!/^[a-z0-9_]{2,32}$/.test(createForm.code)) {
    ElMessage.warning('角色标识需 2-32 位小写字母、数字或下划线');
    return;
  }
  if (!createForm.name.trim()) {
    ElMessage.warning('请填写角色名称');
    return;
  }
  saving.value = true;
  try {
    await createRole({
      code: createForm.code,
      name: createForm.name.trim(),
      description: createForm.description.trim(),
      menuCodes: createForm.menuCodes,
    });
    ElMessage.success('角色已创建');
    createVisible.value = false;
    await load();
  } catch (e) {
    toastError(e);
  } finally {
    saving.value = false;
  }
}

async function remove(): Promise<void> {
  const role = activeRole.value;
  if (!role) return;
  try {
    await ElMessageBox.confirm(
      `删除角色「${role.name}」？该角色下的账号需先调整角色才能删除。`,
      '删除角色',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await deleteRole(role.id);
    ElMessage.success('角色已删除');
    activeId.value = '';
    await load();
  } catch (e) {
    toastError(e);
  }
}

function leafCount(role: RoleView): number {
  return role.menuCodes.filter((c) => c.includes(':')).length;
}

onMounted(load);
</script>

<template>
  <div class="page">
    <header class="page-head">
      <div>
        <h1 class="title">角色权限</h1>
        <p class="sub">
          勾选菜单即授予权限，保存后立即生效；账号可挂多个角色，权限取并集。
        </p>
      </div>
      <el-button type="primary" @click="openCreate">新建角色</el-button>
    </header>

    <div v-loading="loading" class="layout">
      <aside class="role-list">
        <button
          v-for="r in roles"
          :key="r.id"
          class="role-item"
          :class="{ active: r.id === activeId }"
          type="button"
          @click="selectRole(r.id)"
        >
          <div class="role-line">
            <span class="role-name">{{ r.name }}</span>
            <el-tag v-if="r.isBuiltin" size="small" effect="plain">内置</el-tag>
          </div>
          <div class="role-meta">
            {{ r.code }} · {{ leafCount(r) }} 项权限 · {{ r.userCount }} 个账号
          </div>
        </button>
      </aside>

      <section v-if="activeRole" class="detail">
        <div class="detail-head">
          <div>
            <h2 class="detail-title">{{ activeRole.name }}</h2>
            <p class="detail-sub">{{ activeRole.code }}</p>
          </div>
          <el-button
            v-if="!activeRole.isBuiltin"
            type="danger"
            plain
            size="small"
            @click="remove"
          >
            删除角色
          </el-button>
        </div>

        <el-form label-position="top" class="detail-form">
          <el-form-item label="角色名称">
            <el-input v-model="form.name" />
          </el-form-item>
          <el-form-item label="说明">
            <el-input v-model="form.description" type="textarea" :rows="2" />
          </el-form-item>
        </el-form>

        <div class="perm-head">
          <span class="perm-title">菜单与操作权限</span>
          <span v-if="isBuiltin" class="perm-note">
            内置超管固定拥有全部权限，不可修改
          </span>
        </div>

        <el-tree
          ref="treeRef"
          class="perm-tree"
          :data="menuTree"
          :props="editTreeProps"
          node-key="code"
          show-checkbox
          default-expand-all
        >
          <template #default="{ data }">
            <span class="tree-node">
              <span class="tree-label">{{ data.name }}</span>
              <span v-if="data.type === 'action'" class="tree-tag">动作</span>
              <span class="tree-code">{{ data.code }}</span>
            </span>
          </template>
        </el-tree>

        <div class="detail-actions">
          <el-button type="primary" :loading="saving" @click="save"
            >保存</el-button
          >
          <el-button @click="applyActive">还原</el-button>
        </div>
      </section>
    </div>

    <el-dialog v-model="createVisible" title="新建角色" width="520px">
      <el-form label-position="top">
        <el-form-item label="角色标识（创建后不可改）">
          <el-input
            v-model="createForm.code"
            placeholder="如 editor、finance"
          />
        </el-form-item>
        <el-form-item label="角色名称">
          <el-input v-model="createForm.name" placeholder="如 内容编辑" />
        </el-form-item>
        <el-form-item label="说明">
          <el-input
            v-model="createForm.description"
            type="textarea"
            :rows="2"
          />
        </el-form-item>
        <el-form-item label="初始权限">
          <el-tree
            ref="createTreeRef"
            :data="menuTree"
            :props="treeProps"
            node-key="code"
            show-checkbox
            default-expand-all
            @check="
              () => {
                createForm.menuCodes = (createTreeRef?.getCheckedKeys() ??
                  []) as string[];
              }
            "
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate"
          >创建</el-button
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

.layout {
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: 16px;
  align-items: start;
}

.role-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.role-item {
  text-align: left;
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 12px 14px;
  cursor: pointer;
  transition:
    border-color 0.15s,
    background 0.15s;
}

.role-item:hover {
  border-color: #c9d4f5;
}

.role-item.active {
  border-color: #2b5aed;
  background: #f5f8ff;
}

.role-line {
  display: flex;
  align-items: center;
  gap: 6px;
}

.role-name {
  font-size: 15px;
  font-weight: 500;
  color: #1f2329;
}

.role-meta {
  margin-top: 4px;
  font-size: 13px;
  color: #8f959e;
}

.detail {
  background: #fff;
  border: 1px solid #e5e6eb;
  border-radius: 8px;
  padding: 18px 20px 20px;
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.detail-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.detail-sub {
  margin: 4px 0 0;
  font-size: 13px;
  color: #8f959e;
}

.detail-form {
  margin-top: 14px;
  max-width: 520px;
}

.perm-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin: 6px 0 8px;
}

.perm-title {
  font-size: 15px;
  font-weight: 500;
  color: #1f2329;
}

.perm-note {
  font-size: 13px;
  color: #8f959e;
}

.perm-tree {
  border: 1px solid #eef0f3;
  border-radius: 6px;
  padding: 8px;
  max-height: 360px;
  overflow: auto;
}

.tree-node {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.tree-label {
  font-size: 15px;
  color: #1f2329;
}

.tree-tag {
  font-size: 12px;
  color: #8f959e;
  border: 1px solid #e5e6eb;
  border-radius: 3px;
  padding: 0 4px;
}

.tree-code {
  font-size: 13px;
  color: #c0c4cc;
}

.detail-actions {
  margin-top: 16px;
  display: flex;
  gap: 8px;
}
</style>
