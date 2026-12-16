'use client';

import { Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { AdminSectionCard, AdminStatusPill } from '@/components/admin/ui-primitives';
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

export function CreditsPriceTable({
  prices,
  canWrite,
  saving,
  onChangeRule,
  onSaveRule,
}: {
  prices: CreditPriceRule[];
  canWrite: boolean;
  saving: boolean;
  onChangeRule: (metric: string, patch: Partial<CreditPriceRule>) => void;
  onSaveRule: (rule: CreditPriceRule) => void;
}) {
  if (prices.length === 0) return null;
  return (
    <AdminSectionCard noPadding title="功能积分单价" description="已自动隐藏退役的 AI 选岗计费项，仅保留在用服务单价">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-sm">
          <thead>
            <tr className="text-left">
              <th className="px-5 py-2.5">计费项</th>
              <th className="px-4 py-2.5">单价（积分 / 单位）</th>
              <th className="px-4 py-2.5">启用</th>
              <th className="px-5 py-2.5 text-right">保存</th>
            </tr>
          </thead>
          <tbody>
            {prices.map((rule) => (
              <tr key={rule.metric}>
                <td className="px-5 py-2.5">
                  <div className="font-medium">{rule.display_name}</div>
                  <div className="font-mono text-[11px]" style={{ color: 'var(--admin-muted-2)' }}>
                    {rule.metric} · {rule.unit_name}
                  </div>
                </td>
                <td className="px-4 py-2.5">
                  <Input
                    type="number"
                    step="0.1"
                    disabled={!canWrite}
                    value={String(rule.credit_cost)}
                    onChange={(e) => onChangeRule(rule.metric, { credit_cost: e.target.value })}
                    className="h-8 w-28 text-xs tabular-nums"
                  />
                </td>
                <td className="px-4 py-2.5">
                  <Switch
                    checked={rule.enabled}
                    disabled={!canWrite}
                    onCheckedChange={(v) => onChangeRule(rule.metric, { enabled: v })}
                  />
                </td>
                <td className="px-5 py-2.5 text-right">
                  {canWrite && (
                    <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" disabled={saving} onClick={() => onSaveRule(rule)}>
                      <Save className="mr-1 h-3 w-3" />保存
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminSectionCard>
  );
}

export function CreditsDetailDrawer({
  user,
  detail,
  loading,
  canWrite,
  onClose,
  onReleaseReservation,
}: {
  user: CreditAccountRow | null;
  detail: CreditAccountDetail | null;
  loading: boolean;
  canWrite: boolean;
  onClose: () => void;
  onReleaseReservation: (id: number) => void;
}) {
  return (
    <Sheet open={Boolean(user)} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        {user && (
          <>
            <SheetHeader>
              <SheetTitle>{user.display_name || studentPublicCode(user.user_id)}</SheetTitle>
              <SheetDescription className="font-mono text-xs">
                {studentPublicCode(user.user_id)} · 余额 {fmt(user.balance)} 分
              </SheetDescription>
            </SheetHeader>
            {loading ? (
              <div className="flex justify-center py-16">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : (
              <div className="mt-5 space-y-5 text-xs">
                {detail?.reservations && detail.reservations.filter((r) => r.status === 'reserved').length > 0 && (
                  <div className="space-y-2">
                    <p className="font-semibold">进行中预留</p>
                    {detail.reservations
                      .filter((r) => r.status === 'reserved')
                      .map((r) => (
                        <div key={r.id} className="admin-inset flex items-center justify-between p-3">
                          <div>
                            <span className="font-medium">{r.metric}</span> · {fmt(r.credits)} 分
                          </div>
                          {canWrite && (
                            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onReleaseReservation(r.id)}>
                              释放
                            </Button>
                          )}
                        </div>
                      ))}
                  </div>
                )}
                <div className="space-y-2">
                  <p className="font-semibold">近期流水（{detail?.ledger.length || 0}）</p>
                  <div className="divide-y rounded-xl border" style={{ borderColor: 'var(--admin-line)' }}>
                    {(detail?.ledger || []).slice(0, 25).map((entry) => (
                      <div key={entry.id} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{entry.reason || entry.metric || entry.entry_type}</p>
                          <p className="text-[11px] tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                            {new Date(entry.created_at).toLocaleString('zh-CN')}
                          </p>
                        </div>
                        <AdminStatusPill
                          label={`${Number(entry.delta) >= 0 ? '+' : ''}${fmt(entry.delta)}`}
                          tone={Number(entry.delta) >= 0 ? 'emerald' : 'slate'}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
