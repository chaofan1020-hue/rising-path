'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Clock, MessageSquareText, Sparkles } from 'lucide-react';
import { AdminEmptyState, AdminStatusPill } from '@/components/admin/ui-primitives';
import { formatEndedReasonPill, formatInputSourceLabel } from '@/components/admin/ops-interview-badges';
import type { AdminInterviewDetail } from '@/lib/admin-interviews-types';

const timeOnly = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '';

export function InterviewTranscriptPanel({ detail }: { detail: AdminInterviewDetail }) {
  const [roundFilter, setRoundFilter] = useState<number | 'all'>('all');
  const [onlyAnnotated, setOnlyAnnotated] = useState(false);

  const rounds = useMemo(() => {
    const set = new Set<number>();
    for (const m of detail.transcript) set.add(m.round);
    return Array.from(set).sort((a, b) => a - b);
  }, [detail.transcript]);

  const annotatedCount = useMemo(
    () => detail.transcript.filter((m) => m.annotations.length > 0).length,
    [detail.transcript],
  );

  const visibleMessages = useMemo(
    () =>
      detail.transcript.filter((m) => {
        if (roundFilter !== 'all' && m.round !== roundFilter) return false;
        if (onlyAnnotated && m.annotations.length === 0) return false;
        return true;
      }),
    [detail.transcript, onlyAnnotated, roundFilter],
  );

  const errorEvents = detail.usageEvents.filter((u) => u.status === 'error');
  const endedMeta = formatEndedReasonPill(detail.session.status, detail.session.ended_reason);

  return (
    <div className="space-y-4">
      {detail.stats.candidateTurns === 0 ? (
        <div
          className="rounded-xl border p-4 text-[13px]"
          style={{
            borderColor: errorEvents.length > 0 ? 'rgba(220,38,38,0.3)' : 'rgba(217,119,6,0.3)',
            backgroundColor: errorEvents.length > 0 ? 'var(--ops-danger-soft)' : 'var(--ops-warn-soft)',
          }}
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>开场流失诊断：本场学员未产出有效作答（0 轮回答）</span>
          </div>
          <p className="mt-1.5 leading-relaxed opacity-90">
            结束状态为「{endedMeta.label}」
            {errorEvents.length > 0
              ? `，且检测到 ${errorEvents.length} 次技术报错（${errorEvents
                  .slice(0, 3)
                  .map((e) => `${e.feature}${e.error_code ? `:${e.error_code}` : ''}`)
                  .join('、')}），大概率由语音识别或合成异常导致学员放弃。`
              : '。技术链路未记录报错，可能是首题开场压力、语言门槛、麦克风权限或学员仅体验试听后退出。'}
          </p>
        </div>
      ) : null}

      {rounds.length > 1 || annotatedCount > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {rounds.length > 1 ? (
              <>
                <button
                  type="button"
                  onClick={() => setRoundFilter('all')}
                  className={`ops-btn ops-btn-sm ${roundFilter === 'all' ? 'ops-btn-primary' : ''}`}
                >
                  全部轮次 ({detail.transcript.length})
                </button>
                {rounds.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoundFilter(r)}
                    className={`ops-btn ops-btn-sm ${roundFilter === r ? 'ops-btn-primary' : ''}`}
                  >
                    第 {r} 轮
                  </button>
                ))}
              </>
            ) : null}
          </div>
          {annotatedCount > 0 ? (
            <button
              type="button"
              onClick={() => setOnlyAnnotated((v) => !v)}
              className={`ops-btn ops-btn-sm ${onlyAnnotated ? 'ops-btn-lime' : ''}`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              仅看 AI 批注 ({annotatedCount})
            </button>
          ) : null}
        </div>
      ) : null}

      {visibleMessages.length === 0 ? (
        <AdminEmptyState icon={<MessageSquareText className="h-5 w-5" />} title="当前筛选下暂无对话记录" />
      ) : (
        <div className="space-y-3">
          {visibleMessages.map((msg) => {
            const isInterviewer = msg.role === 'interviewer';
            return (
              <div
                key={`${msg.index}-${msg.role}`}
                className="rounded-xl border p-4"
                style={{
                  borderColor: isInterviewer ? 'var(--ops-border)' : 'var(--ops-border-strong)',
                  backgroundColor: isInterviewer ? 'var(--ops-panel)' : 'var(--ops-subtle)',
                  borderLeftWidth: '3px',
                  borderLeftColor: isInterviewer ? 'var(--ops-ink)' : 'var(--ops-lime-deep)',
                }}
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px]" style={{ color: 'var(--ops-muted-2)' }}>
                      #{msg.index + 1}
                    </span>
                    <span className="font-semibold" style={{ color: 'var(--ops-ink)' }}>
                      {isInterviewer ? (msg.interviewerName || 'AI 面试官') : detail.student.displayName}
                    </span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                      style={{ backgroundColor: 'var(--ops-panel)', color: 'var(--ops-muted)' }}
                    >
                      R{msg.round}
                    </span>
                    {!isInterviewer && msg.inputSource ? (
                      <AdminStatusPill
                        label={formatInputSourceLabel(msg.inputSource)}
                        tone={msg.inputSource === 'asr' ? 'lime' : 'slate'}
                      />
                    ) : null}
                    {msg.skipped ? <AdminStatusPill label="跳过本题" tone="amber" /> : null}
                    {isInterviewer && msg.dimension ? (
                      <span
                        className="rounded px-1.5 py-0.5 text-[11px]"
                        style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
                      >
                        考察：{msg.dimension}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2.5 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    {!isInterviewer && msg.responseLatencySec !== null ? (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />反应 {msg.responseLatencySec}s
                      </span>
                    ) : null}
                    <span>{msg.charCount} 字</span>
                    {msg.createdAt ? <span>{timeOnly(msg.createdAt)}</span> : null}
                  </div>
                </div>

                <div
                  className="text-[13.5px] leading-relaxed whitespace-pre-wrap break-words"
                  style={{ color: 'var(--ops-ink)' }}
                >
                  {msg.content}
                </div>

                {msg.annotations.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {msg.annotations.map((ann, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border px-3 py-2 text-xs"
                        style={{
                          backgroundColor: 'var(--ops-lime-soft)',
                          borderColor: 'var(--ops-border-strong)',
                          color: 'var(--ops-ink)',
                        }}
                      >
                        <span className="font-semibold">AI 复盘批注 · {ann.label}：</span>
                        <span className="leading-relaxed">{ann.note}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
