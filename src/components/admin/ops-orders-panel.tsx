'use client';

import { Ban, CreditCard, RotateCcw, Save } from 'lucide-react';
import {
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
  type StatusTone,
} from '@/components/admin/ui-primitives';

export type BillingOrder = {
  id: number;
  order_no: string;
  plan_code: string;
  status: string;
  provider: string;
  amount_minor: number | null;
  credits_granted: number;
  created_at: string;
};

export type BillingPlan = {
  plan_code: string;
  name: string | Record<string, string>;
  amount_minor: number;
  display_amount_minor: number;
  credits: number;
  version: number;
};

const ORDER_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: '待支付', tone: 'amber' },
  created: { label: '已创建', tone: 'slate' },
  paid: { label: '已支付', tone: 'emerald' },
  cancelled: { label: '已取消', tone: 'rose' },
  failed: { label: '失败', tone: 'rose' },
  refunded: { label: '已退款', tone: 'slate' },
};

const money = (minor: number | null | undefined) => `¥${(Number(minor || 0) / 100).toFixed(2)}`;
const planName = (name: BillingPlan['name'], code: string) =>
  typeof name === 'string' ? name : name?.['zh-CN'] || name?.en || code;

export function OpsOrdersPanel({
  orders,
  plans,
  summary,
  drafts,
  orderStatus,
  loading,
  workingId,
  canWrite,
  onOrderStatusChange,
  onDraftChange,
  onSavePlan,
  onOperateOrder,
}: {
  orders: BillingOrder[];
  plans: BillingPlan[];
  summary?: { total: number; grossAmountMinor: number; paidAmountMinor: number };
  drafts: Record<string, { amount: string; displayAmount: string; credits: string }>;
  orderStatus: string;
  loading: boolean;
  workingId: number | null;
  canWrite: boolean;
  onOrderStatusChange: (next: string) => void;
  onDraftChange: (planCode: string, patch: { amount: string; displayAmount: string; credits: string }) => void;
  onSavePlan: (plan: BillingPlan) => void;
  onOperateOrder: (orderId: number, action: 'cancel' | 'refund') => void;
}) {
  return (
    <>
      <div className="grid gap-2.5 sm:grid-cols-3">
        <AdminKpiCard label="订单总数" value={summary?.total ?? 0} />
        <AdminKpiCard label="累计下单金额" value={money(summary?.grossAmountMinor)} />
        <AdminKpiCard label="已支付实收总额" value={money(summary?.paidAmountMinor)} tone="emerald" />
      </div>

      {canWrite && plans.length > 0 ? (
        <AdminSectionCard noPadding title="充值套餐配置">
          <table className="ops-table">
            <thead>
              <tr>
                <th>套餐名称</th>
                <th>人民币扣款 (¥)</th>
                <th>美元标价 ($)</th>
                <th>到账积分</th>
                <th className="text-right">保存</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => {
                const d = drafts[p.plan_code] || { amount: '', displayAmount: '', credits: '' };
                return (
                  <tr key={p.plan_code}>
                    <td>
                      <div className="font-semibold">{planName(p.name, p.plan_code)}</div>
                      <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>
                        {p.plan_code} · v{p.version}
                      </div>
                    </td>
                    <td>
                      <input
                        value={d.amount}
                        onChange={(e) => onDraftChange(p.plan_code, { ...d, amount: e.target.value })}
                        className="ops-input w-24 tabular-nums"
                      />
                    </td>
                    <td>
                      <input
                        value={d.displayAmount}
                        onChange={(e) => onDraftChange(p.plan_code, { ...d, displayAmount: e.target.value })}
                        className="ops-input w-24 tabular-nums"
                      />
                    </td>
                    <td>
                      <input
                        value={d.credits}
                        onChange={(e) => onDraftChange(p.plan_code, { ...d, credits: e.target.value })}
                        className="ops-input w-24 tabular-nums"
                      />
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        disabled={workingId === -1}
                        onClick={() => onSavePlan(p)}
                        className="ops-btn ops-btn-sm"
                      >
                        <Save className="h-3 w-3" />保存
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </AdminSectionCard>
      ) : null}

      <AdminSectionCard
        noPadding
        title={`支付订单流水（${orders.length}）`}
        actions={
          <AdminSegmentedTabs
            items={[
              { id: 'all', label: '全部' },
              { id: 'paid', label: '已支付' },
              { id: 'pending', label: '待支付' },
              { id: 'cancelled', label: '已取消' },
            ]}
            value={orderStatus}
            onChange={onOrderStatusChange}
          />
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={6} cols={6} />
        ) : orders.length === 0 ? (
          <AdminEmptyState icon={<CreditCard className="h-5 w-5" />} title="暂无匹配的支付订单" />
        ) : (
          <table className="ops-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>套餐 / 渠道</th>
                <th>状态</th>
                <th className="text-right">金额</th>
                <th className="text-right">积分</th>
                <th className="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => {
                const st = ORDER_STATUS[o.status] || { label: o.status, tone: 'slate' as StatusTone };
                return (
                  <tr key={o.id}>
                    <td className="font-mono text-xs">{o.order_no}</td>
                    <td className="text-xs">{o.plan_code} · {o.provider}</td>
                    <td><AdminStatusPill label={st.label} tone={st.tone} /></td>
                    <td className="text-right font-semibold">{money(o.amount_minor)}</td>
                    <td className="text-right">{o.credits_granted}</td>
                    <td className="text-right">
                      {canWrite ? (
                        <div className="inline-flex gap-1">
                          {o.status === 'pending' ? (
                            <button type="button" disabled={workingId === o.id} onClick={() => onOperateOrder(o.id, 'cancel')} className="ops-btn ops-btn-sm">
                              <Ban className="h-3 w-3" />取消
                            </button>
                          ) : null}
                          {o.status === 'paid' ? (
                            <button type="button" disabled={workingId === o.id} onClick={() => onOperateOrder(o.id, 'refund')} className="ops-btn ops-btn-sm ops-btn-danger">
                              <RotateCcw className="h-3 w-3" />退款
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </AdminSectionCard>
    </>
  );
}
