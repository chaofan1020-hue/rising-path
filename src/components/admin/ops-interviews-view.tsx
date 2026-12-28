'use client';

import { useState } from 'react';
import { Eye, RefreshCw, UserRound, Video } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { StudentIdentity } from '@/components/admin/student-identity';
import {
  DiagnosticTagPills,
  formatEndedReasonPill,
  formatInputSourceLabel,
  formatInterviewDuration,
  InterviewModeBadges,
  scoreTone,
} from '@/components/admin/ops-interview-badges';
import { OpsInterviewsInsights } from '@/components/admin/ops-interviews-insights';
import { useOpsRouter } from '@/components/admin-shell';
import { useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import type {
  AdminInterviewOutcomeFilter,
  AdminInterviewSessionListItem,
  AdminInterviewsSummary,
} from '@/lib/admin-interviews-types';

interface InterviewsListResponse {
  data: AdminInterviewSessionListItem[];
  summary: AdminInterviewsSummary;
  meta: { page: number; pageSize: number; total: number; scanned: number; truncated: boolean };
}

const PAGE_SIZE = 25;
const fmt = (v: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(v || 0));

function shortDateTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function relativeTime(iso: string): string {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(mins) || mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function OpsInterviewsView() {
  const { openInterview, openStudent } = useOpsRouter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState<AdminInterviewOutcomeFilter>('all');
  const [days, setDays] = useState('all');
  const [language, setLanguage] = useState('all');
  const [mode, setMode] = useState('all');

  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE),
    outcome,
    days,
    language,
    mode,
  });
  if (search) params.set('search', search);

  const query = useAdminQuery<InterviewsListResponse>(`/api/admin/interviews?${params.toString()}`);
  const rows = query.data?.data || [];
  const summary = query.data?.summary;
  const total = query.data?.meta?.total || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <AdminPageShell
      title="模拟面试观测台"
      description="观测全量学员模拟面试场次、开场流失、语音/模型报错、六维弱项与逐句对话，辅助针对性调优"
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
            placeholder="搜学员、公司、岗位或 #ID…"
            className="w-56"
          />
          <select
            value={days}
            onChange={(e) => {
              setPage(1);
              setDays(e.target.value);
            }}
            className="ops-select"
            aria-label="时间范围"
          >
            <option value="all">全部时间</option>
            <option value="7">近 7 天</option>
            <option value="30">近 30 天</option>
            <option value="90">近 90 天</option>
          </select>
          <select
            value={language}
            onChange={(e) => {
              setPage(1);
              setLanguage(e.target.value);
            }}
            className="ops-select"
            aria-label="语言筛选"
          >
            <option value="all">全部语言</option>
            <option value="en">英文 EN</option>
            <option value="zh">中文 ZH</option>
          </select>
          <select
            value={mode}
            onChange={(e) => {
              setPage(1);
              setMode(e.target.value);
            }}
            className="ops-select"
            aria-label="模式筛选"
          >
            <option value="all">全部模式</option>
            <option value="single">单轮面试</option>
            <option value="gauntlet">多轮 Gauntlet</option>
          </select>
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {query.error ? <AdminBanner tone="error" message={query.error} /> : null}

        <OpsInterviewsInsights
          summary={summary}
          search={search}
          onSelectOutcome={(next) => {
            setPage(1);
            setOutcome(next);
          }}
          onSelectCompany={(company) => {
            setPage(1);
            setSearch(company);
          }}
        />

        <AdminSectionCard
          noPadding
          title={`模拟面试全量记录（${fmt(total)}）`}
          description="点击任意行滑出深度复盘抽屉，可查看逐句对话、AI 批注、六维报告、语音报错与导出 Markdown"
          actions={
            <AdminSegmentedTabs
              value={outcome}
              onChange={(next) => {
                setPage(1);
                setOutcome(next);
              }}
              items={[
                { id: 'all', label: '全部', badge: summary?.totalSessions },
                { id: 'substantive', label: '有作答', badge: summary?.substantiveSessions },
                { id: 'with_report', label: '已出报告', badge: summary?.reportedSessions },
                { id: 'zero_answer', label: '0 作答流失', badge: summary?.zeroAnswerSessions },
                { id: 'has_errors', label: '技术报错', badge: summary?.sessionsWithTechErrors },
                { id: 'has_feedback', label: '有反馈', badge: summary?.feedbackCount },
              ]}
            />
          }
        >
          {query.initialLoading ? (
            <AdminTableSkeleton rows={10} cols={7} />
          ) : rows.length === 0 ? (
            <AdminEmptyState icon={<Video className="h-5 w-5" />} title="当前筛选条件下没有模拟面试记录" />
          ) : (
            <div className="overflow-x-auto">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>场次 / 学员</th>
                    <th>目标公司与岗位</th>
                    <th>作答与时长</th>
                    <th>评分 / 结束状态</th>
                    <th>诊断信号</th>
                    <th>开始时间</th>
                    <th className="text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const endedMeta = formatEndedReasonPill(row.status, row.ended_reason);
                    return (
                      <tr key={row.id} onClick={() => openInterview(row.id)} className="cursor-pointer">
                        <td>
                          <div className="flex items-center gap-2.5">
                            <span
                              className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                              style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
                            >
                              #{row.id}
                            </span>
                            <StudentIdentity student={row.student} compact />
                          </div>
                        </td>
                        <td>
                          <div className="max-w-[230px] truncate text-[13.5px] font-semibold" style={{ color: 'var(--ops-ink)' }}>
                            {row.target_company || '通用岗位'}
                          </div>
                          {row.job_title ? (
                            <div className="max-w-[230px] truncate text-xs" style={{ color: 'var(--ops-muted)' }}>
                              {row.job_title}
                            </div>
                          ) : null}
                          <InterviewModeBadges
                            mode={row.mode}
                            currentRound={row.current_round}
                            totalRounds={row.total_rounds}
                            language={row.language}
                            interviewType={row.interview_type}
                          />
                        </td>
                        <td className="whitespace-nowrap text-xs">
                          <div className="font-semibold tabular-nums">
                            {row.candidate_turns > 0 ? `${row.candidate_turns} 轮有效作答` : '0 轮作答'}
                            {row.skipped_turns > 0 ? (
                              <span className="ml-1 font-normal text-amber-600">（跳过 {row.skipped_turns}）</span>
                            ) : null}
                          </div>
                          <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                            共 {row.total_messages} 条 · {formatInterviewDuration(row.duration_sec)}
                            {row.input_sources.length > 0
                              ? ` · ${row.input_sources.map(formatInputSourceLabel).join('/')}`
                              : ''}
                          </div>
                        </td>
                        <td className="whitespace-nowrap">
                          {row.overall_score !== null ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-display text-base font-bold tabular-nums">{row.overall_score}</span>
                                <AdminStatusPill label={row.report_grade || '-'} tone={scoreTone(row.overall_score)} />
                              </div>
                              {row.hire_level ? (
                                <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>{row.hire_level}</div>
                              ) : null}
                            </div>
                          ) : (
                            <AdminStatusPill label={endedMeta.label} tone={endedMeta.tone} />
                          )}
                        </td>
                        <td>
                          <DiagnosticTagPills
                            tags={row.diagnostic_tags}
                            errorCount={row.error_count}
                            realismScore={row.feedback?.realism_score ?? null}
                          />
                        </td>
                        <td className="whitespace-nowrap text-xs">
                          <div style={{ color: 'var(--ops-ink-2)' }}>{relativeTime(row.created_at)}</div>
                          <div className="mt-0.5 font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                            {shortDateTime(row.created_at)}
                          </div>
                        </td>
                        <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openStudent(row.user_id, 'interviews')}
                              className="ops-btn ops-btn-sm"
                              title="查看该学员档案"
                            >
                              <UserRound className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openInterview(row.id)}
                              className="ops-btn ops-btn-sm ops-btn-primary"
                            >
                              <Eye className="h-3.5 w-3.5" />复盘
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
            label="场模拟面试"
            onPageChange={setPage}
            disabled={query.initialLoading}
          />
        </AdminSectionCard>
      </div>
    </AdminPageShell>
  );
}
