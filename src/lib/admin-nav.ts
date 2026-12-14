import { ADMIN_PERMISSIONS, type AdminPermission } from '@/lib/admin-permission-constants';
import {
  Activity,
  BriefcaseBusiness,
  Coins,
  CreditCard,
  Dna,
  FileSearch,
  HeartPulse,
  LayoutDashboard,
  Radio,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type AdminNavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  permission: AdminPermission;
};

export type AdminNavGroup = {
  id: string;
  label: string;
  items: AdminNavItem[];
};

export const adminNavGroups: AdminNavGroup[] = [
  {
    id: 'overview',
    label: '运营总览',
    items: [
      { label: '运营工作台', href: '/admin', icon: LayoutDashboard, permission: ADMIN_PERMISSIONS.dashboardRead },
      { label: '系统健康', href: '/admin/health', icon: HeartPulse, permission: ADMIN_PERMISSIONS.dashboardRead },
    ],
  },
  {
    id: 'students',
    label: '学员与简历',
    items: [
      { label: '学员与简历', href: '/admin/students', icon: Users, permission: ADMIN_PERMISSIONS.usersRead },
    ],
  },
  {
    id: 'jobs',
    label: '岗位与采集',
    items: [
      { label: '岗位库与审核', href: '/admin/jobs', icon: BriefcaseBusiness, permission: ADMIN_PERMISSIONS.jobsRead },
      { label: '采集同步', href: '/admin/jobs/sync', icon: Radio, permission: ADMIN_PERMISSIONS.jobsRead },
      { label: '字段质量', href: '/admin/quality', icon: Sparkles, permission: ADMIN_PERMISSIONS.dashboardRead },
    ],
  },
  {
    id: 'dna',
    label: '面试基因与审查',
    items: [
      { label: '基因与反馈审查', href: '/admin/dna', icon: Dna, permission: ADMIN_PERMISSIONS.dnaRead },
    ],
  },
  {
    id: 'finance',
    label: 'AI 用量与财务',
    items: [
      { label: 'AI 用量', href: '/admin/usage', icon: Activity, permission: ADMIN_PERMISSIONS.dashboardRead },
      { label: '积分调账', href: '/admin/credits', icon: Coins, permission: ADMIN_PERMISSIONS.usersRead },
      { label: '支付账单', href: '/admin/billing', icon: CreditCard, permission: ADMIN_PERMISSIONS.billingRead },
    ],
  },
  {
    id: 'system',
    label: '系统与审计',
    items: [
      { label: '系统设置', href: '/admin/settings', icon: Settings, permission: ADMIN_PERMISSIONS.configWrite },
      { label: '管理员账号', href: '/admin/accounts', icon: ShieldCheck, permission: ADMIN_PERMISSIONS.rolesWrite },
      { label: '审计日志', href: '/admin/audit', icon: FileSearch, permission: ADMIN_PERMISSIONS.auditRead },
    ],
  },
];

export const adminNavigation: AdminNavItem[] = adminNavGroups.flatMap((g) => g.items);

const TAB_ROUTES: Record<string, string> = {
  jobs: '/admin/jobs',
  'job-submissions': '/admin/jobs/review',
  'prefill-quality': '/admin/quality',
  'ai-usage': '/admin/usage',
  'service-health': '/admin/health',
  configs: '/admin/settings',
  logos: '/admin/settings',
  audit: '/admin/audit',
  analytics: '/admin',
  overview: '/admin',
  resumes: '/admin/students',
  applications: '/admin/students',
};

export function canonicalAdminPath(pathname: string, searchParams?: URLSearchParams): string {
  if (pathname === '/admin/dna-review') return '/admin/dna';
  if (pathname === '/admin/job-sync-dashboard' || pathname === '/admin/job-rotation') return '/admin/jobs/sync';
  if (pathname === '/admin') {
    const tab = searchParams?.get('tab');
    if (tab && TAB_ROUTES[tab]) return TAB_ROUTES[tab];
    return '/admin';
  }
  return pathname;
}

export function isAdminNavActive(pathname: string, searchParams: URLSearchParams, href: string): boolean {
  const current = canonicalAdminPath(pathname, searchParams);
  if (href === '/admin') return current === '/admin';
  if (href === '/admin/jobs') {
    return current === '/admin/jobs' || current.startsWith('/admin/jobs/review');
  }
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
  return { groupLabel: '运营总览', itemLabel: '运营工作台' };
}
