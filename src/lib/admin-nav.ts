import { ADMIN_PERMISSIONS, type AdminPermission } from '@/lib/admin-permission-constants';
import {
  BriefcaseBusiness,
  Coins,
  Dna,
  LayoutDashboard,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type AdminNavItem = {
  label: string;
  shortDesc: string;
  href: string;
  icon: LucideIcon;
  permission: AdminPermission;
  keywords: string[];
};

export type AdminNavGroup = {
  id: string;
  label: string;
  items: AdminNavItem[];
};

/**
 * Streamlined 6-workspace admin IA.
 * Former scattered pages (health, sync, review, usage, billing, accounts, audit)
 * are consolidated into lazy-loaded tabs inside these 6 core workspaces while
 * legacy URLs continue to redirect cleanly.
 */
export const adminNavGroups: AdminNavGroup[] = [
  {
    id: 'core',
    label: '核心运营',
    items: [
      {
        label: '运营总览',
        shortDesc: '核心指标、7 日趋势与服务健康脉搏',
        href: '/admin',
        icon: LayoutDashboard,
        permission: ADMIN_PERMISSIONS.dashboardRead,
        keywords: ['总览', '工作台', '健康', 'overview', 'health', 'dashboard'],
      },
      {
        label: '学员管理',
        shortDesc: '学员目录、简历分层、面试记录与积分发放',
        href: '/admin/students',
        icon: Users,
        permission: ADMIN_PERMISSIONS.usersRead,
        keywords: ['学员', '用户', '简历', 'students', 'users', 'resumes'],
      },
      {
        label: '岗位与采集',
        shortDesc: '在招岗位库、采集同步监控与投稿审核',
        href: '/admin/jobs',
        icon: BriefcaseBusiness,
        permission: ADMIN_PERMISSIONS.jobsRead,
        keywords: ['岗位', '采集', '同步', '审核', 'jobs', 'sync', 'review'],
      },
    ],
  },
  {
    id: 'ops',
    label: '质量与运维',
    items: [
      {
        label: '面试基因',
        shortDesc: '真实度低分反馈审查与企业 DNA 版本发布',
        href: '/admin/dna',
        icon: Dna,
        permission: ADMIN_PERMISSIONS.dnaRead,
        keywords: ['面试', '基因', '反馈', 'dna', 'interview'],
      },
      {
        label: '积分与财务',
        shortDesc: '积分账户调账、AI 成本用量与订单套餐',
        href: '/admin/credits',
        icon: Coins,
        permission: ADMIN_PERMISSIONS.usersRead,
        keywords: ['积分', '用量', '成本', '账单', '订单', 'credits', 'usage', 'billing'],
      },
      {
        label: '系统管理',
        shortDesc: '管理员权限、审计日志、企业 Logo 与豆包音色',
        href: '/admin/settings',
        icon: Settings,
        permission: ADMIN_PERMISSIONS.auditRead,
        keywords: ['系统', '设置', '账号', '权限', '审计', 'logo', '音色', '豆包', 'tts', 'voice', 'settings', 'accounts', 'audit'],
      },
    ],
  },
];

export const adminNavigation: AdminNavItem[] = adminNavGroups.flatMap((g) => g.items);

export type AdminQuickAction = {
  label: string;
  hint: string;
  href: string;
  permission: AdminPermission;
  keywords: string[];
};

export const adminQuickActions: AdminQuickAction[] = [
  { label: '运营总览与健康脉搏', hint: '/admin', href: '/admin', permission: ADMIN_PERMISSIONS.dashboardRead, keywords: ['总览', '健康', 'health'] },
  { label: '学员管理与简历', hint: '/admin/students', href: '/admin/students', permission: ADMIN_PERMISSIONS.usersRead, keywords: ['学员', '简历', 'students'] },
  { label: '在招岗位库', hint: '/admin/jobs', href: '/admin/jobs', permission: ADMIN_PERMISSIONS.jobsRead, keywords: ['岗位', 'jobs'] },
  { label: '采集同步监控', hint: '/admin/jobs?tab=sync', href: '/admin/jobs?tab=sync', permission: ADMIN_PERMISSIONS.jobsRead, keywords: ['采集', '同步', 'sync', 'collector'] },
  { label: '岗位投稿审核', hint: '/admin/jobs?tab=review', href: '/admin/jobs?tab=review', permission: ADMIN_PERMISSIONS.jobsRead, keywords: ['投稿', '审核', 'review'] },
  { label: '面试基因与反馈审查', hint: '/admin/dna', href: '/admin/dna', permission: ADMIN_PERMISSIONS.dnaRead, keywords: ['基因', '面试', 'dna'] },
  { label: '积分账户与调账', hint: '/admin/credits', href: '/admin/credits', permission: ADMIN_PERMISSIONS.usersRead, keywords: ['积分', '调账', 'credits'] },
  { label: 'AI 成本与调用用量', hint: '/admin/credits?tab=usage', href: '/admin/credits?tab=usage', permission: ADMIN_PERMISSIONS.dashboardRead, keywords: ['ai', '用量', 'token', 'usage'] },
  { label: '支付订单与套餐定价', hint: '/admin/credits?tab=billing', href: '/admin/credits?tab=billing', permission: ADMIN_PERMISSIONS.billingRead, keywords: ['订单', '支付', '套餐', 'billing'] },
  { label: '管理员账号管理', hint: '/admin/settings?tab=accounts', href: '/admin/settings?tab=accounts', permission: ADMIN_PERMISSIONS.rolesWrite, keywords: ['账号', '管理员', 'accounts'] },
  { label: '安全审计日志', hint: '/admin/settings?tab=audit', href: '/admin/settings?tab=audit', permission: ADMIN_PERMISSIONS.auditRead, keywords: ['审计', '日志', 'audit'] },
  { label: '企业 Logo 资产', hint: '/admin/settings?tab=logos', href: '/admin/settings?tab=logos', permission: ADMIN_PERMISSIONS.configWrite, keywords: ['logo', '企业', '商标'] },
  { label: '豆包音色控制台', hint: '/admin/settings?tab=voices', href: '/admin/settings?tab=voices', permission: ADMIN_PERMISSIONS.configWrite, keywords: ['豆包', '音色', '语音', '面试', 'tts', 'voices'] },
];

const LEGACY_MAP: Record<string, string> = {
  '/admin/health': '/admin',
  '/admin/quality': '/admin',
  '/admin/jobs/sync': '/admin/jobs',
  '/admin/jobs/review': '/admin/jobs',
  '/admin/job-sync-dashboard': '/admin/jobs',
  '/admin/job-rotation': '/admin/jobs',
  '/admin/dna-review': '/admin/dna',
  '/admin/usage': '/admin/credits',
  '/admin/billing': '/admin/credits',
  '/admin/accounts': '/admin/settings',
  '/admin/audit': '/admin/settings',
};

export function canonicalAdminPath(pathname: string, _searchParams?: URLSearchParams): string {
  return LEGACY_MAP[pathname] || pathname;
}

export function isAdminNavActive(pathname: string, searchParams: URLSearchParams, href: string): boolean {
  const current = canonicalAdminPath(pathname, searchParams);
  if (href === '/admin') return current === '/admin';
  return current === href || current.startsWith(`${href}/`);
}

export function findAdminNavMeta(pathname: string, searchParams: URLSearchParams): { groupLabel: string; itemLabel: string } {
  for (const group of adminNavGroups) {
    for (const item of group.items) {
      if (isAdminNavActive(pathname, searchParams, item.href)) {
        return { groupLabel: group.label, itemLabel: item.label };
      }
    }
  }
  return { groupLabel: '核心运营', itemLabel: '运营总览' };
}
