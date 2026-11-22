import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { PasswordService } from './password.service';
import { MENU_SEED, ROLE_SEED, flattenMenuCodes } from './menu-seed';

/**
 * 认证体系初始化。
 *
 * 在应用启动后执行，幂等：
 * - 菜单：按 code upsert，改了名称/顺序会同步到库里；
 * - 角色：只补不覆盖 —— 管理员在页面上调过的权限不会被重启冲掉；
 * - 超管：已有账号就跳过，绝不会重置密码。
 *
 * 生产环境若缺少 SUPER_ADMIN_USERNAME / SUPER_ADMIN_PASSWORD，
 * 直接启动失败：宁可起不来，也不能出现「无超管可用」或「默认弱口令」。
 */
@Injectable()
export class AuthBootstrap {
  private readonly logger = new Logger(AuthBootstrap.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly config: ConfigService,
  ) {}

  async bootstrap(): Promise<void> {
    const menuIds = await this.syncMenus();
    await this.syncRoles(menuIds);
    await this.ensureSuperAdmin();
  }

  /** 递归同步菜单树，返回 code → id */
  private async syncMenus(): Promise<Map<string, string>> {
    const codeToId = new Map<string, string>();

    const walk = async (
      nodes: typeof MENU_SEED,
      parentId: string | null,
    ): Promise<void> => {
      for (const node of nodes) {
        const data = {
          code: node.code,
          name: node.name,
          path: node.path ?? '',
          icon: node.icon ?? '',
          sort: node.sort,
          type: node.type,
          parentId,
        };
        const menu = await this.prisma.menu.upsert({
          where: { code: node.code },
          create: data,
          update: data,
        });
        codeToId.set(node.code, menu.id);
        if (node.children) await walk(node.children, menu.id);
      }
    };

    await walk(MENU_SEED, null);
    return codeToId;
  }

  private async syncRoles(codeToId: Map<string, string>): Promise<void> {
    const allCodes = flattenMenuCodes();

    for (const seed of ROLE_SEED) {
      const existing = await this.prisma.role.findUnique({
        where: { code: seed.code },
      });

      const role =
        existing ??
        (await this.prisma.role.create({
          data: {
            code: seed.code,
            name: seed.name,
            description: seed.description,
            isBuiltin: seed.isBuiltin,
          },
        }));

      if (existing) {
        this.logger.log(`角色「${role.name}」已存在，保留现有权限配置`);
        continue;
      }

      const codes = seed.isBuiltin ? allCodes : seed.menuCodes;
      const menuIds = codes
        .map((c) => codeToId.get(c))
        .filter((id): id is string => Boolean(id));

      await this.prisma.roleMenu.createMany({
        data: menuIds.map((menuId) => ({ roleId: role.id, menuId })),
        skipDuplicates: true,
      });
      this.logger.log(
        `已创建内置角色「${role.name}」，授权 ${menuIds.length} 项`,
      );
    }
  }

  private async ensureSuperAdmin(): Promise<void> {
    const superRole = await this.prisma.role.findUnique({
      where: { code: 'super_admin' },
    });
    if (!superRole) {
      throw new Error('super_admin 角色缺失，认证体系初始化失败');
    }

    const existingAdmin = await this.prisma.userRole.findFirst({
      where: { roleId: superRole.id },
      include: { user: true },
    });
    if (existingAdmin) {
      if (existingAdmin.user.status !== 'active') {
        this.logger.warn(
          `超管账号「${existingAdmin.user.username}」当前为禁用状态，请及时启用`,
        );
      }
      return;
    }

    const username = (
      this.config.get<string>('SUPER_ADMIN_USERNAME') ?? ''
    ).trim();
    const configuredPassword =
      this.config.get<string>('SUPER_ADMIN_PASSWORD') ?? '';

    let password = configuredPassword;
    let generated = false;

    if (!username || !password) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          '生产环境必须设置 SUPER_ADMIN_USERNAME 与 SUPER_ADMIN_PASSWORD（至少 12 位）',
        );
      }
      password = this.passwords.generate(18);
      generated = true;
      this.logger.warn(
        '未配置 SUPER_ADMIN_*，已生成临时超管账号（仅开发环境）',
      );
    }

    if (password.length < 12) {
      throw new Error('SUPER_ADMIN_PASSWORD 长度不足 12 位');
    }

    const adminUsername = username || 'admin';

    const user = await this.prisma.user.create({
      data: {
        username: adminUsername,
        displayName: '超级管理员',
        passwordHash: await this.passwords.hash(password),
        status: 'active',
        /**
         * 只有「随机生成」的密码才强制首登改密。
         * 环境变量里显式配置的密码视为管理员有意设定，
         * 不强制（否则每次重建库都要先走一遍改密流程，本地开发很烦）。
         */
        mustChangePassword: generated,
        roles: { create: [{ roleId: superRole.id }] },
      },
    });

    this.logger.log(
      `已创建超管账号「${user.username}」${
        generated ? '（首次登录需修改密码）' : ''
      }`,
    );
    if (generated) {
      // 开发环境把临时密码打到日志里，方便直接登录
      this.logger.warn(`开发环境临时超管密码：${password}  ← 登录后请立即修改`);
    }
  }
}
