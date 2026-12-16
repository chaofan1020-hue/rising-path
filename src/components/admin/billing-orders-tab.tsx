'use client';

import { useCallback, useEffect, useState } from 'react';
import { Ban, CreditCard, Loader2, RefreshCw, RotateCcw, Save, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
  type StatusTone,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type Order = {
  id: number;
  order_no: string;
  plan_code: string;
  status: string;
  provider: string;
  amount_minor: number | null;
  credits_granted: number;
  created_at: string;
  attempts: Array<{ channel: string; status: string }>;
};
type Summary = { total: number; grossAmountMinor: number; paidAmountMinor: number };
type Plan = {
  plan_code: string;
  name: string | Record<string, string>;
  amount_minor: number;
  display_amount_minor: number;
  credits: number;
  version: number;
  is_active: boolean;
};

const STATUS_LABEL: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: '待支付', tone: 'amber' },
  created: { label: '已创建', tone: 'slate' },
  paid: { label: '已支付', tone: 'emerald' },
  cancelled: { label: '已取消', tone: 'rose' },
  failed: { label: '失败', tone: 'rose' },
  expired: { label: '已过期', tone: 'slate' },
  refunded: { label: '已退款', tone: 'slate' },
  partially_refunded: { label: '退款中', tone: 'amber' },
};

const money = (minor: number | null | undefined) => `¥${(Number(minor || 0) / 100).toFixed(2)}`;
const planName = (name: Plan['name'], code: string) => (typeof name === 'string' ? name : name?.['zh-CN'] || name?.en || code);

export function BillingOrdersTab() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.billingWrite);

  const [orders, setOrders] = useState<Order[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { amount: string; displayAmount: string; credits: string }>>({});
  const [summary, setSummary] = useState<Summary | null>(null);
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (status !== 'all') q.set('status', status);
      if (search.trim()) q.set('search', search.trim());
      const res = await fetch(`/api/admin/billing?${q.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '读取支付订单失败');
      setOrders(json.data?.orders || []);
      setSummary(json.data?.summary || null);
      const loadedPlans: Plan[] = json.data?.plans || [];
      setPlans(loadedPlans);
      setDrafts(
        Object.fromEntries(
          loadedPlans.map((p) => [
            p.plan_code,
            {
              amount: (p.amount_minor / 100).toFixed(2),
              displayAmount: (p.display_amount_minor / 100).toFixed(2),
              credits: String(p.credits),
            },
          ]),
        ),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取支付订单失败');
    } finally {
      setLoading(false);
    }
  }, [search, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const operate = async (orderId: number, action: 'cancel' | 'refund') => {
    setWorking(orderId);
    setError('');
    try {
      const res = await fetch('/api/admin/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, action }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '订单操作失败');
      setNotice(action === 'cancel' ? '订单已取消' : '已发起退款');
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '订单操作失败');
    } finally {
      setWorking(null);
    }
  };

  const savePlan = async (plan: Plan) => {
    const d = drafts[plan.plan_code];
    const amountMinor = Math.round(Number(d?.amount) * 100);
    const displayAmountMinor = Math.round(Number(d?.displayAmount) * 100);
    const credits = Number(d?.credits);
    if (!Number.isFinite(amountMinor) || amountMinor < 0 || !Number.isFinite(displayAmountMinor) || !Number.isFinite(credits)) {
      setError('请填写合法的价格与积分数字');
      return;
    }
    setWorking(-1);
    setError('');
    try {
      const res = await fetch('/api/admin/billing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_plan',
          planCode: plan.plan_code,
          amountMinor,
          displayAmountMinor,
          credits,
          expectedVersion: plan.version,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '保存套餐失败');
      setNotice(`套餐「${plan.plan_code}」已更新`);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存套餐失败');
    } finally {
      setWorking(null);
    }
  };

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <div className="grid gap-3 sm:grid-cols-3">
        <AdminKpiCard label="订单总数" value={summary?.total ?? 0} tone="default" />
        <AdminKpiCard label="订单总额" value={money(summary?.grossAmountMinor)} tone="default" />
        <AdminKpiCard label="已支付实收" value={money(summary?.paidAmountMinor)} tone="emerald" />
      </div>

      {canWrite && plans.length > 0 && (
        <AdminSectionCard noPadding title="套餐定价" description="修改仅对新订单生效">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">套餐</th>
                  <th className="px-4 py-2.5">人民币扣款 (¥)</th>
                  <th className="px-4 py-2.5">美元展示 ($)</th>
                  <th className="px-4 py-2.5">发放积分</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((p) => (
                  <tr key={p.plan_code}>
                    <td className="px-5 py-2.5">
                      <div className="font-medium">{planName(p.name, p.plan_code)}</div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--admin-muted-2)' }}>{p.plan_code} · v{p.version}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <Input className="h-8 w-28 text-xs tabular-nums" value={drafts[p.plan_code]?.amount ?? ''} onChange={(e) => setDrafts((c) => ({ ...c, [p.plan_code]: { ...c[p.plan_code], amount: e.target.value } }))} />
                    </td>
                    <td className="px-4 py-2.5">
                      <Input className="h-8 w-28 text-xs tabular-nums" value={drafts[p.plan_code]?.displayAmount ?? ''} onChange={(e) => setDrafts((c) => ({ ...c, [p.plan_code]: { ...c[p.plan_code], displayAmount: e.target.value } }))} />
                    </td>
                    <td className="px-4 py-2.5">
                      <Input className="h-8 w-28 text-xs tabular-nums" value={drafts[p.plan_code]?.credits ?? ''} onChange={(e) => setDrafts((c) => ({ ...c, [p.plan_code]: { ...c[p.plan_code], credits: e.target.value } }))} />
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" disabled={working !== null} onClick={() => void savePlan(p)}>
                        <Save className="mr-1 h-3 w-3" />保存
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminSectionCard>
      )}

      <AdminSectionCard
        noPadding
        title={`订单记录（${orders.length}）`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void load(); }} placeholder="搜订单号…" className="h-8 pl-8 text-xs" />
            </div>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部状态</SelectItem>
                {Object.entries(STATUS_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={6} cols={6} />
        ) : orders.length === 0 ? (
          <AdminEmptyState icon={<CreditCard className="h-5 w-5" />} title="暂无订单记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">订单号</th>
                  <th className="px-4 py-2.5">套餐</th>
                  <th className="px-4 py-2.5 text-right">金额</th>
                  <th className="px-4 py-2.5 text-right">积分</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const meta = STATUS_LABEL[o.status] || { label: o.status, tone: 'slate' as StatusTone };
                  const busy = working === o.id;
                  return (
                    <tr key={o.id}>
                      <td className="px-5 py-2.5 font-mono text-xs">{o.order_no}</td>
                      <td className="px-4 py-2.5 text-xs">{o.plan_code}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-medium">{money(o.amount_minor)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{o.credits_granted}</td>
                      <td className="px-4 py-2.5"><AdminStatusPill label={meta.label} tone={meta.tone} /></td>
                      <td className="px-5 py-2.5 text-right">
                        {canWrite && ['pending', 'created'].includes(o.status) && (
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void operate(o.id, 'cancel')}>
                            <Ban className="mr-1 h-3 w-3" />取消
                          </Button>
                        )}
                        {canWrite && ['paid', 'partially_refunded'].includes(o.status) && (
                          <Button variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void operate(o.id, 'refund')}>
                            {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <RotateCcw className="mr-1 h-3 w-3" />}
                            退款
                          </Button>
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
