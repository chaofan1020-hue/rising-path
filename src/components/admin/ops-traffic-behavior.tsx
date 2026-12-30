'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  LogIn,
  Search,
  Smartphone,
} from 'lucide-react';
import { AdminSectionCard, AdminStatusPill } from '@/components/admin/ui-primitives';
import { formatPathLabel } from '@/components/admin/ops-traffic-widgets';
import { CHANNEL_LABELS } from '@/lib/admin-traffic-helpers';
import type { AdminTrafficDeepData } from '@/lib/admin-traffic-types';

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

function formatShanghaiShort(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

function formatDurationSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

function isJustArrivedSession(startedAt: string, activeSeconds: number, generatedAt: string): boolean {
  if (activeSeconds > 0) return false;
  const startMs = Date.parse(startedAt);
  const refMs = Date.parse(generatedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(refMs)) return false;
  const ageMs = refMs - startMs;
  return ageMs >= -5_000 && ageMs < 25_000;
}

function msLabel(ms: number | null): string {
  if (ms === null || ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

export function OpsTrafficBehaviorSection({ data }: { data: AdminTrafficDeepData }) {
  const b = data.behavior;

  return (
    <div className="space-y-5">
      {/* 4 Behavior KPIs */}
      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="ops-panel p-4">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Search className="h-3.5 w-3.5" />站内岗位搜索 / 零结果率
          </div>
          <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(b.jobSearches)}</div>
          <div className="mt-1 text-xs" style={{ color: b.zeroResultRatePct >= 20 ? 'var(--ops-warn)' : 'var(--ops-muted)' }}>
            零结果 {fmt(b.zeroResultSearches)} 次（{b.zeroResultRatePct}%）
          </div>
        </div>

        <div className="ops-panel p-4">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <ExternalLink className="h-3.5 w-3.5" />看岗详情 → 去官网投递
          </div>
          <div className="font-display mt-2 text-2xl font-bold tabular-nums">
            {fmt(b.jobViews)} → {fmt(b.applyClicks)}
          </div>
          <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
            看岗到投递点击率 <strong style={{ color: 'var(--ops-ink)' }}>{b.viewToApplyPct}%</strong> · 公司主页 {fmt(b.companyViews)} 次
          </div>
        </div>

        <div className="ops-panel p-4">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <LogIn className="h-3.5 w-3.5" />登录弹窗触发 → 登录成功
          </div>
          <div className="font-display mt-2 text-2xl font-bold tabular-nums">
            {fmt(b.authPrompts)} → {fmt(b.authSuccesses)}
          </div>
          <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
            弹窗转化率 <strong style={{ color: 'var(--ops-ink)' }}>{b.authConversionPct}%</strong>
          </div>
        </div>

        <div className="ops-panel p-4">
          <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Smartphone className="h-3.5 w-3.5" />移动端复制电脑版链接
          </div>
          <div className="font-display mt-2 text-2xl font-bold tabular-nums">{fmt(b.mobileDesktopCopies)}</div>
          <div className="mt-1 text-xs" style={{ color: 'var(--ops-muted)' }}>
            手机看岗后引导切电脑体验 ATS/Mock
          </div>
        </div>
      </div>

      {/* Searches & Zero-Result Gaps */}
      <div className="grid gap-4 lg:grid-cols-2">
        <AdminSectionCard title="站内搜索热词 Top 15" description="反映留学生当前最想找的岗位与公司方向">
          {b.topSearches.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>
              A3-2 站内行为埋点已上线，用户搜索岗位后将实时汇集于此
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {b.topSearches.map((item) => (
                <div key={item.query} className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                  <span className="truncate font-medium">{item.query}</span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    <strong style={{ color: 'var(--ops-ink)' }}>{fmt(item.count)} 次</strong>
                    {item.zeroCount > 0 ? <span className="ml-2 text-amber-600 dark:text-amber-400">零结果 {item.zeroCount}</span> : null}
                  </span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>

        <AdminSectionCard
          title="零结果搜索词（扩库缺口雷达）"
          description="学生搜了但返回 0 条结果的词——最直接的下一批名企/词库补齐清单"
        >
          {b.topZeroSearches.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无零结果搜索缺口</div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {b.topZeroSearches.map((item) => (
                <span
                  key={item.query}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium"
                  style={{ borderColor: 'rgba(217, 119, 6, 0.35)', backgroundColor: 'var(--ops-warn-soft)' }}
                >
                  <AlertTriangle className="h-3 w-3 text-amber-600" />
                  <span>{item.query}</span>
                  <span className="font-mono text-[10.5px] opacity-75">×{item.count}</span>
                </span>
              ))}
            </div>
          )}
        </AdminSectionCard>
      </div>

      {/* Viewed vs Applied Companies */}
      <div className="grid gap-4 lg:grid-cols-2">
        <AdminSectionCard title="点击「去官网投递」最多的企业 Top 12">
          {b.topAppliedCompanies.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>等待官网投递外链点击样本…</div>
          ) : (
            <div className="space-y-2 text-xs">
              {b.topAppliedCompanies.map((c) => (
                <div key={c.company} className="flex items-center justify-between rounded-lg px-2.5 py-1.5" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                  <span className="truncate font-medium">{c.company}</span>
                  <span className="font-semibold tabular-nums">{fmt(c.count)} 次投递点击</span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>

        <AdminSectionCard title="被点开详情最多的企业 Top 12">
          {b.topViewedCompanies.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>等待岗位详情点击样本…</div>
          ) : (
            <div className="space-y-2 text-xs">
              {b.topViewedCompanies.map((c) => (
                <div key={c.company} className="flex items-center justify-between rounded-lg px-2.5 py-1.5" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                  <span className="truncate font-medium">{c.company}</span>
                  <span className="font-semibold tabular-nums">{fmt(c.count)} 次浏览</span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>
      </div>
    </div>
  );
}

export function OpsTrafficSpeedAndSessionsSection({
  data,
  onOpenStudent,
}: {
  data: AdminTrafficDeepData;
  onOpenStudent: (userId: string) => void;
}) {
  const [maskIps, setMaskIps] = useState(false);
  const [onlyAuthed, setOnlyAuthed] = useState(false);
  const [q, setQ] = useState('');

  const filteredSessions = useMemo(() => {
    const clean = q.trim().toLowerCase();
    return data.recentSessions.filter((s) => {
      if (onlyAuthed && !s.isAuthenticated) return false;
      if (!clean) return true;
      return [
        s.countryName, s.cityName, s.clientTz, s.entryPath, s.exitPath,
        s.sourceLabel, s.studentName, s.studentCode, s.ipAddress, s.ipMasked,
      ].filter(Boolean).join(' ').toLowerCase().includes(clean);
    });
  }, [data.recentSessions, onlyAuthed, q]);

  return (
    <div className="space-y-5">
      {/* Real-User Performance by Country */}
      <AdminSectionCard
        title="分地区真实用户访问速度（RUM: TTFB / FCP / LCP）"
        description="真实浏览器上报的加载耗时分位，第一时间发现中国大陆或海外特定区域链路变慢"
        noPadding
      >
        {data.behavior.rumByCountry.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-10 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>
            <Gauge className="h-5 w-5 opacity-50" />
            <span>真实用户性能监控（Web Vitals）已上线，等待浏览器样本汇入…</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>地区</th>
                  <th className="text-right">样本数</th>
                  <th className="text-right">P50 TTFB</th>
                  <th className="text-right">P75 TTFB</th>
                  <th className="text-right">P50 FCP</th>
                  <th className="text-right">P50 LCP</th>
                  <th className="text-right">P75 LCP</th>
                </tr>
              </thead>
              <tbody>
                {data.behavior.rumByCountry.map((r) => (
                  <tr key={r.countryCode}>
                    <td className="font-medium">{r.countryName}</td>
                    <td className="text-right tabular-nums">{fmt(r.samples)}</td>
                    <td className="text-right font-mono text-xs">{msLabel(r.p50TtfbMs)}</td>
                    <td className="text-right font-mono text-xs">{msLabel(r.p75TtfbMs)}</td>
                    <td className="text-right font-mono text-xs">{msLabel(r.p50FcpMs)}</td>
                    <td className="text-right font-mono text-xs font-semibold" style={{ color: (r.p50LcpMs ?? 0) > 2500 ? 'var(--ops-warn)' : 'var(--ops-ink)' }}>
                      {msLabel(r.p50LcpMs)}
                    </td>
                    <td className="text-right font-mono text-xs">{msLabel(r.p75LcpMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      {/* Recent Sessions Detail Table */}
      <AdminSectionCard
        title="近期访问会话明细（最新 60 次完整进站记录）"
        description="自动过滤搜索引擎爬虫与自动化抓取；包含进站时刻、真实停留时长、浏览深度、入口→离站路径与来源，点击已登录学员直达 360° 档案"
        noPadding
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜地区 / 时区 / 来源 / 学员"
              className="ops-input h-8 w-44 text-xs"
            />
            <button type="button" onClick={() => setOnlyAuthed((v) => !v)} className={`ops-btn ops-btn-sm ${onlyAuthed ? 'ops-btn-primary' : ''}`}>
              仅看已登录
            </button>
            <button type="button" onClick={() => setMaskIps((v) => !v)} className="ops-btn ops-btn-sm">
              {maskIps ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {maskIps ? '完整 IP' : '脱敏 IP'}
            </button>
          </div>
        }
      >
        {filteredSessions.length === 0 ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>暂无符合条件的会话记录</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>进站时间 (UTC+8)</th>
                  <th>停留 / 页数</th>
                  <th>入口 → 离站</th>
                  <th>渠道 / 来源</th>
                  <th>地区 / 时区</th>
                  <th>IP</th>
                  <th className="text-right">身份</th>
                </tr>
              </thead>
              <tbody>
                {filteredSessions.slice(0, 40).map((s) => {
                  const justArrived = isJustArrivedSession(s.startedAt, s.activeSeconds, data.generatedAt);
                  return (
                  <tr key={s.sessionId}>
                    <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                      {formatShanghaiShort(s.startedAt)}
                      {s.localHour !== null ? (
                        <span className="ml-1.5 rounded px-1 py-0.5 text-[10px]" style={{ backgroundColor: 'var(--ops-subtle)' }}>
                          当地 {String(s.localHour).padStart(2, '0')}h
                        </span>
                      ) : null}
                    </td>
                    <td className="text-xs whitespace-nowrap tabular-nums">
                      {justArrived ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400" title="进站不足 25 秒，等待首次停留心跳">
                          刚进站
                        </span>
                      ) : s.activeSeconds === 0 ? (
                        <span className="font-semibold" style={{ color: 'var(--ops-muted)' }} title="未收到停留心跳（可能秒关页面或浏览器拦截上报）">
                          &lt; 2s
                        </span>
                      ) : (
                        <span className="font-semibold">{formatDurationSec(s.activeSeconds)}</span>
                      )}
                      <span className="ml-1.5" style={{ color: 'var(--ops-muted)' }}>{s.pageviews} 页</span>
                      {s.isBounce && !justArrived ? <span className="ml-1.5 text-[10.5px] text-amber-600">跳出</span> : null}
                    </td>
                    <td className="max-w-[220px] truncate text-xs" title={`${s.entryPath} → ${s.exitPath}`}>
                      {formatPathLabel(s.entryPath)}
                      {s.exitPath !== s.entryPath ? <span style={{ color: 'var(--ops-muted)' }}> → {formatPathLabel(s.exitPath)}</span> : null}
                    </td>
                    <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                      {CHANNEL_LABELS[s.channelGroup] || s.channelGroup} · {s.sourceLabel}
                    </td>
                    <td className="text-xs whitespace-nowrap">
                      {[s.countryName, s.cityName].filter(Boolean).join(' · ') || '—'}
                      {s.clientTz ? <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{s.clientTz}</div> : null}
                    </td>
                    <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                      {(maskIps ? s.ipMasked : s.ipAddress) || '—'}
                    </td>
                    <td className="text-right whitespace-nowrap">
                      {s.isAuthenticated && s.userId ? (
                        <button type="button" onClick={() => onOpenStudent(s.userId!)} className="hover:opacity-80">
                          <AdminStatusPill label={s.studentName || s.studentCode || '已登录'} tone="emerald" />
                        </button>
                      ) : (
                        <AdminStatusPill label={s.isReturning ? '回访访客' : '新访客'} tone={s.isReturning ? 'amber' : 'slate'} />
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>
    </div>
  );
}
