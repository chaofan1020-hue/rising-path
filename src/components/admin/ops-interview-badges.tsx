'use client';

import { AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';
import { ENDED_REASON_LABELS } from '@/lib/admin-interviews-core';
import type { AdminInterviewDiagnosticTag } from '@/lib/admin-interviews-types';

export function formatInterviewDuration(sec: number | null | undefined): string {
  const s = Number(sec || 0);
  if (!Number.isFinite(s) || s <= 0) return '—';
  if (s < 60) return `${Math.round(s)} 秒`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  if (m < 60) return rem > 0 ? `${m} 分 ${rem} 秒` : `${m} 分钟`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h} 小时 ${remM} 分`;
}

export function formatInputSourceLabel(source: string | null | undefined): string {
  if (!source) return '未知';
  switch (source) {
    case 'asr':
      return '语音 ASR';
    case 'asr_fallback':
      return '语音降级';
    case 'typed':
    case 'text':
      return '文字输入';
    case 'system':
      return '系统';
    default:
      return source;
  }
}

export function formatEndedReasonPill(status: string, endedReason: string | null): {
  label: string;
  tone: StatusTone;
} {
  if (status !== 'completed') {
    return { label: ENDED_REASON_LABELS.in_progress, tone: 'amber' };
  }
  const key = endedReason || 'unknown';
  const label = ENDED_REASON_LABELS[key] || key;
  if (key === 'round_end' || key === 'wrap_up') return { label, tone: 'emerald' };
  if (key === 'error' || key === 'eliminated') return { label, tone: 'rose' };
  if (key === 'timeout' || key === 'manual') return { label, tone: 'amber' };
  return { label, tone: 'slate' };
}

export function formatInterviewTypeLabel(type: string | null | undefined): string {
  switch (type) {
    case 'behavioral':
      return '行为面';
    case 'technical':
      return '技术面';
    case 'case':
      return '案例面';
    case 'hr':
      return 'HR 面';
    case 'mixed':
      return '综合面';
    case 'general':
      return '通用面';
    default:
      return type || '综合面';
  }
}

export function scoreTone(score: number | null | undefined): StatusTone {
  if (typeof score !== 'number' || !Number.isFinite(score)) return 'slate';
  if (score >= 85) return 'emerald';
  if (score >= 70) return 'lime';
  return 'rose';
}

export function DiagnosticTagPills({
  tags,
  errorCount = 0,
  realismScore = null,
}: {
  tags: AdminInterviewDiagnosticTag[];
  errorCount?: number;
  realismScore?: number | null;
}) {
  if (!tags.length && realismScore === null) {
    return (
      <span className="text-xs" style={{ color: 'var(--ops-muted-2)' }}>
        正常
      </span>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {tags.map((tag) => {
        switch (tag) {
          case 'zero_answer':
            return <AdminStatusPill key={tag} label="0 作答流失" tone="amber" />;
          case 'tech_error':
            return (
              <AdminStatusPill
                key={tag}
                label={errorCount > 1 ? `报错 ×${errorCount}` : '语音/模型报错'}
                tone="rose"
              />
            );
          case 'low_realism':
            return (
              <AdminStatusPill
                key={tag}
                label={realismScore !== null ? `真实度 ${realismScore}/10` : '低真实度'}
                tone="rose"
              />
            );
          case 'early_quit':
            return <AdminStatusPill key={tag} label="早退 (≤2轮)" tone="amber" />;
          case 'report_missing':
            return <AdminStatusPill key={tag} label="未出报告" tone="slate" />;
          case 'low_score':
            return <AdminStatusPill key={tag} label="低分 <70" tone="rose" />;
          case 'high_score':
            return <AdminStatusPill key={tag} label="高分 ≥85" tone="emerald" />;
          default:
            return null;
        }
      })}
      {realismScore !== null && realismScore >= 6 ? (
        <AdminStatusPill label={`真实度 ${realismScore}/10`} tone="emerald" />
      ) : null}
    </div>
  );
}

export function InterviewModeBadges({
  mode,
  currentRound,
  totalRounds,
  language,
  interviewType,
}: {
  mode: string;
  currentRound: number;
  totalRounds: number;
  language: string;
  interviewType?: string | null;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
      <span
        className="rounded px-1.5 py-0.5 font-mono font-medium uppercase"
        style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-ink-2)' }}
      >
        {language === 'en' ? 'EN' : '中文'}
      </span>
      <span
        className="rounded px-1.5 py-0.5"
        style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-ink-2)' }}
      >
        {mode === 'gauntlet' ? `多轮 ${currentRound}/${totalRounds}` : '单轮'}
      </span>
      {interviewType ? <span>{formatInterviewTypeLabel(interviewType)}</span> : null}
    </div>
  );
}
