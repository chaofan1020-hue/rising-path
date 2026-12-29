'use client';

import { useState } from 'react';
import { Globe, Languages, Repeat, Waypoints } from 'lucide-react';
import { AdminSectionCard } from '@/components/admin/ui-primitives';
import { CompactBarList } from '@/components/admin/overview-widgets';
import { formatPathLabel } from '@/components/admin/ops-traffic-widgets';
import type { AdminTrafficDeepData } from '@/lib/admin-traffic-types';

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

const LANG_LABELS: Record<string, string> = {
  zh: '简体中文',
  'zh-TW': '繁体中文',
  en: 'English',
};

export function OpsTrafficChannelsSection({ data }: { data: AdminTrafficDeepData }) {
  const [geoMode, setGeoMode] = useState<'cities' | 'countries'>('cities');

  const totalDev = Math.max(1, data.devices.desktop + data.devices.mobile + data.devices.tablet);
  const deskPct = Math.round((data.devices.desktop / totalDev) * 100);
  const mobPct = Math.round((data.devices.mobile / totalDev) * 100);
  const tabPct = Math.max(0, 100 - deskPct - mobPct);

  const totalTheme = data.themes.light + data.themes.dark;
  const darkPct = totalTheme > 0 ? Math.round((data.themes.dark / totalTheme) * 100) : 0;

  const geoItems: [string, number][] =
    geoMode === 'cities'
      ? data.topCities.slice(0, 8).map((c) => [c.label, c.uv])
      : data.topCountries.slice(0, 8).map((c) => [c.label, c.uv]);

  return (
    <div className="space-y-5">
      {/* New vs Returning + Cohort Retention */}
      <AdminSectionCard
        title="新老访客构成与回访留存（D1 / D7 / D30）"
        description="基于持久化匿名访客标识计算，样本量诚实标注，随着时间累积自动计算次日、7日与30日回访留存率"
      >
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="ops-inset p-4">
            <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
              <Repeat className="h-3.5 w-3.5" />新客 vs 回访老客
            </div>
            <div className="font-display mt-2 text-2xl font-bold tabular-nums">
              {fmt(data.summary.newVisitors)} / {fmt(data.summary.returningVisitors)}
            </div>
            <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
              周期老客回访占比 <strong style={{ color: 'var(--ops-ink)' }}>{data.summary.returningRatePct}%</strong>
            </div>
          </div>

          {data.retention.map((c) => (
            <div key={c.key} className="ops-inset p-4">
              <div className="text-xs font-medium" style={{ color: 'var(--ops-muted)' }}>{c.label}</div>
              <div className="font-display mt-2 text-2xl font-bold tabular-nums">
                {c.ratePct !== null ? `${c.ratePct}%` : '样本不足'}
              </div>
              <div className="mt-1 text-xs tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                {c.eligibleVisitors > 0
                  ? `达标样本 ${fmt(c.eligibleVisitors)} 人 · 回访 ${fmt(c.retainedVisitors)} 人`
                  : '上线满对应天数后自动产出'}
              </div>
            </div>
          ))}
        </div>
      </AdminSectionCard>

      {/* Channel Quality Matrix */}
      <AdminSectionCard
        title="获客渠道质量矩阵与首次注册归因"
        description="不只看各渠道来了多少人，更对比跳出率、平均停留、访问深度以及最终完成注册的首次归因学员数"
        noPadding
      >
        {data.channels.length === 0 ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无渠道会话数据</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>获客渠道</th>
                  <th className="text-right">会话数</th>
                  <th className="text-right">独立访客</th>
                  <th className="text-right">跳出率</th>
                  <th className="text-right">平均停留</th>
                  <th className="text-right">人均浏览页</th>
                  <th className="text-right">首次归因注册学员</th>
                </tr>
              </thead>
              <tbody>
                {data.channels.map((ch) => (
                  <tr key={ch.channel}>
                    <td className="font-medium">{ch.label}</td>
                    <td className="text-right tabular-nums">{fmt(ch.sessions)}</td>
                    <td className="text-right tabular-nums">{fmt(ch.uv)}</td>
                    <td className="text-right tabular-nums" style={{ color: ch.bounceRate >= 70 ? 'var(--ops-warn)' : 'var(--ops-ink)' }}>
                      {ch.bounceRate}%
                    </td>
                    <td className="text-right tabular-nums">{formatSec(ch.avgDurationSec)}</td>
                    <td className="text-right tabular-nums">{ch.pagesPerSession}</td>
                    <td className="text-right font-semibold tabular-nums">{fmt(ch.attributedStudents)} 人</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      {/* Landing & Exit Paths + Referrers */}
      <div className="grid gap-4 lg:grid-cols-3">
        <AdminSectionCard title="着陆页 Top 10（入口质量）">
          {data.topLandingPaths.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无数据</div>
          ) : (
            <div className="space-y-2.5 text-xs">
              {data.topLandingPaths.slice(0, 8).map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium" title={item.label}>{formatPathLabel(item.label)}</span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    <strong style={{ color: 'var(--ops-ink)' }}>{fmt(item.sessions)}</strong> · 跳出 {item.bounceRatePct}%
                  </span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>

        <AdminSectionCard title="离站页 Top 8（流失出口）">
          <CompactBarList items={data.topExitPaths.slice(0, 8).map((p) => [formatPathLabel(p.label), p.sessions])} />
        </AdminSectionCard>

        <AdminSectionCard title="具体来源域名 / UTM Top 8">
          <CompactBarList items={data.topReferrers.slice(0, 8).map((r) => [r.label, r.sessions])} />
        </AdminSectionCard>
      </div>

      {/* Geo, Timezone & Client Environment */}
      <div className="grid gap-4 lg:grid-cols-3">
        <AdminSectionCard
          title="访客归属地分布"
          actions={
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setGeoMode('cities')} className={`ops-btn ops-btn-sm ${geoMode === 'cities' ? 'ops-btn-primary' : ''}`}>城市</button>
              <button type="button" onClick={() => setGeoMode('countries')} className={`ops-btn ops-btn-sm ${geoMode === 'countries' ? 'ops-btn-primary' : ''}`}>国家</button>
            </div>
          }
        >
          <CompactBarList items={geoItems} />
        </AdminSectionCard>

        <AdminSectionCard title="学生浏览器时区分布 Top 8">
          {data.topTimezones.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>
              新访客上报浏览器时区后将自动展示（如 America/New_York、Europe/London）
            </div>
          ) : (
            <div className="space-y-2.5 text-xs">
              {data.topTimezones.slice(0, 8).map((item) => (
                <div key={item.tz} className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 truncate font-mono text-[11.5px]">
                    <Globe className="h-3.5 w-3.5 shrink-0 opacity-60" />{item.tz}
                  </span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    <strong style={{ color: 'var(--ops-ink)' }}>{fmt(item.sessions)}</strong> ({item.pct}%)
                  </span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>

        <AdminSectionCard title="终端 / 界面语言 / 明暗主题">
          <div className="space-y-4 text-xs">
            <div>
              <div className="mb-1.5 flex justify-between" style={{ color: 'var(--ops-muted)' }}>
                <span className="inline-flex items-center gap-1"><Waypoints className="h-3.5 w-3.5" />终端占比</span>
                <span className="tabular-nums">桌面 {deskPct}% · 手机 {mobPct}%{tabPct > 0 ? ` · 平板 ${tabPct}%` : ''}</span>
              </div>
              <div className="flex h-2 overflow-hidden rounded-full" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                <div style={{ width: `${deskPct}%`, backgroundColor: '#10b981' }} />
                <div style={{ width: `${mobPct}%`, backgroundColor: '#f59e0b' }} />
                {tabPct > 0 ? <div style={{ width: `${tabPct}%`, backgroundColor: '#0ea5e9' }} /> : null}
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center gap-1" style={{ color: 'var(--ops-muted)' }}>
                <Languages className="h-3.5 w-3.5" />站点界面语言偏好
              </div>
              {data.languages.length === 0 ? (
                <span style={{ color: 'var(--ops-muted-2)' }}>等待新会话采集…</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.languages.map((l) => (
                    <span key={l.lang} className="rounded-md border px-2 py-0.5 font-medium tabular-nums" style={{ borderColor: 'var(--ops-border)', backgroundColor: 'var(--ops-subtle)' }}>
                      {LANG_LABELS[l.lang] || l.lang} {l.pct}%
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t pt-3" style={{ borderColor: 'var(--ops-border)' }}>
              <span style={{ color: 'var(--ops-muted)' }}>明暗主题分布</span>
              <span className="tabular-nums font-medium">
                {totalTheme > 0 ? `浅色 ${100 - darkPct}% · 深色 ${darkPct}%` : '等待新会话采集…'}
              </span>
            </div>
          </div>
        </AdminSectionCard>
      </div>
    </div>
  );
}
