'use client';

import { useEffect } from 'react';
import { Clock, Compass, Mic2, Sparkles, TrendingUp } from 'lucide-react';
import { AdminSectionCard } from '@/components/admin/ui-primitives';
import { formatAiFeature } from '@/components/admin/format';
import { formatPlatformDuration } from '@/components/admin/ops-student-telemetry-card';
import { useAdminQuery } from '@/lib/admin-client-cache';
import type { PlatformUpgradeInsights } from '@/lib/admin-platform-insights';

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

export function OpsUpgradeInsights({ refreshSignal }: { refreshSignal: number }) {
  const query = useAdminQuery<{ data?: PlatformUpgradeInsights | null }>(
    '/api/admin/insights',
    { staleMs: 60_000 },
  );

  useEffect(() => {
    if (refreshSignal > 0) {
      void query.reload(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const data = query.data?.data ?? null;

  if (!data && query.initialLoading) {
    return (
      <AdminSectionCard title="产品升级决策洞察 · 学员行为与时长分析">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="ops-skeleton h-20 w-full" />
          ))}
        </div>
      </AdminSectionCard>
    );
  }

  if (!data) return null;

  const maxHourEvents = Math.max(1, ...data.peakHours.map((h) => h.events));
  const peakHourEntry = data.peakHours.reduce((best, cur) => (cur.events > best.events ? cur : best), { hour: 0, events: 0 });
  const steepestDrop = data.funnel
    .filter((s) => s.dropOffFromPrev !== null && s.dropOffFromPrev > 0)
    .sort((a, b) => (b.dropOffFromPrev || 0) - (a.dropOffFromPrev || 0))[0];

  return (
    <AdminSectionCard
      title="产品升级决策洞察 · 学员行为与时长分析"
      description="聚合全站真实操作时长、功能渗透、转化漏斗流失节点与高频目标公司，辅助确定下阶段产品迭代优先级"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tabular-nums"
            style={{
              borderColor: 'var(--ops-border)',
              backgroundColor: 'var(--ops-subtle)',
              color: 'var(--ops-ink)',
            }}
          >
            当前在线 {fmt(data.onlineNowCount)} · 今日活跃 {fmt(data.todayActiveStudents)} 人
          </span>
          {steepestDrop ? (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold"
              style={{
                borderColor: 'rgba(217, 119, 6, 0.35)',
                backgroundColor: 'var(--ops-warn-soft)',
                color: 'var(--ops-warn)',
              }}
            >
              最大流失节点：{steepestDrop.label}（-{steepestDrop.dropOffFromPrev}%）
            </span>
          ) : null}
        </div>
      }
    >
      <div className="space-y-6">
        {/* Top 4 Product Health & Duration KPIs */}
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="ops-inset p-4">
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Clock className="h-4 w-4" />人均平台使用时长
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {formatPlatformDuration(data.avgActiveMinutes)}
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
              全站累计 {formatPlatformDuration(data.totalPlatformMinutes)} · 活跃 {fmt(data.activeUserCount)} 人
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Mic2 className="h-4 w-4" />AI 语音面试总时长
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {data.totalVoiceMinutes} 分钟
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
              {data.avgInterviewScore !== null ? `面试平均得分 ${data.avgInterviewScore} 分` : '暂未产生完赛评分'}
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Compass className="h-4 w-4" />人均活跃天数
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {data.avgActiveDays} 天
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
              {peakHourEntry.events > 0 ? `最高峰活跃时段 ${String(peakHourEntry.hour).padStart(2, '0')}:00 (UTC+8)` : '等待更多行为样本'}
            </div>
          </div>

          <div className="ops-inset p-4">
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>
              <Sparkles className="h-4 w-4" />ATS 提分与付费转化
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {data.atsAvgLift !== null ? `${data.atsAvgLift >= 0 ? '+' : ''}${data.atsAvgLift} 分` : `${fmt(data.paidUserCount)} 付费`}
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
              已付费 {fmt(data.paidUserCount)} 人 · 实付 ¥{(data.paidRevenueMinor / 100).toFixed(0)}
            </div>
          </div>
        </div>

        {/* 3-Column Deep Product Upgrade Grid */}
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Funnel */}
          <div className="space-y-3 lg:col-span-5">
            <div className="flex items-center justify-between text-[13px] font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <TrendingUp className="h-4 w-4" />全站核心转化漏斗
              </span>
              <span className="text-[11.5px] font-normal" style={{ color: 'var(--ops-muted)' }}>
                占注册比例 / 环比流失
              </span>
            </div>
            <div className="space-y-2.5">
              {data.funnel.map((step) => (
                <div key={step.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">{step.label}</span>
                    <span className="flex items-center gap-2 tabular-nums">
                      <span className="font-semibold">{fmt(step.users)} 人</span>
                      <span style={{ color: 'var(--ops-muted)' }}>{step.rateFromRegistered}%</span>
                      {step.dropOffFromPrev !== null && step.dropOffFromPrev >= 35 ? (
                        <span className="rounded bg-rose-500/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:text-rose-300">
                          -{step.dropOffFromPrev}%
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(step.users > 0 ? 4 : 0, Math.min(100, step.rateFromRegistered))}%`,
                        backgroundColor: step.key === 'paid' ? 'var(--ops-lime-deep)' : 'var(--ops-ink)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Feature Adoption */}
          <div className="space-y-3 lg:col-span-4">
            <div className="flex items-center justify-between text-[13px] font-semibold">
              <span>AI 功能渗透率排行</span>
              <span className="text-[11.5px] font-normal" style={{ color: 'var(--ops-muted)' }}>
                使用人数 / 调用次
              </span>
            </div>
            {data.featureAdoption.length === 0 ? (
              <p className="py-6 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无功能渗透数据</p>
            ) : (
              <div className="space-y-2.5">
                {data.featureAdoption.map((f) => (
                  <div key={f.feature} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium">{formatAiFeature(f.feature)}</span>
                      <span className="shrink-0 tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                        <strong style={{ color: 'var(--ops-ink)' }}>{fmt(f.uniqueUsers)} 人</strong> ({f.adoptionRate}%) · {fmt(f.calls)} 次
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(f.uniqueUsers > 0 ? 6 : 0, Math.min(100, f.adoptionRate))}%`,
                          backgroundColor: 'var(--ops-lime-deep)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Top Target Companies + 24h Peak Hours */}
          <div className="space-y-4 lg:col-span-3">
            <div>
              <div className="mb-2 text-[13px] font-semibold">高频目标公司（优先补源/DNA）</div>
              {data.topTargetCompanies.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ops-muted)' }}>暂无目标公司记录</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.topTargetCompanies.map((c) => (
                    <span
                      key={c.company}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium"
                      style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)' }}
                    >
                      <span>{c.company}</span>
                      <span className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{c.count}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between text-[13px] font-semibold">
                <span>24h 活跃分布 (UTC+8)</span>
                <span className="font-mono text-[10.5px] font-normal" style={{ color: 'var(--ops-muted)' }}>0h–23h</span>
              </div>
              <div className="flex h-16 items-end gap-[3px] rounded-xl p-2" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                {data.peakHours.map((slot) => {
                  const pct = Math.max(slot.events > 0 ? 12 : 4, Math.round((slot.events / maxHourEvents) * 100));
                  const isPeak = slot.hour === peakHourEntry.hour && slot.events > 0;
                  return (
                    <div
                      key={slot.hour}
                      title={`${String(slot.hour).padStart(2, '0')}:00 — ${slot.events} 次交互`}
                      className="flex-1 rounded-t-sm"
                      style={{
                        height: `${pct}%`,
                        backgroundColor: isPeak ? 'var(--ops-lime-deep)' : 'var(--ops-ink)',
                        opacity: slot.events > 0 ? (isPeak ? 1 : 0.65) : 0.14,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <p className="text-[11.5px]" style={{ color: 'var(--ops-muted-2)' }}>
          口径说明：{data.methodNote}
        </p>
      </div>
    </AdminSectionCard>
  );
}
