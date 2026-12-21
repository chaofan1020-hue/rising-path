'use client';

import { Building2, Check, Clock, Flame, Mic2, TrendingUp } from 'lucide-react';
import type { StatusTone } from '@/components/admin/ui-primitives';
import type { StudentFunnelStage, StudentTelemetry } from '@/lib/admin-student-telemetry';

export const FUNNEL_STAGE_META: Record<StudentFunnelStage, { label: string; tone: StatusTone }> = {
  paid: { label: '已付费', tone: 'lime' },
  mock_interviewed: { label: '已模拟面试', tone: 'emerald' },
  ats_optimized: { label: '已优化 ATS', tone: 'emerald' },
  favorited: { label: '已收藏岗位', tone: 'amber' },
  segmented: { label: '已确认分层', tone: 'amber' },
  resume_uploaded: { label: '已传简历', tone: 'slate' },
  registered: { label: '仅注册', tone: 'slate' },
};

export function formatPlatformDuration(minutes: number | null | undefined): string {
  const m = Math.max(0, Math.round(Number(minutes || 0)));
  if (m === 0) return '0 分钟';
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} 小时` : `${h}h ${rem}m`;
}

function formatShortTime(value: string | null | undefined): string {
  if (!value) return '暂无';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '暂无';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const FUNNEL_ITEMS: Array<{ key: keyof StudentTelemetry['funnelSteps']; label: string }> = [
  { key: 'registered', label: '注册' },
  { key: 'resumeUploaded', label: '传简历' },
  { key: 'segmented', label: '确认分层' },
  { key: 'favorited', label: '收藏岗位' },
  { key: 'atsOptimized', label: 'ATS 优化' },
  { key: 'mockInterviewed', label: 'AI 面试' },
  { key: 'paid', label: '付费' },
];

export function StudentTelemetryPanel({
  telemetry,
  lastSignInAt,
}: {
  telemetry: StudentTelemetry | null | undefined;
  lastSignInAt?: string | null;
}) {
  if (!telemetry) return null;

  const paidYuan = telemetry.paidAmountMinor > 0 ? `¥${(telemetry.paidAmountMinor / 100).toFixed(0)}` : '未付费';
  const peakText = telemetry.peakHour !== null ? `${String(telemetry.peakHour).padStart(2, '0')}:00 活跃` : '尚无峰段';

  return (
    <div className="ops-panel space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13.5px] font-semibold">平台使用时长与行为画像</div>
        <span className="text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
          最近登录：{formatShortTime(lastSignInAt)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="ops-inset p-3">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <Clock className="h-3.5 w-3.5" />预估使用时长
          </div>
          <div className="font-display mt-1.5 text-lg font-bold tabular-nums">
            {formatPlatformDuration(telemetry.estimatedMinutes)}
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            活跃 {telemetry.activeDays} 天 · {telemetry.sessionCount} 次会话
          </div>
        </div>

        <div className="ops-inset p-3">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <Mic2 className="h-3.5 w-3.5" />语音面试时长
          </div>
          <div className="font-display mt-1.5 text-lg font-bold tabular-nums">
            {telemetry.voiceMinutes > 0 ? `${telemetry.voiceMinutes} 分钟` : '0 分钟'}
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            完赛 {telemetry.completedInterviews} 场{telemetry.avgInterviewScore !== null ? ` · 均分 ${telemetry.avgInterviewScore}` : ''}
          </div>
        </div>

        <div className="ops-inset p-3">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <Flame className="h-3.5 w-3.5" />留存与时段
          </div>
          <div className="font-display mt-1.5 text-lg font-bold tabular-nums">
            {telemetry.retentionDays} 天跨度
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            {peakText}
          </div>
        </div>

        <div className="ops-inset p-3">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <TrendingUp className="h-3.5 w-3.5" />转化与付费
          </div>
          <div className="font-display mt-1.5 text-lg font-bold tabular-nums">
            {paidYuan}
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            收藏 {telemetry.favoritesCount} · ATS {telemetry.atsOptCount} 次
            {telemetry.atsAvgLift !== null ? ` (${telemetry.atsAvgLift >= 0 ? '+' : ''}${telemetry.atsAvgLift}分)` : ''}
          </div>
        </div>
      </div>

      {/* 7-step core funnel progress */}
      <div>
        <div className="mb-2 text-[11.5px] font-medium" style={{ color: 'var(--ops-muted)' }}>
          核心功能使用进度
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {FUNNEL_ITEMS.map((item) => {
            const done = telemetry.funnelSteps[item.key];
            return (
              <div
                key={item.key}
                className="flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-center"
                style={{
                  borderColor: done ? 'var(--ops-border-strong)' : 'var(--ops-border)',
                  backgroundColor: done ? 'var(--ops-lime-soft)' : 'var(--ops-subtle)',
                  color: done ? 'var(--ops-ink)' : 'var(--ops-muted-2)',
                }}
              >
                <span
                  className="flex h-4 w-4 items-center justify-center rounded-full"
                  style={{
                    backgroundColor: done ? 'var(--ops-lime)' : 'transparent',
                    color: done ? '#0b1315' : 'var(--ops-muted-2)',
                    border: done ? 'none' : '1px solid var(--ops-border-strong)',
                  }}
                >
                  {done ? <Check className="h-2.5 w-2.5" /> : null}
                </span>
                <span className="text-[10.5px] leading-tight font-medium">{item.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      {telemetry.topCompanies.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="inline-flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <Building2 className="h-3.5 w-3.5" />高频目标企业：
          </span>
          {telemetry.topCompanies.map((co) => (
            <span
              key={co}
              className="rounded-md border px-2 py-0.5 text-[11.5px] font-medium"
              style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)' }}
            >
              {co}
            </span>
          ))}
        </div>
      ) : null}

      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ops-muted-2)' }}>
        注：使用时长按真实业务行为（AI调用、面试、ATS优化、简历、收藏与投递）以 20 分钟会话间隔聚合，结合语音通话时长估算。
      </p>
    </div>
  );
}
