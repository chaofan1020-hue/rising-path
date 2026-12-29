'use client';

import { useState } from 'react';
import { Clock, Compass, Globe2, Sparkles } from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AdminSectionCard, AdminStatusPill } from '@/components/admin/ui-primitives';
import type { AdminTrafficDeepData, TrafficHeatmapCell } from '@/lib/admin-traffic-types';

const DOW_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function heatBg(val: number, maxVal: number): string {
  if (val <= 0 || maxVal <= 0) return 'var(--ops-subtle)';
  const ratio = Math.min(1, val / maxVal);
  if (ratio < 0.2) return 'rgba(16, 185, 129, 0.16)';
  if (ratio < 0.45) return 'rgba(16, 185, 129, 0.36)';
  if (ratio < 0.72) return 'rgba(16, 185, 129, 0.62)';
  return 'rgba(5, 150, 105, 0.90)';
}

function heatInk(val: number, maxVal: number): string {
  if (val <= 0 || maxVal <= 0) return 'var(--ops-muted-2)';
  return val / maxVal >= 0.72 ? '#ffffff' : 'var(--ops-ink)';
}

export function OpsTrafficHeatmapSection({ data }: { data: AdminTrafficDeepData }) {
  const [tzMode, setTzMode] = useState<'shanghai' | 'local'>('shanghai');
  const [heatMetric, setHeatMetric] = useState<'sessions' | 'activeMinutes' | 'pv'>('sessions');

  const hourly = tzMode === 'shanghai' ? data.hourlyShanghai : data.hourlyLocal;
  const heatmap = tzMode === 'shanghai' ? data.heatmapShanghai : data.heatmapLocal;
  const slots = tzMode === 'shanghai' ? data.slotsShanghai : data.slotsLocal;
  const hasLocalData = data.hourlyLocal.some((h) => h.sessionsStarted > 0 || h.activeMinutes > 0);

  const cellVal = (c: TrafficHeatmapCell) =>
    heatMetric === 'sessions' ? c.sessions : heatMetric === 'activeMinutes' ? c.activeMinutes : c.pv;
  const maxHeat = Math.max(1, ...heatmap.map(cellVal));

  const chartData = hourly.map((h) => ({
    label: `${String(h.hour).padStart(2, '0')}h`,
    hour: h.hour,
    sessionsStarted: h.sessionsStarted,
    authedSessions: h.authedSessions,
    activeMinutes: Math.round(h.activeMinutes),
    pv: h.pv,
  }));

  const metricLabel = heatMetric === 'sessions' ? '进站会话数' : heatMetric === 'activeMinutes' ? '活跃分钟数' : '浏览量 PV';

  return (
    <div className="space-y-5">
      {/* Insights Banner */}
      <div className="ops-panel grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ops-inset p-3.5">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Sparkles className="h-3.5 w-3.5" />进站高峰时刻（北京时间）
          </div>
          <div className="font-display mt-1.5 text-xl font-bold tabular-nums">
            {data.insights.peakEntryHourShanghai !== null
              ? `${String(data.insights.peakEntryHourShanghai).padStart(2, '0')}:00–${String((data.insights.peakEntryHourShanghai + 1) % 24).padStart(2, '0')}:00`
              : '样本积累中'}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            {data.insights.peakEntryHourLocal !== null
              ? `学生当地时间高峰 ${String(data.insights.peakEntryHourLocal).padStart(2, '0')}:00`
              : '学生当地时区已开始采集'}
          </div>
        </div>

        <div className="ops-inset p-3.5">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Clock className="h-3.5 w-3.5" />深度使用最集中时段
          </div>
          <div className="font-display mt-1.5 text-xl font-bold tabular-nums">
            {data.insights.peakUsageHourShanghai !== null
              ? `${String(data.insights.peakUsageHourShanghai).padStart(2, '0')}:00 档`
              : '样本积累中'}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            按前景活跃停留分钟数归桶
          </div>
        </div>

        <div className="ops-inset p-3.5">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Compass className="h-3.5 w-3.5" />工作日 vs 周末日均进站
          </div>
          <div className="font-display mt-1.5 text-xl font-bold tabular-nums">
            {data.insights.weekdayAvgSessions} / {data.insights.weekendAvgSessions}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            工作日日均 vs 周末日均会话
          </div>
        </div>

        <div className="ops-inset p-3.5">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Globe2 className="h-3.5 w-3.5" />最佳低峰发版维护窗口
          </div>
          <div className="font-display mt-1.5 text-xl font-bold tabular-nums">
            {data.insights.quietestWindowShanghai || '暂无'}
          </div>
          <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ops-muted)' }}>
            北京时间 2 小时最低活跃区
          </div>
        </div>
      </div>

      {/* 24h Entry vs Active Usage Composed Chart */}
      <AdminSectionCard
        title="24 小时进站时刻 vs 活跃使用时长分布"
        description={
          tzMode === 'shanghai'
            ? '绿柱 = 每小时新进站会话数（看学生几点来）；琥珀折线 = 该小时内全站真实活跃分钟数（看学生集中几点在用）· 永久小时汇总'
            : '按每位学生浏览器上报的当地时间（自动处理夏令时）归桶，反映留学生在当地的真实作息习惯'
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTzMode('shanghai')}
              className={`ops-btn ops-btn-sm ${tzMode === 'shanghai' ? 'ops-btn-primary' : ''}`}
            >
              北京时间 (UTC+8)
            </button>
            <button
              type="button"
              onClick={() => setTzMode('local')}
              className={`ops-btn ops-btn-sm ${tzMode === 'local' ? 'ops-btn-primary' : ''}`}
            >
              学生当地时间 {hasLocalData ? '' : '(积累中)'}
            </button>
          </div>
        }
      >
        {tzMode === 'local' && !hasLocalData ? (
          <div className="ops-inset py-10 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>
            学生当地时区已于今日（A3-1 上线）开启采集，待有新访客进站后将实时填充当地时间分布。当前可先查看「北京时间 (UTC+8)」历史与实时数据。
          </div>
        ) : (
          <div className="space-y-5">
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--ops-border)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: 'var(--ops-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="left" allowDecimals={false} tick={{ fill: 'var(--ops-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="right" orientation="right" allowDecimals={false} tick={{ fill: 'var(--ops-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const row = payload[0]?.payload as (typeof chartData)[number] | undefined;
                      if (!row) return null;
                      return (
                        <div
                          className="rounded-xl border px-3.5 py-2.5 text-xs shadow-lg"
                          style={{ backgroundColor: 'var(--ops-panel)', borderColor: 'var(--ops-border-strong)', color: 'var(--ops-ink)' }}
                        >
                          <div className="mb-1.5 font-mono font-semibold">
                            {String(row.hour).padStart(2, '0')}:00–{String((row.hour + 1) % 24).padStart(2, '0')}:00 ({tzMode === 'shanghai' ? 'UTC+8' : '当地时间'})
                          </div>
                          <div className="space-y-1 tabular-nums">
                            <div className="flex justify-between gap-5">
                              <span style={{ color: 'var(--ops-muted)' }}>进站会话数</span>
                              <span className="font-semibold text-emerald-600 dark:text-emerald-400">{fmt(row.sessionsStarted)} 次</span>
                            </div>
                            <div className="flex justify-between gap-5">
                              <span style={{ color: 'var(--ops-muted)' }}>其中已登录进站</span>
                              <span>{fmt(row.authedSessions)} 次</span>
                            </div>
                            <div className="flex justify-between gap-5">
                              <span style={{ color: 'var(--ops-muted)' }}>活跃使用总时长</span>
                              <span className="font-semibold text-amber-600 dark:text-amber-400">{fmt(row.activeMinutes)} 分钟</span>
                            </div>
                            <div className="flex justify-between gap-5">
                              <span style={{ color: 'var(--ops-muted)' }}>浏览量 PV</span>
                              <span>{fmt(row.pv)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar yAxisId="left" dataKey="sessionsStarted" name="进站会话" fill="#10b981" radius={[5, 5, 0, 0]} maxBarSize={22} />
                  <Line yAxisId="right" type="monotone" dataKey="activeMinutes" name="活跃分钟数" stroke="#f59e0b" strokeWidth={2.4} dot={{ r: 2.5 }} activeDot={{ r: 5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* 5 Time Slots Summary Strip */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {slots.map((s) => (
                <div key={s.id} className="ops-inset p-3.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">{s.label}</span>
                    <span className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{s.hoursLabel}</span>
                  </div>
                  <div className="mt-2 flex items-baseline justify-between tabular-nums">
                    <span className="font-display text-lg font-bold">{s.sessionPct}%</span>
                    <span className="text-xs" style={{ color: 'var(--ops-muted)' }}>{fmt(s.sessions)} 次进站</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                    <div className="h-full rounded-full" style={{ width: `${Math.max(s.sessions > 0 ? 5 : 0, s.sessionPct)}%`, backgroundColor: '#10b981' }} />
                  </div>
                  <div className="mt-1.5 text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    活跃 {fmt(Math.round(s.activeMinutes))} 分钟（占 {s.activePct}%）
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </AdminSectionCard>

      {/* 7 x 24 Weekday x Hour Heatmap */}
      <AdminSectionCard
        title={`周几 × 24 小时活跃热力图（${tzMode === 'shanghai' ? '北京时间 UTC+8' : '学生当地时间'}）`}
        description="颜色越深表示该星期几的该小时段越活跃，悬停任意格查看进站次数、使用分钟数与 PV"
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <AdminStatusPill label={metricLabel} tone="emerald" />
            <button type="button" onClick={() => setHeatMetric('sessions')} className={`ops-btn ops-btn-sm ${heatMetric === 'sessions' ? 'ops-btn-primary' : ''}`}>进站数</button>
            <button type="button" onClick={() => setHeatMetric('activeMinutes')} className={`ops-btn ops-btn-sm ${heatMetric === 'activeMinutes' ? 'ops-btn-primary' : ''}`}>活跃时长</button>
            <button type="button" onClick={() => setHeatMetric('pv')} className={`ops-btn ops-btn-sm ${heatMetric === 'pv' ? 'ops-btn-primary' : ''}`}>PV</button>
          </div>
        }
      >
        <div className="overflow-x-auto">
          <div className="min-w-[680px] space-y-1">
            <div className="grid grid-cols-[48px_repeat(24,minmax(0,1fr))] gap-1 text-center font-mono text-[10px]" style={{ color: 'var(--ops-muted)' }}>
              <span />
              {Array.from({ length: 24 }, (_, h) => (
                <span key={h}>{String(h).padStart(2, '0')}</span>
              ))}
            </div>
            {[1, 2, 3, 4, 5, 6, 7].map((dow) => (
              <div key={dow} className="grid grid-cols-[48px_repeat(24,minmax(0,1fr))] items-center gap-1">
                <span className="text-xs font-medium" style={{ color: dow >= 6 ? 'var(--ops-warn)' : 'var(--ops-muted)' }}>
                  {DOW_LABELS[dow]}
                </span>
                {Array.from({ length: 24 }, (_, hour) => {
                  const cell = heatmap[(dow - 1) * 24 + hour];
                  const val = cellVal(cell);
                  return (
                    <div
                      key={hour}
                      title={`${DOW_LABELS[dow]} ${String(hour).padStart(2, '0')}:00–${String((hour + 1) % 24).padStart(2, '0')}:00\n进站会话：${cell.sessions} 次\n活跃时长：${Math.round(cell.activeMinutes)} 分钟\n浏览量 PV：${cell.pv}`}
                      className="flex h-7 items-center justify-center rounded-md font-mono text-[10px] font-medium tabular-nums transition-transform hover:scale-105"
                      style={{ backgroundColor: heatBg(val, maxHeat), color: heatInk(val, maxHeat) }}
                    >
                      {val > 0 ? Math.round(val) : ''}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </AdminSectionCard>
    </div>
  );
}
