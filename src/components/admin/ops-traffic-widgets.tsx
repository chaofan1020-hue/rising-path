'use client';

import { useMemo, useState } from 'react';
import { Check, Copy, Monitor, Search, Smartphone, Tablet } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AdminStatusPill } from '@/components/admin/ui-primitives';
import type { AdminSiteTrafficData } from '@/app/api/admin/traffic/route';

const fmt = (n: number | null | undefined) => new Intl.NumberFormat('zh-CN').format(Number(n || 0));

const PATH_LABELS: Record<string, string> = {
  '/': '官网首页 (/)',
  '/about': '关于我们 (/about)',
  '/login': '登录注册 (/login)',
  '/app': '工作台 (/app)',
  '/app#jobs': '岗位搜索 (/app#jobs)',
  '/app#diag': '诊断工作台 (/app#diag)',
  '/app#ats': 'ATS 优化 (/app#ats)',
  '/app#mock': 'AI 面试 (/app#mock)',
  '/app#pts': '积分流水 (/app#pts)',
  '/app#credits': '积分流水 (/app#credits)',
  '/app#resume': '简历管理 (/app#resume)',
  '/app#resumes': '简历管理 (/app#resumes)',
  '/app#me': '个人中心 (/app#me)',
  '/app#profile': '个人信息 (/app#profile)',
  '/app#company': '公司主页 (/app#company)',
};

export function formatPathLabel(path: string): string {
  return PATH_LABELS[path] || path;
}

function formatShanghaiTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

function formatLocation(v: AdminSiteTrafficData['recentVisits'][number]): string {
  const parts = [v.countryName, v.cityName || v.regionName].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  if (v.countryCode === 'LOCAL') return '内网 / 本机';
  return '解析中…';
}

function DeviceIcon({ type }: { type: 'desktop' | 'mobile' | 'tablet' }) {
  if (type === 'mobile') return <Smartphone className="h-3.5 w-3.5 shrink-0" />;
  if (type === 'tablet') return <Tablet className="h-3.5 w-3.5 shrink-0" />;
  return <Monitor className="h-3.5 w-3.5 shrink-0" />;
}

export function TrafficTrendChart({
  days,
  series,
}: {
  days: number;
  series: AdminSiteTrafficData['dailySeries'];
}) {
  const [chartMode, setChartMode] = useState<'visitors' | 'pv'>('visitors');

  return (
    <div className="ops-inset p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">每日访问人数趋势（近 {days} 天）</div>
          <div className="mt-0.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
            {chartMode === 'visitors'
              ? '翠绿实线为独立访客 UV，琥珀虚线为独立 IP 数'
              : '每日全站有效浏览次数 PV（已自动过滤爬虫）'}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setChartMode('visitors')}
            className={`ops-btn ops-btn-sm ${chartMode === 'visitors' ? 'ops-btn-primary' : ''}`}
          >
            UV / IP 走势
          </button>
          <button
            type="button"
            onClick={() => setChartMode('pv')}
            className={`ops-btn ops-btn-sm ${chartMode === 'pv' ? 'ops-btn-primary' : ''}`}
          >
            PV 浏览量
          </button>
        </div>
      </div>

      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series} margin={{ top: 8, right: 10, left: -16, bottom: 0 }}>
            <defs>
              <linearGradient id="opsTrafficUvGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#10b981" stopOpacity={0.34} />
                <stop offset="100%" stopColor="#10b981" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id="opsTrafficIpGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.22} />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity={0.01} />
              </linearGradient>
              <linearGradient id="opsTrafficPvGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#0ea5e9" stopOpacity={0.32} />
                <stop offset="100%" stopColor="#0ea5e9" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--ops-border)" vertical={false} />
            <XAxis
              dataKey="date"
              tickFormatter={(d: string) => d.slice(5)}
              tick={{ fill: 'var(--ops-muted)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: 'var(--ops-muted)', fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const row = payload[0]?.payload as AdminSiteTrafficData['dailySeries'][number] | undefined;
                if (!row) return null;
                return (
                  <div
                    className="rounded-xl border px-3.5 py-2.5 text-xs shadow-lg"
                    style={{
                      backgroundColor: 'var(--ops-panel)',
                      borderColor: 'var(--ops-border-strong)',
                      color: 'var(--ops-ink)',
                    }}
                  >
                    <div className="mb-1.5 font-mono font-semibold">{label}</div>
                    <div className="space-y-1 tabular-nums">
                      <div className="flex justify-between gap-5">
                        <span style={{ color: 'var(--ops-muted)' }}>独立访客 UV</span>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">{fmt(row.uv)}</span>
                      </div>
                      <div className="flex justify-between gap-5">
                        <span style={{ color: 'var(--ops-muted)' }}>独立 IP 数</span>
                        <span className="font-semibold text-amber-600 dark:text-amber-400">{fmt(row.uniqueIps)}</span>
                      </div>
                      <div className="flex justify-between gap-5">
                        <span style={{ color: 'var(--ops-muted)' }}>页面访问 PV</span>
                        <span className="font-semibold">{fmt(row.pv)}</span>
                      </div>
                      <div className="flex justify-between gap-5">
                        <span style={{ color: 'var(--ops-muted)' }}>已登录访客</span>
                        <span>{fmt(row.authedUv)}</span>
                      </div>
                    </div>
                  </div>
                );
              }}
            />
            {chartMode === 'visitors' ? (
              <>
                <Area
                  type="monotone"
                  dataKey="uv"
                  name="独立访客 UV"
                  stroke="#10b981"
                  strokeWidth={2.2}
                  fill="url(#opsTrafficUvGrad)"
                  activeDot={{ r: 4 }}
                />
                <Area
                  type="monotone"
                  dataKey="uniqueIps"
                  name="独立 IP"
                  stroke="#f59e0b"
                  strokeWidth={1.8}
                  strokeDasharray="4 3"
                  fill="url(#opsTrafficIpGrad)"
                  activeDot={{ r: 3.5 }}
                />
              </>
            ) : (
              <Area
                type="monotone"
                dataKey="pv"
                name="页面访问 PV"
                stroke="#0ea5e9"
                strokeWidth={2.2}
                fill="url(#opsTrafficPvGrad)"
                activeDot={{ r: 4 }}
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function TrafficRecentTable({
  visits,
  maskIps,
  onOpenStudent,
}: {
  visits: AdminSiteTrafficData['recentVisits'];
  maskIps: boolean;
  onOpenStudent?: (userId: string) => void;
}) {
  const [onlyAuthed, setOnlyAuthed] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [showAllRows, setShowAllRows] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const filteredVisits = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return visits.filter((item) => {
      if (onlyAuthed && !item.isAuthenticated) return false;
      if (!q) return true;
      return [
        item.ipAddress,
        item.ipMasked,
        item.countryName,
        item.regionName,
        item.cityName,
        item.path,
        item.referrerHost,
        item.utmSource,
        item.userAgentFamily,
        item.studentName,
        item.studentCode,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [visits, onlyAuthed, searchText]);

  const copyIp = (id: number, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
  };

  const visibleVisits = showAllRows ? filteredVisits : filteredVisits.slice(0, 12);

  return (
    <div className="ops-inset overflow-hidden">
      <div
        className="flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-3"
        style={{ borderColor: 'var(--ops-border)' }}
      >
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">最近访客 IP 明细</span>
          <span className="text-xs tabular-nums" style={{ color: 'var(--ops-muted)' }}>
            匹配 {filteredVisits.length} 条（最新 60 条 · 仅管理员可见）
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5"
              style={{ color: 'var(--ops-muted)' }}
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜 IP / 地区 / 页面 / 来源"
              className="h-8 w-52 rounded-lg border pl-8 pr-2.5 text-xs outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => setOnlyAuthed((v) => !v)}
            className={`ops-btn ops-btn-sm ${onlyAuthed ? 'ops-btn-primary' : ''}`}
          >
            仅看已登录
          </button>
        </div>
      </div>

      {visibleVisits.length === 0 ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ops-muted)' }}>
          暂无符合条件的访客记录（用户进入官网或工作台后将实时出现在此处）
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>访问时间</th>
                  <th>IP 地址</th>
                  <th>归属地</th>
                  <th>访问页面</th>
                  <th>来源</th>
                  <th>设备 / 浏览器</th>
                  <th className="text-right">身份</th>
                </tr>
              </thead>
              <tbody>
                {visibleVisits.map((v) => {
                  const shownIp = maskIps ? v.ipMasked : v.ipAddress;
                  return (
                    <tr key={v.id}>
                      <td className="font-mono text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                        {formatShanghaiTime(v.visitedAt)}
                      </td>
                      <td className="font-mono text-xs whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span>{shownIp}</span>
                          {!maskIps && v.ipAddress !== 'unknown' ? (
                            <button
                              type="button"
                              onClick={() => copyIp(v.id, v.ipAddress)}
                              className="opacity-55 hover:opacity-100"
                              title="复制 IP"
                            >
                              {copiedId === v.id ? (
                                <Check className="h-3 w-3 text-emerald-500" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          ) : null}
                        </span>
                      </td>
                      <td className="text-xs whitespace-nowrap">{formatLocation(v)}</td>
                      <td className="max-w-[200px] truncate font-mono text-xs" title={v.path}>
                        {v.path}
                      </td>
                      <td className="max-w-[160px] truncate text-xs" style={{ color: 'var(--ops-muted)' }}>
                        {v.utmSource || v.referrerHost || '直接访问'}
                      </td>
                      <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                        <span className="inline-flex items-center gap-1.5">
                          <DeviceIcon type={v.deviceType} />
                          <span>{v.userAgentFamily || v.deviceType}</span>
                        </span>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {v.isAuthenticated && v.userId && onOpenStudent ? (
                          <button
                            type="button"
                            onClick={() => onOpenStudent(v.userId!)}
                            className="inline-flex items-center gap-1 rounded-full transition-opacity hover:opacity-80"
                            title={`查看学员 ${v.studentName || v.studentCode || ''} 的 360° 档案`}
                          >
                            <AdminStatusPill
                              label={v.studentName ? `已登录 · ${v.studentName}` : v.studentCode ? `已登录 · ${v.studentCode}` : '已登录'}
                              tone="emerald"
                            />
                          </button>
                        ) : (
                          <AdminStatusPill
                            label={v.isAuthenticated ? '已登录' : '访客'}
                            tone={v.isAuthenticated ? 'emerald' : 'slate'}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filteredVisits.length > 12 ? (
            <div className="border-t px-4 py-2.5 text-center" style={{ borderColor: 'var(--ops-border)' }}>
              <button
                type="button"
                onClick={() => setShowAllRows((v) => !v)}
                className="ops-btn ops-btn-sm"
              >
                {showAllRows ? '收起记录' : `展开全部 ${filteredVisits.length} 条记录`}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
