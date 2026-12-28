'use client';

import { useEffect, useState } from 'react';
import { Dna, Download, Loader2, UserRound } from 'lucide-react';
import {
  AdminBanner,
  AdminSegmentedTabs,
  AdminStatusPill,
  OpsDrawer,
} from '@/components/admin/ui-primitives';
import { formatAudioSeconds } from '@/components/admin/format';
import {
  DiagnosticTagPills,
  formatEndedReasonPill,
  formatInputSourceLabel,
  formatInterviewDuration,
  formatInterviewTypeLabel,
} from '@/components/admin/ops-interview-badges';
import { InterviewTranscriptPanel } from '@/components/admin/ops-interview-transcript';
import { InterviewReportPanel } from '@/components/admin/ops-interview-report';
import { InterviewContextTab, InterviewTelemetryTab } from '@/components/admin/ops-interview-detail-meta';
import { useAdminQuery } from '@/lib/admin-client-cache';
import { formatInterviewReplayMarkdown } from '@/lib/admin-interviews-transcript';
import type { AdminInterviewDetail } from '@/lib/admin-interviews-types';

type DetailTab = 'transcript' | 'report' | 'telemetry' | 'context';

const shortDateTime = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '—';

export function OpsInterviewDetailDrawer({
  sessionId,
  onClose,
  onOpenStudent,
  onOpenDna,
}: {
  sessionId: number | null;
  onClose: () => void;
  onOpenStudent: (userId: string) => void;
  onOpenDna: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>('transcript');
  const query = useAdminQuery<{ data: AdminInterviewDetail }>(
    sessionId ? `/api/admin/interviews/${sessionId}` : null,
  );
  const detail = query.data?.data ?? null;

  useEffect(() => {
    if (!detail) return;
    setTab(detail.report ? 'report' : 'transcript');
  }, [detail?.session.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleExportMd = () => {
    if (!detail) return;
    const md = formatInterviewReplayMarkdown(detail);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = (detail.session.target_company || 'interview').replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, '_');
    a.download = `interview-${detail.session.id}-${slug}.md`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 300);
  };

  const title = detail
    ? `#${detail.session.id} · ${detail.session.target_company || '通用岗位'}${detail.session.job_title ? ` — ${detail.session.job_title}` : ''}`
    : sessionId
      ? `模拟面试复盘 #${sessionId}`
      : '模拟面试复盘';

  const subtitle = detail
    ? `${detail.student.displayName} (${detail.student.publicCode}) · ${
        detail.session.mode === 'gauntlet' ? `多轮 ${detail.session.current_round}/${detail.session.total_rounds}` : '单轮'
      } · ${detail.session.language.toUpperCase()} · ${formatInterviewTypeLabel(detail.session.interview_type)} · ${shortDateTime(detail.session.created_at)}`
    : undefined;

  const endedMeta = detail
    ? formatEndedReasonPill(detail.session.status, detail.session.ended_reason)
    : null;

  return (
    <OpsDrawer
      open={Boolean(sessionId)}
      onClose={onClose}
      widthClass="max-w-4xl"
      title={title}
      subtitle={subtitle}
      actions={
        detail ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenStudent(detail.student.userId)}
              className="ops-btn ops-btn-sm"
              title="打开该学员 360° 档案"
            >
              <UserRound className="h-3.5 w-3.5" />学员档案
            </button>
            {detail.session.target_company ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenDna();
                }}
                className="ops-btn ops-btn-sm"
                title="前往面试基因台调优"
              >
                <Dna className="h-3.5 w-3.5" />基因台
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleExportMd}
              className="ops-btn ops-btn-sm ops-btn-lime"
              title="导出本场完整复盘为 Markdown"
            >
              <Download className="h-3.5 w-3.5" />导出复盘
            </button>
          </div>
        ) : null
      }
    >
      {query.error ? <AdminBanner tone="error" message={query.error} /> : null}

      {query.initialLoading || !detail ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--ops-muted)' }} />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            <div className="ops-inset p-3">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>状态 / 结束原因</div>
              <div className="mt-1.5">
                {endedMeta ? <AdminStatusPill label={endedMeta.label} tone={endedMeta.tone} /> : null}
              </div>
            </div>
            <div className="ops-inset p-3">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>有效作答 / 消息</div>
              <div className="font-display mt-1 text-base font-bold tabular-nums">
                {detail.stats.candidateTurns} 轮
                <span className="ml-1 text-xs font-normal" style={{ color: 'var(--ops-muted)' }}>
                  / {detail.transcript.length} 条
                </span>
              </div>
            </div>
            <div className="ops-inset p-3">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>时长 / 语音</div>
              <div className="font-display mt-1 text-base font-bold tabular-nums">
                {formatInterviewDuration(detail.stats.durationSec)}
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                语音 {formatAudioSeconds(detail.stats.voiceSeconds)}
              </div>
            </div>
            <div className="ops-inset p-3">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>报告总分</div>
              <div className="font-display mt-1 text-base font-bold tabular-nums">
                {detail.session.overall_score !== null
                  ? `${detail.session.overall_score} (${detail.session.report_grade || '-'})`
                  : '未出报告'}
              </div>
            </div>
            <div className="ops-inset p-3">
              <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>语音 / 模型报错</div>
              <div className="mt-1 flex items-center gap-1.5">
                <span
                  className={`font-display text-base font-bold tabular-nums ${
                    detail.stats.errorCount > 0 ? 'text-rose-600 dark:text-rose-400' : ''
                  }`}
                >
                  {detail.stats.errorCount} 次
                </span>
                {detail.stats.inputSources.length > 0 ? (
                  <span className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    {detail.stats.inputSources.map(formatInputSourceLabel).join('/')}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <AdminSegmentedTabs
              value={tab}
              onChange={setTab}
              items={[
                { id: 'transcript', label: '完整对话', badge: detail.transcript.length },
                { id: 'report', label: '评估报告', badge: detail.session.overall_score ?? '无' },
                {
                  id: 'telemetry',
                  label: '语音与技术链路',
                  badge: detail.stats.errorCount > 0 ? `错 ${detail.stats.errorCount}` : detail.usageEvents.length,
                },
                { id: 'context', label: '背景与上下文' },
              ]}
            />
            <DiagnosticTagPills
              tags={detail.diagnosticTags}
              errorCount={detail.stats.errorCount}
              realismScore={detail.feedback?.realism_score ?? null}
            />
          </div>

          {tab === 'transcript' ? (
            <InterviewTranscriptPanel detail={detail} />
          ) : tab === 'report' ? (
            <InterviewReportPanel detail={detail} />
          ) : tab === 'telemetry' ? (
            <InterviewTelemetryTab detail={detail} />
          ) : (
            <InterviewContextTab detail={detail} />
          )}
        </div>
      )}
    </OpsDrawer>
  );
}
