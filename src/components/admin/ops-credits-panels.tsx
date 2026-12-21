'use client';

import { Save } from 'lucide-react';
import {
  AdminEmptyState,
  AdminSectionCard,
  OpsDrawer,
} from '@/components/admin/ui-primitives';
import { studentPublicCode } from '@/lib/admin-student-identity';

export type CreditAccountRow = {
  user_id: string;
  display_name?: string | null;
  balance: number;
  lifetime_granted: number;
  lifetime_spent: number;
  updated_at: string;
};

export type CreditPriceRule = {
  metric: string;
  display_name: string;
  unit_name: string;
  credit_cost: number | string;
  enabled: boolean;
  max_units_per_request: number | string | null;
  notes: string | null;
};

export type CreditAccountDetail = {
  account: CreditAccountRow | null;
  ledger: Array<{
    id: number;
    entry_type: string;
    delta: number | string;
    balance_after: number | string;
    metric: string | null;
    reason: string | null;
    created_at: string;
  }>;
  reservations: Array<{
    id: number;
    metric: string;
    units: number | string;
    credits: number | string;
    status: string;
    created_at: string;
  }>;
};

const fmt = (v: number | string | null | undefined) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(v || 0));

export function OpsCreditsPriceSection({
  prices,
  drafts,
  canWrite,
  saving,
  onChangeDraft,
  onSave,
}: {
  prices: CreditPriceRule[];
  drafts: Record<string, { cost: string; enabled: boolean }>;
  canWrite: boolean;
  saving: boolean;
  onChangeDraft: (metric: string, next: { cost: string; enabled: boolean }) => void;
  onSave: (rule: CreditPriceRule) => void;
}) {
  return (
    <AdminSectionCard noPadding title="功能积分计费单价" className="lg:col-span-5">
      {prices.length === 0 ? (
        <AdminEmptyState title="暂无计费单价配置" />
      ) : (
        <table className="ops-table">
          <thead>
            <tr>
              <th>计费项</th>
              <th>单价</th>
              <th>启用</th>
              <th className="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {prices.map((rule) => {
              const draft = drafts[rule.metric] || {
                cost: String(rule.credit_cost),
                enabled: rule.enabled,
              };
              return (
                <tr key={rule.metric}>
                  <td>
                    <div className="font-medium">{rule.display_name}</div>
                    <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>
                      {rule.unit_name}
                    </div>
                  </td>
                  <td>
                    <input
                      type="number"
                      step="0.1"
                      disabled={!canWrite}
                      value={draft.cost}
                      onChange={(e) => onChangeDraft(rule.metric, { ...draft, cost: e.target.value })}
                      className="ops-input w-20 tabular-nums"
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      disabled={!canWrite}
                      checked={draft.enabled}
                      onChange={(e) => onChangeDraft(rule.metric, { ...draft, enabled: e.target.checked })}
                    />
                  </td>
                  <td className="text-right">
                    {canWrite ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => onSave(rule)}
                        className="ops-btn ops-btn-sm"
                      >
                        <Save className="h-3 w-3" />保存
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </AdminSectionCard>
  );
}

export function OpsCreditAccountDrawer({
  account,
  detail,
  canWrite,
  onClose,
  onRelease,
}: {
  account: CreditAccountRow | null;
  detail: CreditAccountDetail | undefined;
  canWrite: boolean;
  onClose: () => void;
  onRelease: (reservationId: number) => void;
}) {
  return (
    <OpsDrawer
      open={Boolean(account)}
      onClose={onClose}
      title={account?.display_name || (account ? studentPublicCode(account.user_id) : '账户明细')}
      subtitle={account ? `余额 ${fmt(account.balance)} 分` : ''}
    >
      <div className="space-y-3 text-xs">
        {(detail?.reservations || [])
          .filter((r) => r.status === 'reserved')
          .map((r) => (
            <div key={r.id} className="ops-inset flex items-center justify-between p-2.5">
              <span>进行中预留 #{r.id} · {r.metric} ({fmt(r.credits)} 分)</span>
              {canWrite ? (
                <button type="button" onClick={() => onRelease(r.id)} className="ops-btn ops-btn-sm">
                  释放预留
                </button>
              ) : null}
            </div>
          ))}
        <div className="ops-panel overflow-hidden">
          <table className="ops-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>变动</th>
                <th>结余</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              {(detail?.ledger || []).map((l) => (
                <tr key={l.id}>
                  <td style={{ color: 'var(--ops-muted)' }}>
                    {new Date(l.created_at).toLocaleDateString('zh-CN')}
                  </td>
                  <td className={Number(l.delta) >= 0 ? 'font-semibold text-emerald-600' : 'text-rose-600'}>
                    {Number(l.delta) >= 0 ? `+${fmt(l.delta)}` : fmt(l.delta)}
                  </td>
                  <td>{fmt(l.balance_after)}</td>
                  <td style={{ color: 'var(--ops-muted)' }}>{l.reason || l.metric || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </OpsDrawer>
  );
}
