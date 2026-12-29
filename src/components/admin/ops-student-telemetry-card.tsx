'use client';

import { useState } from 'react';
import { Building2, Check, Clock, Compass, Flame, Globe, Mic2, Monitor, TrendingUp } from 'lucide-react';
import { AdminStatusPill, type StatusTone } from '@/components/admin/ui-primitives';
import { formatPathLabel } from '@/components/admin/ops-traffic-widgets';
import { StudentHourlyStrip } from '@/components/admin/ops-student-hourly-strip';
import type {
  StudentFunnelStage,
  StudentPresenceStatus,
  StudentTelemetry,
} from '@/lib/admin-student-telemetry';

export const FUNNEL_STAGE_META: Record<StudentFunnelStage, { label: string; tone: StatusTone }> = {
  paid: { label: '已付费', tone: 'lime' },
  mock_interviewed: { label: '已模拟面试', tone: 'emerald' },
  ats_optimized: { label: '已优化 ATS', tone: 'emerald' },
  favorited: { label: '已收藏岗位', tone: 'amber' },
  segmented: { label: '已确认分层', tone: 'amber' },
  resume_uploaded: { label: '已传简历', tone: 'slate' },
  registered: { label: '仅注册', tone: 'slate' },
};

const PRESENCE_META: Record<StudentPresenceStatus, { label: string; tone: StatusTone; pulse?: boolean }> = {
  online: { label: '当前在线', tone: 'emerald', pulse: true },
  recent_today: { label: '今日活跃', tone: 'lime' },
  active_7d: { label: '近 7 天活跃', tone: 'amber' },
  inactive: { label: '较久未登录', tone: 'slate' },
  never_seen: { label: '尚无使用记录', tone: 'slate' },
};

const LOGIN_METHOD_LABELS: Record<string, string> = {
  password: '密码登录',
  otp: '邮箱验证码',
  signup: '注册验证',
  oauth: 'OAuth 登录',
  session_resume: '会话续签',
  visit_session: '登录访问',
  backfill_visit: '历史访问',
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
  return d.toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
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
  lastActivityAt,
}: {
  telemetry: StudentTelemetry | null | undefined;
  lastSignInAt?: string | null;
  lastActivityAt?: string | null;
}) {
  const [showAllVisits, setShowAllVisits] = useState(false);

  if (!telemetry) return null;

  const paidYuan = telemetry.paidAmountMinor > 0 ? `¥${(telemetry.paidAmountMinor / 100).toFixed(0)}` : '未付费';
  const peakText = telemetry.peakHour !== null ? `${String(telemetry.peakHour).padStart(2, '0')}:00 活跃` : '尚无峰段';
  const presenceMeta = PRESENCE_META[telemetry.presenceStatus || 'never_seen'];
  const effectiveLoginAt = lastSignInAt || telemetry.lastLoginAt;
  const effectiveActiveAt = lastActivityAt || telemetry.lastActivityAt || telemetry.lastSeenAt;
  const loginMethodText = telemetry.lastLoginMethod
    ? LOGIN_METHOD_LABELS[telemetry.lastLoginMethod] || telemetry.lastLoginMethod
    : null;

  const dailyPoints = telemetry.dailyActivity || [];
  const hasDailyBars = dailyPoints.some((d) => d.activeMinutes > 0 || d.pageviews > 0);
  const maxDailyMin = Math.max(1, ...dailyPoints.map((d) => d.activeMinutes));

  const recentVisits = telemetry.recentVisits || [];
  const shownVisits = showAllVisits ? recentVisits : recentVisits.slice(0, 5);
  const hasEnvContext = Boolean(
    telemetry.lastPath || telemetry.lastIp || telemetry.lastLocation || telemetry.lastUserAgentFamily,
  );

  return (
    <div className="ops-panel space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[13.5px] font-semibold">平台使用时长与行为画像</span>
          <AdminStatusPill label={presenceMeta.label} tone={presenceMeta.tone} pulse={presenceMeta.pulse} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
          <span>最近活跃：{formatShortTime(effectiveActiveAt)}</span>
          <span>
            最近登录：{formatShortTime(effectiveLoginAt)}
            {loginMethodText ? ` (${loginMethodText})` : ''}
          </span>
        </div>
      </div>

      {hasEnvContext ? (
        <div
          className="ops-inset flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 text-[11.5px]"
          style={{ color: 'var(--ops-muted)' }}
        >
          {telemetry.lastPath ? (
            <span className="inline-flex items-center gap-1">
              <Compass className="h-3.5 w-3.5 shrink-0" />
              <span>最近页面：</span>
              <strong style={{ color: 'var(--ops-ink)' }}>{formatPathLabel(telemetry.lastPath)}</strong>
            </span>
          ) : null}
          {telemetry.lastLocation || telemetry.lastIp ? (
            <span className="inline-flex items-center gap-1">
              <Globe className="h-3.5 w-3.5 shrink-0" />
              <span>
                {[telemetry.lastLocation, telemetry.lastIp || telemetry.lastIpMasked].filter(Boolean).join(' · ')}
              </span>
            </span>
          ) : null}
          {telemetry.lastUserAgentFamily || telemetry.lastDeviceType ? (
            <span className="inline-flex items-center gap-1">
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span>{telemetry.lastUserAgentFamily || telemetry.lastDeviceType}</span>
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="ops-inset p-3">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <Clock className="h-3.5 w-3.5" />平台使用时长
          </div>
          <div className="font-display mt-1.5 text-lg font-bold tabular-nums">
            {formatPlatformDuration(telemetry.estimatedMinutes)}
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
            活跃 {telemetry.activeDays} 天 · {telemetry.sessionCount} 次会话
            {telemetry.durationSource === 'heartbeat' && telemetry.trackedMinutes > 0
              ? ` · 实测 ${Math.round(telemetry.trackedMinutes)}m`
              : ''}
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

      <StudentHourlyStrip telemetry={telemetry} />

      {hasDailyBars ? (
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <span className="font-medium">近 14 天每日活跃时长</span>
            <span className="font-mono text-[10.5px]">
              {dailyPoints[0]?.date.slice(5)} ~ {dailyPoints[dailyPoints.length - 1]?.date.slice(5)}
            </span>
          </div>
          <div
            className="flex h-12 items-end gap-1 rounded-xl px-2.5 py-2"
            style={{ backgroundColor: 'var(--ops-subtle)' }}
          >
            {dailyPoints.map((d) => {
              const active = d.activeMinutes > 0 || d.pageviews > 0;
              const pct = active ? Math.max(16, Math.round((d.activeMinutes / maxDailyMin) * 100)) : 8;
              return (
                <div
                  key={d.date}
                  title={`${d.date}：使用 ${d.activeMinutes} 分钟 · 访问 ${d.pageviews} 次`}
                  className="flex-1 rounded-t-sm"
                  style={{
                    height: `${pct}%`,
                    backgroundColor: active ? 'var(--ops-lime-deep)' : 'var(--ops-ink)',
                    opacity: active ? 0.9 : 0.14,
                  }}
                />
              );
            })}
          </div>
        </div>
      ) : null}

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

      {recentVisits.length > 0 ? (
        <div className="ops-inset overflow-hidden">
          <div
            className="flex items-center justify-between border-b px-3 py-2 text-[11.5px] font-semibold"
            style={{ borderColor: 'var(--ops-border)' }}
          >
            <span>最近登录与访问轨迹（近 {recentVisits.length} 条）</span>
            {recentVisits.length > 5 ? (
              <button
                type="button"
                onClick={() => setShowAllVisits((v) => !v)}
                className="font-normal underline"
                style={{ color: 'var(--ops-muted)' }}
              >
                {showAllVisits ? '收起' : '展开全部'}
              </button>
            ) : null}
          </div>
          <div className="divide-y text-[11.5px]" style={{ borderColor: 'var(--ops-border)' }}>
            {shownVisits.map((v, idx) => (
              <div
                key={`${v.visitedAt}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono shrink-0" style={{ color: 'var(--ops-muted)' }}>
                    {formatShortTime(v.visitedAt)}
                  </span>
                  <span className="truncate font-medium">{formatPathLabel(v.path)}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                  <span>{v.location || '—'}</span>
                  <span className="font-mono">{v.ipAddress !== 'unknown' ? v.ipAddress : v.ipMasked}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ops-muted-2)' }}>
        注：使用时长融合前端前景活跃心跳（自动过滤后台页签与闲置静置、防多标签重复累加）、已登录页面访问、业务操作及语音面试时长，按自然日去重永久累计。
      </p>
    </div>
  );
}
