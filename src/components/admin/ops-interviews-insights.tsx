'use client';

import { AlertTriangle, Award, Building2, MessageSquareWarning, Video } from 'lucide-react';
import {
  AdminKpiCard,
  AdminSectionCard,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';
import type {
  AdminInterviewOutcomeFilter,
  AdminInterviewsSummary,
} from '@/lib/admin-interviews-types';

const fmt = (v: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(v || 0));

export function OpsInterviewsInsights({
  summary,
  search,
  onSelectOutcome,
  onSelectCompany,
}: {
  summary?: AdminInterviewsSummary;
  search: string;
  onSelectOutcome: (next: AdminInterviewOutcomeFilter) => void;
  onSelectCompany: (company: string) => void;
}) {
  const zeroPct =
    summary && summary.totalSessions > 0
      ? Math.round((summary.zeroAnswerSessions / summary.totalSessions) * 100)
      : 0;
  const reportPct =
    summary && summary.totalSessions > 0
      ? Math.round((summary.reportedSessions / summary.totalSessions) * 100)
      : 0;

  return (
    <>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <AdminKpiCard
          label="总模拟面试场次"
          value={summary ? fmt(summary.totalSessions) : '—'}
          sub={
            summary
              ? `${summary.uniqueStudents} 位学员 · 有效作答 ${summary.substantiveSessions} 场`
              : '加载中…'
          }
          icon={<Video className="h-4 w-4" />}
          onClick={() => onSelectOutcome('all')}
        />
        <AdminKpiCard
          label="开场流失（0 作答）"
          value={summary ? `${fmt(summary.zeroAnswerSessions)} 场 (${zeroPct}%)` : '—'}
          sub={
            summary
              ? `进行中未结算 ${summary.inProgressSessions} 场 · 建议优先排查开场摩擦`
              : '加载中…'
          }
          tone={zeroPct >= 50 ? 'rose' : zeroPct >= 25 ? 'amber' : 'emerald'}
          icon={<MessageSquareWarning className="h-4 w-4" />}
          onClick={() => onSelectOutcome('zero_answer')}
        />
        <AdminKpiCard
          label="已出报告 / 平均分"
          value={
            summary
              ? `${fmt(summary.reportedSessions)} 场${summary.avgOverallScore !== null ? ` · ${summary.avgOverallScore}` : ''}`
              : '—'
          }
          sub={
            summary
              ? `出报告率 ${reportPct}%${summary.avgCandidateTurns !== null ? ` · 均有效作答 ${summary.avgCandidateTurns} 轮` : ''}`
              : '加载中…'
          }
          tone="lime"
          icon={<Award className="h-4 w-4" />}
          onClick={() => onSelectOutcome('with_report')}
        />
        <AdminKpiCard
          label="含语音/模型报错场次"
          value={summary ? `${fmt(summary.sessionsWithTechErrors)} 场` : '—'}
          sub={
            summary
              ? `ASR 错 ${summary.techErrorBreakdown.asrErrors} · TTS 错 ${summary.techErrorBreakdown.ttsErrors} · 对话错 ${summary.techErrorBreakdown.chatErrors}`
              : '加载中…'
          }
          tone={summary && summary.sessionsWithTechErrors > 0 ? 'rose' : 'emerald'}
          icon={<AlertTriangle className="h-4 w-4" />}
          onClick={() => onSelectOutcome('has_errors')}
        />
      </div>

      {summary && (summary.radarAverages.length > 0 || summary.topCompanies.length > 0) ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <AdminSectionCard
            className="lg:col-span-6"
            title="六维能力均分与结束分布"
            description="按平均分由低到高排列，帮助快速定位学员共性短板与流失节点"
          >
            {summary.radarAverages.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                当前筛选范围内尚无生成报告的场次
              </p>
            ) : (
              <div className="space-y-2.5">
                {summary.radarAverages.map((dim, idx) => (
                  <div key={dim.dimension} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--ops-ink)' }}>
                        <span>{dim.dimension}</span>
                        {idx === 0 ? <AdminStatusPill label="最弱项" tone="rose" /> : null}
                      </span>
                      <span className="font-mono font-semibold tabular-nums">
                        {dim.avgScore} <span className="font-normal opacity-60">({dim.count} 场)</span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, Math.min(100, dim.avgScore))}%`,
                          backgroundColor:
                            dim.avgScore >= 85 ? '#10b981' : dim.avgScore >= 70 ? 'var(--ops-ink)' : '#ef4444',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {summary.endedReasonBreakdown.length > 0 ? (
              <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t pt-3.5" style={{ borderColor: 'var(--ops-border)' }}>
                <span className="mr-1 text-[11px] font-medium" style={{ color: 'var(--ops-muted)' }}>
                  结束方式：
                </span>
                {summary.endedReasonBreakdown.map((r) => (
                  <span
                    key={r.key}
                    className="rounded-md px-2 py-0.5 text-[11px] tabular-nums"
                    style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-ink-2)' }}
                  >
                    {r.label} <strong>{r.count}</strong>
                  </span>
                ))}
              </div>
            ) : null}
          </AdminSectionCard>

          <AdminSectionCard
            className="lg:col-span-6"
            title="高频目标公司观测"
            description="点击公司名称可直接过滤该公司的全部模拟面试记录"
          >
            {summary.topCompanies.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--ops-muted)' }}>暂无目标公司分布</p>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {summary.topCompanies.map((co) => {
                  const active = search.toLowerCase() === co.company.toLowerCase();
                  return (
                    <button
                      key={co.company}
                      type="button"
                      onClick={() => onSelectCompany(active ? '' : co.company)}
                      className="flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left"
                      style={{
                        borderColor: active ? 'var(--ops-ink)' : 'var(--ops-border)',
                        backgroundColor: active ? 'var(--ops-lime-soft)' : 'var(--ops-subtle)',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--ops-ink)' }}>
                          <Building2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
                          <span className="truncate">{co.company}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                          {co.sessions} 场 · 0作答 {co.zeroAnswer}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-xs font-semibold tabular-nums">
                        {co.avgScore !== null ? `${co.avgScore}分` : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </AdminSectionCard>
        </div>
      ) : null}
    </>
  );
}
