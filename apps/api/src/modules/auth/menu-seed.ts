/**
 * 菜单与权限种子。
 *
 * 设计取舍：菜单和权限码写在代码里，启动时幂等同步进库，
 * 后台只负责「给角色勾选」，不提供菜单增删。
 *
 * 理由：菜单是跟着前端路由走的，线上凭空加一条菜单会没有对应页面；
 * 而权限码是接口守卫的契约，允许后台乱加只会产生永远无法命中的死权限。
 */

export type MenuType = 'menu' | 'action';

export interface MenuSeed {
  code: string;
  name: string;
  path?: string;
  icon?: string;
  sort: number;
  type: MenuType;
  children?: MenuSeed[];
}

/**
 * 完整菜单树。
 *
 * code 即权限码（父节点 system 除外，它只是分组，不参与接口校验）。
 * 前端拿到的树会按角色权限裁剪，父节点只要有任一子节点被授权就会保留。
 */
export const MENU_SEED: MenuSeed[] = [
  {
    code: 'hotspot:view',
    name: '热点追踪',
    path: '/hotspot',
    icon: 'TrendCharts',
    sort: 10,
    type: 'menu',
    children: [
      {
        code: 'hotspot:analyze',
        name: 'AI 解析文案',
        sort: 11,
        type: 'action',
      },
    ],
  },
  {
    code: 'generation:run',
    name: '一站式生成',
    path: '/generation',
    icon: 'MagicStick',
    sort: 20,
    type: 'menu',
  },
  {
    code: 'compose:view',
    name: '成片',
    path: '/compose',
    icon: 'VideoCamera',
    sort: 30,
    type: 'menu',
    children: [
      { code: 'compose:run', name: '合成与发布', sort: 31, type: 'action' },
    ],
  },
  {
    code: 'settings:view',
    name: '服务配置',
    path: '/settings',
    icon: 'Setting',
    sort: 40,
    type: 'menu',
    children: [
      {
        code: 'settings:write',
        name: '修改配置与密钥',
        sort: 41,
        type: 'action',
      },
    ],
  },
  {
    code: 'system',
    name: '系统管理',
    icon: 'Tools',
    sort: 90,
    type: 'menu',
    children: [
      {
        code: 'system:user',
        name: '账号管理',
        path: '/system/users',
        icon: 'User',
        sort: 91,
        type: 'menu',
      },
      {
        code: 'system:role',
        name: '角色权限',
        path: '/system/roles',
        icon: 'Key',
        sort: 92,
        type: 'menu',
      },
      {
        code: 'system:audit',
        name: '操作日志',
        path: '/system/audit',
        icon: 'Document',
        sort: 93,
        type: 'menu',
      },
    ],
  },
];

/** 把树拍平成 code 列表，便于比对 */
export function flattenMenuCodes(nodes: MenuSeed[] = MENU_SEED): string[] {
  const out: string[] = [];
  const walk = (list: MenuSeed[]): void => {
    for (const n of list) {
      out.push(n.code);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/** 内置角色定义 */
export interface RoleSeed {
  code: string;
  name: string;
  description: string;
  /** true = 权限固定为全部菜单，不允许后台修改 */
  isBuiltin: boolean;
  /** 初始化时授予的权限码；isBuiltin 时忽略，直接给全量 */
  menuCodes: string[];
}

export const ROLE_SEED: RoleSeed[] = [
  {
    code: 'super_admin',
    name: '超级管理员',
    description: '拥有全部权限，不可删除、不可修改权限范围',
    isBuiltin: true,
    menuCodes: ['*'],
  },
  {
    code: 'operator',
    name: '运营',
    description: '日常内容生产：热点、生成、成片；可看配置但不可修改密钥',
    isBuiltin: false,
    menuCodes: [
      'hotspot:view',
      'hotspot:analyze',
      'generation:run',
      'compose:view',
      'compose:run',
      'settings:view',
    ],
  },
  {
    code: 'viewer',
    name: '只读',
    description: '只能浏览数据与配置，不能发起任何写操作',
    isBuiltin: false,
    menuCodes: ['hotspot:view', 'compose:view', 'settings:view'],
  },
];
