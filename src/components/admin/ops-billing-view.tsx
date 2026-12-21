'use client';

import { useEffect, useMemo, useState } from 'react';
import { Activity, Download, RefreshCw } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { OpsOrdersPanel, type BillingOrder, type BillingPlan } from '@/components/admin/ops-orders-panel';
import { formatAiFeature, formatCount, formatEstimatedCosts } from '@/components/admin/format';
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type RangeKey = '7d' | '30d' | '90d' | 'all';

interface UsageSummary {
  call_count: number;
  successful_calls: number;
  failed_calls: number;
  total_tokens: number;
  estimated_costs: Record<string, number | string>;
}

interface FeatureRow extends UsageSummary {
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
  created_at: string;
}

function buildRangeQuery(range: RangeKey): string {
  const p = new URLSearchParams({ limit: '50' });
  if (range !== 'all') {
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
    const nowHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    p.set('from', new Date(nowHour - days * 86_400_000).toISOString());
    p.set('to', new Date(nowHour + 3_600_000).toISOString());
  }
  return p.toString();
}

export function OpsBillingView() {
  const { hasPermission } = useAdminPermissions();
  const { route, navigate } = useOpsRouter();
  const canWriteBilling = hasPermission(ADMIN_PERMISSIONS.billingWrite);
  const subView = route.sub === 'orders' ? 'orders' : 'usage';

  const [range, setRange] = useState<RangeKey>('7d');
  const [orderStatus, setOrderStatus] = useState('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { amount: string; displayAmount: string; credits: string }>>({});
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const rangeQs = useMemo(() => buildRangeQuery(range), [range]);
  const usageQ = useAdminQuery<{
    data?: { summary?: UsageSummary; features?: FeatureRow[]; events?: UsageEvent[] };
  }>(subView === 'usage' ? `/api/admin/ai-usage?${rangeQs}` : null);

  const orderParams = new URLSearchParams({ limit: '100' });
  if (orderStatus !== 'all') orderParams.set('status', orderStatus);
  if (orderSearch) orderParams.set('search', orderSearch);

  const billingQ = useAdminQuery<{
    data?: {
      orders?: BillingOrder[];
      plans?: BillingPlan[];
      summary?: { total: number; grossAmountMinor: number; paidAmountMinor: number };
    };
  }>(subView === 'orders' ? `/api/admin/billing?${orderParams.toString()}` : null);

  const plans = useMemo(() => billingQ.data?.data?.plans ?? [], [billingQ.data]);
  useEffect(() => {
    setDrafts(
      Object.fromEntries(
        plans.map((p) => [
          p.plan_code,
          {
            amount: (p.amount_minor / 100).toFixed(2),
            displayAmount: (p.display_amount_minor / 100).toFixed(2),
            credits: String(p.credits),
          },
        ]),
      ),
    );
  }, [plans]);

  const usageSum = usageQ.data?.data?.summary;
  const features = usageQ.data?.data?.features || [];
  const events = usageQ.data?.data?.events || [];

  const operateOrder = async (orderId: number, action: 'cancel' | 'refund') => {
    setWorkingId(orderId);
    setErr('');
    try {
      const res = await fetch('/api/admin/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, action }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || '操作失败');
      setNotice(action === 'cancel' ? '已取消该订单' : '已发起订单退款');
      invalidateAdminCache('/api/admin/billing');
      await billingQ.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setWorkingId(null);
    }
  };

  const savePlan = async (plan: BillingPlan) => {
    const d = drafts[plan.plan_code];
    if (!d) return;
    setWorkingId(-1);
    setErr('');
    try {
      const res = await fetch('/api/admin/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_plan',
          planCode: plan.plan_code,
          amountMinor: Math.round(Number(d.amount) * 100),
          displayAmountMinor: Math.round(Number(d.displayAmount) * 100),
          credits: Number(d.credits),
          expectedVersion: plan.version,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || '更新套餐失败');
      setNotice(`已更新套餐「${plan.plan_code}」`);
      invalidateAdminCache('/api/admin/billing');
      await billingQ.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '更新套餐失败');
    } finally {
      setWorkingId(null);
    }
  };

  return (
    <AdminPageShell
      title="AI 成本与订单"
      permission={[ADMIN_PERMISSIONS.dashboardRead, ADMIN_PERMISSIONS.billingRead]}
      refreshing={usageQ.refreshing || billingQ.refreshing}
      tabs={
        <AdminSegmentedTabs
          items={[
            { id: 'usage', label: 'AI 模型成本与调用' },
            { id: 'orders', label: '支付订单与充值套餐' },
          ]}
          value={subView}
          onChange={(next) => navigate({ view: 'billing', sub: next }, true)}
        />
      }
      actions={
        subView === 'usage' ? (
          <div className="flex items-center gap-1.5">
            <AdminSegmentedTabs
              items={[
                { id: '7d', label: '7天' },
                { id: '30d', label: '30天' },
                { id: '90d', label: '90天' },
                { id: 'all', label: '全部' },
              ]}
              value={range}
              onChange={setRange}
            />
            <a href={`/api/admin/ai-usage/export?${rangeQs}`} className="ops-btn">
              <Download className="h-3.5 w-3.5" />导出 CSV
            </a>
            <button type="button" onClick={() => void usageQ.reload(true)} className="ops-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${usageQ.refreshing ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <OpsSearchInput value={orderSearch} onChange={setOrderSearch} placeholder="搜订单号 / 套餐…" className="w-52" />
            <button type="button" onClick={() => void billingQ.reload(true)} className="ops-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${billingQ.refreshing ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        )
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {err || usageQ.error || billingQ.error ? (
          <AdminBanner tone="error" message={err || usageQ.error || billingQ.error} onDismiss={() => setErr('')} />
        ) : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        {subView === 'usage' ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <AdminKpiCard label="总调用次数" value={formatCount(usageSum?.call_count || 0)} sub={`失败 ${formatCount(usageSum?.failed_calls || 0)}`} tone="lime" />
              <AdminKpiCard
                label="接口成功率"
                value={usageSum && usageSum.call_count > 0 ? `${((usageSum.successful_calls / usageSum.call_count) * 100).toFixed(1)}%` : '—'}
                sub={`成功 ${formatCount(usageSum?.successful_calls || 0)}`}
                tone="emerald"
              />
              <AdminKpiCard label="总 Token 消耗" value={formatCount(usageSum?.total_tokens || 0)} sub="输入 + 输出合计" />
              <AdminKpiCard label="估算成本费用" value={usageSum ? formatEstimatedCosts(usageSum.estimated_costs) : '—'} sub="按模型单价自动折算" />
            </div>

            <div className="grid gap-5 lg:grid-cols-12">
              <AdminSectionCard noPadding title="按业务模块成本分布" className="lg:col-span-5">
                {usageQ.initialLoading ? (
                  <AdminTableSkeleton rows={5} cols={4} />
                ) : features.length === 0 ? (
                  <AdminEmptyState icon={<Activity className="h-5 w-5" />} title="暂无 AI 调用记录" />
                ) : (
                  <table className="ops-table">
                    <thead><tr><th>功能</th><th className="text-right">调用</th><th className="text-right">失败</th><th className="text-right">估算费用</th></tr></thead>
                    <tbody>
                      {features.map((f) => (
                        <tr key={f.feature}>
                          <td className="font-medium">{formatAiFeature(f.feature)}</td>
                          <td className="text-right">{formatCount(f.call_count)}</td>
                          <td className="text-right text-rose-500">{formatCount(f.failed_calls)}</td>
                          <td className="text-right font-semibold">{formatEstimatedCosts(f.estimated_costs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </AdminSectionCard>

              <AdminSectionCard noPadding title={`最近调用实时流（${events.length} 条）`} className="lg:col-span-7">
                {usageQ.initialLoading ? (
                  <AdminTableSkeleton rows={6} cols={5} />
                ) : events.length === 0 ? (
                  <AdminEmptyState title="暂无调用流水" />
                ) : (
                  <div className="max-h-[56vh] overflow-y-auto">
                    <table className="ops-table">
                      <thead><tr><th>时间</th><th>功能 / 模型</th><th>状态</th><th className="text-right">耗时</th><th className="text-right">Tokens</th></tr></thead>
                      <tbody>
                        {events.map((ev) => (
                          <tr key={ev.id}>
                            <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>{new Date(ev.created_at).toLocaleTimeString('zh-CN')}</td>
                            <td>
                              <div className="font-medium">{formatAiFeature(ev.feature)}</div>
                              <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{ev.provider} · {ev.model || '—'}</div>
                            </td>
                            <td><AdminStatusPill label={ev.status === 'success' ? '成功' : '失败'} tone={ev.status === 'success' ? 'emerald' : 'rose'} /></td>
                            <td className="text-right text-xs" style={{ color: 'var(--ops-muted)' }}>{ev.duration_ms ? `${ev.duration_ms}ms` : '—'}</td>
                            <td className="text-right">{ev.total_tokens ? formatCount(ev.total_tokens) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </AdminSectionCard>
            </div>
          </>
        ) : (
          <OpsOrdersPanel
            orders={billingQ.data?.data?.orders || []}
            plans={plans}
            summary={billingQ.data?.data?.summary}
            drafts={drafts}
            orderStatus={orderStatus}
            loading={billingQ.initialLoading}
            workingId={workingId}
            canWrite={canWriteBilling}
            onOrderStatusChange={setOrderStatus}
            onDraftChange={(code, next) => setDrafts((c) => ({ ...c, [code]: next }))}
            onSavePlan={(p) => void savePlan(p)}
            onOperateOrder={(id, act) => void operateOrder(id, act)}
          />
        )}
      </div>
    </AdminPageShell>
  );
}
