import { ADMIN_PERMISSIONS, type AdminPermission } from '@/lib/admin-permission-constants';
import {
  Activity,
  BarChart3,
  BriefcaseBusiness,
  Coins,
  Dna,
  FileSpreadsheet,
  Mic2,
  Radio,
  Receipt,
  Shield,
  Users,
  Video,
  type LucideIcon,
} from 'lucide-react';

export type OpsViewId =
  | 'overview'
  | 'traffic'
  | 'students'
  | 'jobs'
  | 'sync'
  | 'reports'
  | 'interviews'
  | 'dna'
  | 'voices'
  | 'credits'
  | 'billing'
  | 'system';

export interface OpsRouteState {
  view: OpsViewId;
  sub?: string;
  studentId?: string;
  sessionId?: number;
}

export interface OpsNavItem {
  id: OpsViewId;
  label: string;
  shortDesc: string;
  href: string;
  icon: LucideIcon;
  permissions: AdminPermission[];
  shortcut: string;
  prefetchUrls: string[];
  keywords: string[];
}

export interface OpsNavSection {
  id: string;
  label: string;
  items: OpsNavItem[];
}

export const OPS_NAV_SECTIONS: OpsNavSection[] = [
  {
    id: 'operations',
    label: '日常运营',
    items: [
      {
        id: 'overview',
        label: '全局监控',
        shortDesc: '核心业务指标、趋势图与 24h 服务健康',
        href: '/admin',
        icon: Activity,
        permissions: [ADMIN_PERMISSIONS.dashboardRead],
        shortcut: '1',
        prefetchUrls: [
          '/api/admin/analytics?range=7d',
          '/api/admin/traffic?days=7&recentLimit=60',
          '/api/admin/service-health?range=24h',
        ],
        keywords: ['总览', '监控', '健康', '趋势', '流量', '访客', 'ip', 'uv', 'pv', 'overview', 'health', 'dashboard', 'traffic'],
      },
      {
        id: 'traffic',
        label: '流量分析',
        shortDesc: '24h 进站与使用时段热力图、双时区、留存、渠道归因、搜索词与加载速度',
        href: '/admin/traffic',
        icon: BarChart3,
        permissions: [ADMIN_PERMISSIONS.dashboardRead],
        shortcut: '',
        prefetchUrls: ['/api/admin/traffic/deep?range=30d'],
        keywords: ['流量', '时段', '热力图', '进站', '时区', '留存', '渠道', '跳出率', '搜索词', '投递点击', '速度', 'rum', 'traffic', 'heatmap', 'analytics'],
      },
      {
        id: 'students',
        label: '学员中心',
        shortDesc: '学员检索、360° 档案抽屉、简历与快捷发积分',
        href: '/admin/students',
        icon: Users,
        permissions: [ADMIN_PERMISSIONS.usersRead],
        shortcut: '2',
        prefetchUrls: ['/api/admin/students?page=1&pageSize=25&sort=recent_activity'],
        keywords: ['学员', '用户', '简历', '网申', 'students', 'users', 'resumes'],
      },
      {
        id: 'jobs',
        label: '在招岗位库',
        shortDesc: '52 万岗位高速检索、行内编辑与新增上架',
        href: '/admin/jobs',
        icon: BriefcaseBusiness,
        permissions: [ADMIN_PERMISSIONS.jobsRead],
        shortcut: '3',
        prefetchUrls: ['/api/jobs?limit=25&offset=0&status=active'],
        keywords: ['岗位', '职位', '编辑', 'jobs', 'catalog'],
      },
      {
        id: 'sync',
        label: '采集与投稿',
        shortDesc: '各企业采集通道健康触发与用户投稿审核',
        href: '/admin/jobs?tab=sync',
        icon: Radio,
        permissions: [ADMIN_PERMISSIONS.jobsRead],
        shortcut: '4',
        prefetchUrls: [
          '/api/admin/job-sync-dashboard?status=all&sort=status&page=1&pageSize=30',
          '/api/admin/job-submissions?page=1&pageSize=20&status=pending',
        ],
        keywords: ['采集', '同步', '爬虫', '投稿', '审核', 'sync', 'review'],
      },
      {
        id: 'reports',
        label: '每日报表',
        shortDesc: '每日新增岗位单表 Excel 自动邮件推送与历史下载',
        href: '/admin/reports',
        icon: FileSpreadsheet,
        permissions: [ADMIN_PERMISSIONS.jobsRead],
        shortcut: '0',
        prefetchUrls: ['/api/admin/daily-job-report'],
        keywords: ['报表', '日报', '邮件', 'excel', 'xlsx', '推送', 'report', 'email'],
      },
    ],
  },
  {
    id: 'ai_interview',
    label: 'AI 面试与语音',
    items: [
      {
        id: 'interviews',
        label: '模拟面试观测',
        shortDesc: '全量学员模拟面试记录、流失诊断、语音报错与逐句对话复盘',
        href: '/admin/interviews',
        icon: Video,
        permissions: [ADMIN_PERMISSIONS.usersRead],
        shortcut: '',
        prefetchUrls: [
          '/api/admin/interviews?page=1&pageSize=25&outcome=all&days=all&language=all&mode=all',
        ],
        keywords: ['模拟面试', '面试观测', '面试记录', '对话', '复盘', '流失', 'asr', 'mock', 'interview', 'transcript'],
      },
      {
        id: 'dna',
        label: '面试基因台',
        shortDesc: '低分面试对话回放与企业 DNA 实时编辑发布',
        href: '/admin/dna',
        icon: Dna,
        permissions: [ADMIN_PERMISSIONS.dnaRead, ADMIN_PERMISSIONS.feedbackRead],
        shortcut: '5',
        prefetchUrls: ['/api/admin/dna-feedback?status=pending_review'],
        keywords: ['基因', '面试', '反馈', 'dna', 'interview', 'feedback'],
      },
      {
        id: 'voices',
        label: '豆包音色台',
        shortDesc: '豆包 Seed TTS 3.0 实时试听、增删与启停控制',
        href: '/admin/settings?tab=voices',
        icon: Mic2,
        permissions: [ADMIN_PERMISSIONS.configWrite],
        shortcut: '6',
        prefetchUrls: ['/api/admin/voices'],
        keywords: ['豆包', '音色', '语音', '试听', 'tts', 'voice', 'doubao'],
      },
    ],
  },
  {
    id: 'finance_system',
    label: '计费与系统',
    items: [
      {
        id: 'credits',
        label: '积分与单价',
        shortDesc: '极速发放积分、账户流水预留与功能计费单价',
        href: '/admin/credits',
        icon: Coins,
        permissions: [ADMIN_PERMISSIONS.usersRead, ADMIN_PERMISSIONS.configWrite],
        shortcut: '7',
        prefetchUrls: ['/api/admin/credits'],
        keywords: ['积分', '发积分', '调账', '单价', 'credits', 'ledger'],
      },
      {
        id: 'billing',
        label: 'AI 成本与订单',
        shortDesc: '模型 Token 费用聚合、CSV 导出、订单与充值套餐',
        href: '/admin/credits?tab=usage',
        icon: Receipt,
        permissions: [ADMIN_PERMISSIONS.dashboardRead, ADMIN_PERMISSIONS.billingRead],
        shortcut: '8',
        prefetchUrls: ['/api/admin/ai-usage?limit=50', '/api/admin/billing?limit=100'],
        keywords: ['成本', '用量', 'token', '订单', '支付', '套餐', 'usage', 'billing'],
      },
      {
        id: 'system',
        label: '系统与安全',
        shortDesc: '管理员白名单权限、企业高清 Logo 与审计日志',
        href: '/admin/settings',
        icon: Shield,
        permissions: [
          ADMIN_PERMISSIONS.rolesWrite,
          ADMIN_PERMISSIONS.auditRead,
          ADMIN_PERMISSIONS.configWrite,
        ],
        shortcut: '9',
        prefetchUrls: ['/api/admin/accounts', '/api/admin/audit-logs?page=1&pageSize=20'],
        keywords: ['系统', '管理员', '账号', '权限', 'logo', '审计', '日志', 'settings', 'audit'],
      },
    ],
  },
];

export const OPS_NAV_ITEMS: OpsNavItem[] = OPS_NAV_SECTIONS.flatMap((s) => s.items);

export function parseOpsLocation(pathname: string, search: string): OpsRouteState {
  const cleanPath = pathname.replace(/\/+$/, '') || '/admin';
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const tab = params.get('tab') || '';

  if (cleanPath === '/admin/traffic') return { view: 'traffic' };
  if (cleanPath.startsWith('/admin/students/')) {
    const rawId = cleanPath.slice('/admin/students/'.length).split('/')[0];
    return {
      view: 'students',
      studentId: rawId ? decodeURIComponent(rawId) : undefined,
      sub: tab || 'overview',
    };
  }
  if (cleanPath === '/admin/students') return { view: 'students' };

  if (cleanPath === '/admin/reports') {
    return { view: 'reports' };
  }
  if (cleanPath === '/admin/quality') {
    return { view: 'sync', sub: 'quality' };
  }
  if (cleanPath === '/admin/jobs/sync' || cleanPath === '/admin/job-sync-dashboard' || cleanPath === '/admin/job-rotation') {
    return { view: 'sync', sub: 'channels' };
  }
  if (cleanPath === '/admin/jobs/review') {
    return { view: 'sync', sub: 'submissions' };
  }
  if (cleanPath === '/admin/jobs') {
    if (tab === 'sync') return { view: 'sync', sub: 'channels' };
    if (tab === 'review') return { view: 'sync', sub: 'submissions' };
    if (tab === 'quality') return { view: 'sync', sub: 'quality' };
    return { view: 'jobs' };
  }

  if (cleanPath === '/admin/interviews') {
    const rawSid = params.get('session');
    const sid = rawSid && /^\d+$/.test(rawSid) ? Number(rawSid) : undefined;
    return { view: 'interviews', sessionId: sid };
  }

  if (cleanPath === '/admin/dna' || cleanPath === '/admin/dna-review') {
    return { view: 'dna', sub: tab || 'pending_review' };
  }

  if (cleanPath === '/admin/usage') return { view: 'billing', sub: 'usage' };
  if (cleanPath === '/admin/billing') return { view: 'billing', sub: 'orders' };
  if (cleanPath === '/admin/credits') {
    if (tab === 'usage') return { view: 'billing', sub: 'usage' };
    if (tab === 'billing') return { view: 'billing', sub: 'orders' };
    return { view: 'credits' };
  }

  if (cleanPath === '/admin/accounts') return { view: 'system', sub: 'accounts' };
  if (cleanPath === '/admin/audit') return { view: 'system', sub: 'audit' };
  if (cleanPath === '/admin/settings') {
    if (tab === 'voices') return { view: 'voices' };
    if (tab === 'logos') return { view: 'system', sub: 'logos' };
    if (tab === 'audit') return { view: 'system', sub: 'audit' };
    return { view: 'system', sub: 'accounts' };
  }

  return { view: 'overview' };
}

export function buildOpsUrl(route: OpsRouteState): string {
  switch (route.view) {
    case 'overview':
      return '/admin';
    case 'traffic':
      return '/admin/traffic';
    case 'students':
      if (route.studentId) {
        const base = `/admin/students/${encodeURIComponent(route.studentId)}`;
        return route.sub && route.sub !== 'overview' ? `${base}?tab=${encodeURIComponent(route.sub)}` : base;
      }
      return '/admin/students';
    case 'jobs':
      return '/admin/jobs';
    case 'sync':
      if (route.sub === 'quality') return '/admin/quality';
      return route.sub === 'submissions' ? '/admin/jobs?tab=review' : '/admin/jobs?tab=sync';
    case 'reports':
      return '/admin/reports';
    case 'interviews':
      return route.sessionId ? `/admin/interviews?session=${route.sessionId}` : '/admin/interviews';
    case 'dna':
      return '/admin/dna';
    case 'voices':
      return '/admin/settings?tab=voices';
    case 'credits':
      return '/admin/credits';
    case 'billing':
      return route.sub === 'orders' ? '/admin/credits?tab=billing' : '/admin/credits?tab=usage';
    case 'system':
      if (route.sub === 'logos') return '/admin/settings?tab=logos';
      if (route.sub === 'audit') return '/admin/settings?tab=audit';
      return '/admin/settings';
    default:
      return '/admin';
  }
}

export type AdminQuickAction = {
  id: string;
  label: string;
  hint: string;
  route: OpsRouteState;
  permissions: AdminPermission[];
  keywords: string[];
};

export const OPS_QUICK_ACTIONS: AdminQuickAction[] = [
  ...OPS_NAV_ITEMS.map((item) => ({
    id: `nav:${item.id}`,
    label: item.label,
    hint: item.shortDesc,
    route: { view: item.id } as OpsRouteState,
    permissions: item.permissions,
    keywords: item.keywords,
  })),
  {
    id: 'sub:quality',
    label: '字段完整度体检矩阵',
    hint: '按来源下钻查看 9 核心字段与企业画像覆盖率',
    route: { view: 'sync', sub: 'quality' },
    permissions: [ADMIN_PERMISSIONS.jobsRead],
    keywords: ['质量', '体检', '完整度', '字段', 'quality', 'coverage', 'matrix'],
  },
  {
    id: 'sub:submissions',
    label: '岗位投稿审核队列',
    hint: '批准或驳回用户提交的新岗位',
    route: { view: 'sync', sub: 'submissions' },
    permissions: [ADMIN_PERMISSIONS.jobsRead],
    keywords: ['投稿', '审核', 'submissions', 'review'],
  },
  {
    id: 'sub:orders',
    label: '支付订单与充值套餐定价',
    hint: '查看订单流水、退款与调整套餐价格',
    route: { view: 'billing', sub: 'orders' },
    permissions: [ADMIN_PERMISSIONS.billingRead],
    keywords: ['订单', '支付', '套餐', '退款', 'orders', 'plans'],
  },
  {
    id: 'sub:logos',
    label: '企业高清 Logo 资产库',
    hint: '检索并替换 5,000+ 家企业官方 Logo',
    route: { view: 'system', sub: 'logos' },
    permissions: [ADMIN_PERMISSIONS.configWrite],
    keywords: ['logo', '企业', '图标', '商标'],
  },
  {
    id: 'sub:audit',
    label: '安全审计操作日志',
    hint: '追溯所有管理员写操作与脱敏记录',
    route: { view: 'system', sub: 'audit' },
    permissions: [ADMIN_PERMISSIONS.auditRead],
    keywords: ['审计', '安全', '日志', 'audit'],
  },
];
