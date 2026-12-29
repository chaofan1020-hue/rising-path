'use client';

import { useState } from 'react';
import { Clock, Globe2, Share2 } from 'lucide-react';
import { formatPathLabel } from '@/components/admin/ops-traffic-widgets';
import { CHANNEL_LABELS } from '@/lib/admin-traffic-helpers';
import type { StudentTelemetry } from '@/lib/admin-student-telemetry';

function formatShort(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

export function StudentHourlyStrip({ telemetry }: { telemetry: StudentTelemetry }) {
  const [showAllSess, setShowAllSess] = useState(false);

  const hourly = telemetry.hourlyProfile || [];
  const hasHourly = hourly.some((h) => h.sessions > 0 || h.activeMinutes > 0 || h.pageviews > 0);
  const maxScore = Math.max(1, ...hourly.map((h) => h.activeMinutes * 2 + h.sessions * 5 + h.pageviews));
  const peakEntry = hourly.reduce((best, h) => (h.sessions > best.sessions ? h : best), { hour: 0, sessions: 0, activeMinutes: 0, pageviews: 0 });
  const sessions = telemetry.recentSessions || [];
  const shownSess = showAllSess ? sessions : sessions.slice(0, 4);

  const hasMeta = Boolean(telemetry.clientTz || telemetry.acquisitionChannel || telemetry.acquisitionSource);
  if (!hasMeta && !hasHourly && sessions.length === 0) return null;

  return (
    <div className="space-y-3">
      {hasMeta ? (
        <div className="flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
          {telemetry.clientTz ? (
            <span className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono" style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)' }}>
              <Globe2 className="h-3 w-3" />时区：{telemetry.clientTz}
            </span>
          ) : null}
          {telemetry.acquisitionChannel ? (
            <span className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5" style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)' }}>
              <Share2 className="h-3 w-3" />首次来源：{CHANNEL_LABELS[telemetry.acquisitionChannel] || telemetry.acquisitionChannel}
              {telemetry.acquisitionSource ? ` (${telemetry.acquisitionSource})` : ''}
            </span>
          ) : null}
        </div>
      ) : null}

      {hasHourly ? (
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            <span className="inline-flex items-center gap-1 font-medium">
              <Clock className="h-3.5 w-3.5" />个人 24h 进站与活跃时段分布 (UTC+8)
            </span>
            <span className="font-mono text-[10.5px]">
              {peakEntry.sessions > 0 ? `最常在 ${String(peakEntry.hour).padStart(2, '0')}:00 进站` : '00h–23h'}
            </span>
          </div>
          <div className="flex h-12 items-end gap-[2px] rounded-xl px-2 py-1.5" style={{ backgroundColor: 'var(--ops-subtle)' }}>
            {hourly.map((h) => {
              const score = h.activeMinutes * 2 + h.sessions * 5 + h.pageviews;
              const pct = score > 0 ? Math.max(16, Math.round((score / maxScore) * 100)) : 8;
              const isPeak = h.hour === peakEntry.hour && peakEntry.sessions > 0;
              return (
                <div
                  key={h.hour}
                  title={`${String(h.hour).padStart(2, '0')}:00 — 进站 ${h.sessions} 次 · 活跃 ${Math.round(h.activeMinutes)} 分钟 · ${h.pageviews} PV`}
                  className="flex-1 rounded-t-sm"
                  style={{
                    height: `${pct}%`,
                    backgroundColor: isPeak ? 'var(--ops-lime-deep)' : '#10b981',
                    opacity: score > 0 ? (isPeak ? 1 : 0.7) : 0.14,
                  }}
                />
              );
            })}
          </div>
        </div>
      ) : null}

      {sessions.length > 0 ? (
        <div className="ops-inset overflow-hidden">
          <div className="flex items-center justify-between border-b px-3 py-2 text-[11.5px] font-semibold" style={{ borderColor: 'var(--ops-border)' }}>
            <span>近期进站会话（近 {sessions.length} 次）</span>
            {sessions.length > 4 ? (
              <button type="button" onClick={() => setShowAllSess((v) => !v)} className="font-normal underline" style={{ color: 'var(--ops-muted)' }}>
                {showAllSess ? '收起' : '展开全部'}
              </button>
            ) : null}
          </div>
          <div className="divide-y text-[11.5px]" style={{ borderColor: 'var(--ops-border)' }}>
            {shownSess.map((s, idx) => (
              <div key={`${s.startedAt}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono" style={{ color: 'var(--ops-muted)' }}>{formatShort(s.startedAt)}</span>
                  <span className="truncate font-medium">
                    {formatPathLabel(s.entryPath)}
                    {s.exitPath !== s.entryPath ? ` → ${formatPathLabel(s.exitPath)}` : ''}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                  <strong style={{ color: 'var(--ops-ink)' }}>{fmtSec(s.activeSeconds)}</strong>
                  <span>{s.pageviews} 页</span>
                  {s.localHour !== null ? <span>当地 {String(s.localHour).padStart(2, '0')}h</span> : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
