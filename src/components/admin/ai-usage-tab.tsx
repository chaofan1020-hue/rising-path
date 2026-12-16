'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { formatAiFeature, formatCount, formatEstimatedCosts } from '@/components/admin/format';

type RangeKey = '7d' | '30d' | '90d' | 'all';

interface Summary {
  call_count: number;
  successful_calls: number;
  failed_calls: number;
  total_tokens: number;
  estimated_costs: Record<string, number | string>;
}

interface FeatureRow extends Summary {
  feature: string;
}

interface UsageEvent {
  id: number;
  feature: string;
  provider: string;
  model: string | null;
  status: 'success' | 'error';
  total_tokens: number | null;
  duration_ms: number | null;
  estimated_cost: number | string | null;
  currency: string;
  created_at: string;
}

const RANGES: Array<{ id: RangeKey; label: string }> = [
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: '90d', label: '近 90 天' },
  { id: 'all', label: '全部' },
];

function rangeParams(range: RangeKey) {
  const params = new URLSearchParams({ limit: '50' });
  if (range !== 'all') {
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    params.set('from', new Date(Date.now() - days * 86_400_000).toISOString());
    params.set('to', new Date().toISOString());
  }
  return params;
}

export function AiUsageTab() {
  const [range, setRange] = useState<RangeKey>('7d');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [features, setFeatures] = useState<FeatureRow[]>([]);
  const [events, setEvents] = useState<UsageEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/admin/ai-usage?${rangeParams(range).toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '读取 AI 用量失败');
      setSummary(json.data?.summary || null);
      setFeatures(json.data?.features || []);
      setEvents(json.data?.events || []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取 AI 用量失败');
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    void load();
  }, [load]);

  const successRate =
    summary && summary.call_count > 0 ? `${((summary.successful_calls / summary.call_count) * 100).toFixed(1)}%` : '—';

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <AdminSegmentedTabs items={RANGES} value={range} onChange={setRange} />
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 text-xs" asChild>
            <a href={`/api/admin/ai-usage/export?${rangeParams(range).toString()}`}>
              <Download className="mr-1.5 h-3.5 w-3.5" />导出 CSV
            </a>
          </Button>
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <AdminKpiCard label="总调用次数" value={formatCount(summary?.call_count || 0)} sub={`失败 ${formatCount(summary?.failed_calls || 0)}`} tone="lime" />
        <AdminKpiCard label="调用成功率" value={successRate} sub={`成功 ${formatCount(summary?.successful_calls || 0)}`} tone="emerald" />
        <AdminKpiCard label="总 Token 消耗" value={formatCount(summary?.total_tokens || 0)} sub="输入 + 输出合计" />
        <AdminKpiCard label="估算成本" value={summary ? formatEstimatedCosts(summary.estimated_costs) : '—'} sub="按已配置模型单价估算" />
      </div>

      <AdminSectionCard noPadding title="按功能模块成本聚合">
        {loading ? (
          <AdminTableSkeleton rows={5} cols={5} />
        ) : features.length === 0 ? (
          <AdminEmptyState icon={<Activity className="h-5 w-5" />} title="当前时间段暂无 AI 调用记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">功能</th>
                  <th className="px-4 py-2.5 text-right">调用数</th>
                  <th className="px-4 py-2.5 text-right">失败</th>
                  <th className="px-4 py-2.5 text-right">Tokens</th>
                  <th className="px-5 py-2.5 text-right">估算费用</th>
                </tr>
              </thead>
              <tbody>
                {features.map((f) => (
                  <tr key={f.feature}>
                    <td className="px-5 py-2.5 font-medium">{formatAiFeature(f.feature)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatCount(f.call_count)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-rose-600">{formatCount(f.failed_calls)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>{formatCount(f.total_tokens)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums font-medium">{formatEstimatedCosts(f.estimated_costs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      <AdminSectionCard noPadding title={`最近调用明细（最新 ${events.length} 条）`}>
        {loading ? (
          <AdminTableSkeleton rows={6} cols={6} />
        ) : events.length === 0 ? (
          <AdminEmptyState title="暂无调用明细" />
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full min-w-[740px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">功能 / 模型</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5 text-right">Tokens</th>
                  <th className="px-4 py-2.5 text-right">耗时</th>
                  <th className="px-4 py-2.5 text-right">费用</th>
                  <th className="px-5 py-2.5 text-right">时间</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="px-5 py-2.5">
                      <div className="font-medium">{formatAiFeature(ev.feature)}</div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--admin-muted-2)' }}>
                        {ev.provider}{ev.model ? ` / ${ev.model}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <AdminStatusPill label={ev.status === 'success' ? '成功' : '失败'} tone={ev.status === 'success' ? 'emerald' : 'rose'} />
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{ev.total_tokens ? formatCount(ev.total_tokens) : '—'}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                      {ev.duration_ms ? `${ev.duration_ms}ms` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {ev.estimated_cost !== null ? `${ev.currency} ${Number(ev.estimated_cost).toFixed(4)}` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                      {new Date(ev.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>
    </div>
  );
}
