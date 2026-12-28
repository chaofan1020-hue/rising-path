'use client';

import { useState } from 'react';
import { Coins, RefreshCw, Users } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { StudentIdentity } from '@/components/admin/student-identity';
import {
  FUNNEL_STAGE_META,
  formatPlatformDuration,
} from '@/components/admin/ops-student-telemetry-card';
import { formatPathLabel } from '@/components/admin/ops-traffic-widgets';
import { useOpsRouter } from '@/components/admin-shell';
import { useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { identityFromDirectoryRow } from '@/lib/admin-student-identity';
import type {
  StudentDurationSource,
  StudentFunnelStage,
  StudentPresenceStatus,
} from '@/lib/admin-student-telemetry';

type StudentRow = {
  user_id: string;
  public_code?: string;
  display_name: string;
  resume_name?: string | null;
  email_local?: string | null;
  email_domain?: string | null;
  avatar_url?: string | null;
  school_name?: string | null;
  preferred_region?: string | null;
  career_stage?: string | null;
  created_at: string;
  resume_count: number;
  application_count: number;
  interview_count: number;
  ai_call_count: number;
  total_tokens: number;
  last_activity_at: string;
  last_sign_in_at?: string | null;
  last_seen_at?: string | null;
  telemetry?: {
    estimated_minutes: number;
    tracked_minutes?: number;
    duration_source?: StudentDurationSource;
    active_days: number;
    session_count: number;
    voice_minutes: number;
    favorites_count: number;
    ats_opt_count: number;
    paid_amount_minor: number;
    funnel_stage: StudentFunnelStage;
    top_feature: string | null;
    is_online_now?: boolean;
    presence_status?: StudentPresenceStatus;
    last_seen_at?: string | null;
    last_login_at?: string | null;
    last_ip?: string | null;
    last_ip_masked?: string | null;
    last_location?: string | null;
    last_path?: string | null;
    last_device_type?: string | null;
    visit_count_30d?: number;
  } | null;
};

const PAGE_SIZE = 25;
const fmt = (v: number) => new Intl.NumberFormat('zh-CN').format(Number(v || 0));

function relativeTime(value: string) {
  const delta = Date.now() - new Date(value).getTime();
  const minutes = Math.round(delta / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(value).toLocaleDateString('zh-CN');
}

function shortDateTime(value: string | null | undefined): string {
  if (!value) return '';
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function OpsStudentsView() {
  const { openStudent } = useOpsRouter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent_activity');

  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE),
    sort,
  });
  if (search) params.set('search', search);

  const query = useAdminQuery<{ data: StudentRow[]; meta?: { total?: number } }>(
    `/api/admin/students?${params.toString()}`,
  );

  const students = query.data?.data || [];
  const total = Number(query.data?.meta?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const onlineOnPage = students.filter((s) => s.telemetry?.is_online_now).length;

  return (
    <AdminPageShell
      title="学员中心"
      description="实时查看每位学员的在线状态、平台使用时长、登录归属地与行为漏斗；点击任意行滑出 360° 完整档案"
      permission={ADMIN_PERMISSIONS.usersRead}
      refreshing={query.refreshing}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <OpsSearchInput
            value={search}
            onChange={(next) => {
              setPage(1);
              setSearch(next);
            }}
            placeholder="搜姓名、邮箱前缀、学校或编号…"
            className="w-60"
          />
          <select
            value={sort}
            onChange={(e) => {
              setPage(1);
              setSort(e.target.value);
            }}
            className="ops-select"
          >
            <option value="recent_activity">按最近活跃</option>
            <option value="usage_duration">按使用时长</option>
            <option value="ai_usage">按 AI 调用量</option>
            <option value="resumes">按简历数量</option>
            <option value="interviews">按面试场次</option>
          </select>
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {query.error ? <AdminBanner tone="error" message={query.error} /> : null}

        <AdminSectionCard
          noPadding
          title={`注册学员目录（${fmt(total)}）`}
          description="融合前景实测活跃时长、登录访问与业务会话，点开档案可查看访问轨迹、14 日活跃曲线与功能进度"
          actions={
            onlineOnPage > 0 ? (
              <AdminStatusPill label={`当前页在线 ${onlineOnPage} 人`} tone="emerald" pulse />
            ) : undefined
          }
        >
          {query.initialLoading ? (
            <AdminTableSkeleton rows={10} cols={8} />
          ) : students.length === 0 ? (
            <AdminEmptyState icon={<Users className="h-5 w-5" />} title="没有匹配的学员记录" />
          ) : (
            <div className="overflow-x-auto">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>学员身份</th>
                    <th>院校 / 意向</th>
                    <th>平台使用时长</th>
                    <th>行为阶段与深度</th>
                    <th className="text-right">简历 / 面试</th>
                    <th className="text-right">AI 调用</th>
                    <th>最近状态与登录</th>
                    <th className="text-right">快捷操作</th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((s) => {
                    const t = s.telemetry;
                    const stageMeta = FUNNEL_STAGE_META[t?.funnel_stage ?? 'registered'];
                    const contextParts = [
                      t?.last_path ? formatPathLabel(t.last_path).replace(/\s*\([^)]*\)$/, '') : null,
                      t?.last_location || t?.last_ip_masked || null,
                    ].filter(Boolean);
                    const loginStamp = shortDateTime(t?.last_login_at || s.last_sign_in_at);

                    return (
                      <tr
                        key={s.user_id}
                        onClick={() => openStudent(s.user_id, 'overview')}
                        className="cursor-pointer"
                      >
                        <td>
                          <StudentIdentity student={identityFromDirectoryRow(s)} compact />
                        </td>
                        <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                          <div className="max-w-[180px] truncate font-medium" style={{ color: 'var(--ops-ink-2)' }}>
                            {s.school_name || '未识别院校'}
                          </div>
                          <div className="text-[11px]">
                            {[s.preferred_region, s.career_stage].filter(Boolean).join(' · ') || '未分层'}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold tabular-nums">
                              {formatPlatformDuration(t?.estimated_minutes)}
                            </span>
                            {t?.duration_source === 'heartbeat' ? (
                              <span
                                className="rounded px-1 py-0.5 text-[10px] font-medium"
                                style={{ backgroundColor: 'var(--ops-lime-soft)', color: 'var(--ops-ink)' }}
                                title="含前端前景活跃心跳实测时长"
                              >
                                实测
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                            {t
                              ? `活跃 ${t.active_days} 天 · ${t.session_count} 次会话${t.voice_minutes > 0 ? ` · 语音 ${t.voice_minutes}m` : ''}`
                              : '—'}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          <AdminStatusPill label={stageMeta.label} tone={stageMeta.tone} />
                          {t ? (
                            <div className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                              收藏 {t.favorites_count} · ATS {t.ats_opt_count}
                              {t.paid_amount_minor > 0 ? ` · ¥${(t.paid_amount_minor / 100).toFixed(0)}` : ''}
                            </div>
                          ) : null}
                        </td>
                        <td className="text-right text-xs whitespace-nowrap">
                          <div className="font-medium">{fmt(s.resume_count)} 简历</div>
                          <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                            {fmt(s.interview_count)} 面试 · {fmt(s.application_count)} 投递
                          </div>
                        </td>
                        <td className="text-right text-xs whitespace-nowrap">
                          <div className="font-medium">{fmt(s.ai_call_count)} 次</div>
                          <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                            {fmt(s.total_tokens)} tok
                          </div>
                        </td>
                        <td className="text-xs whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {t?.is_online_now ? (
                              <AdminStatusPill label="在线" tone="emerald" pulse />
                            ) : t?.presence_status === 'recent_today' ? (
                              <AdminStatusPill label="今日" tone="lime" />
                            ) : null}
                            <span style={{ color: t?.is_online_now ? 'var(--ops-ink)' : 'var(--ops-muted)' }}>
                              {s.last_activity_at ? relativeTime(s.last_activity_at) : '—'}
                            </span>
                          </div>
                          <div
                            className="mt-0.5 max-w-[200px] truncate text-[11px]"
                            style={{ color: 'var(--ops-muted)' }}
                            title={contextParts.join(' · ') || (loginStamp ? `最近登录 ${loginStamp}` : undefined)}
                          >
                            {contextParts.length > 0
                              ? contextParts.join(' · ')
                              : loginStamp
                                ? `登录 ${loginStamp}`
                                : '尚无访问记录'}
                          </div>
                        </td>
                        <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openStudent(s.user_id, 'credits')}
                              className="ops-btn ops-btn-sm"
                              title="直接给该学员发放积分"
                            >
                              <Coins className="h-3.5 w-3.5" />发分
                            </button>
                            <button
                              type="button"
                              onClick={() => openStudent(s.user_id, 'overview')}
                              className="ops-btn ops-btn-sm ops-btn-primary"
                            >
                              档案
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <AdminPagination
            page={page}
            totalPages={totalPages}
            total={total}
            label="名学员"
            onPageChange={setPage}
            disabled={query.initialLoading}
          />
        </AdminSectionCard>
      </div>
    </AdminPageShell>
  );
}
