'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Coins, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminTableSkeleton,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import {
  OpsCreditAccountDrawer,
  OpsCreditsPriceSection,
  type CreditAccountDetail,
  type CreditAccountRow,
  type CreditPriceRule,
} from '@/components/admin/ops-credits-panels';
import { useAdminPermissions } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { studentPublicCode } from '@/lib/admin-student-identity';

type CreditsSummary = {
  accountCount: number;
  totalBalance: number;
  totalGranted: number;
  totalSpent: number;
  spent24h: number;
  alerts: Array<{ userId: string; type: string; severity: 'warning' | 'critical'; value: number; message: string }>;
};

type StudentPick = { user_id: string; display_name: string };

const fmt = (v: number | string | null | undefined) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(v || 0));

export function OpsCreditsView() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.configWrite);

  const query = useAdminQuery<{
    data?: {
      accounts?: CreditAccountRow[];
      prices?: CreditPriceRule[];
      summary?: CreditsSummary;
      enforcement?: { enabled?: boolean };
    };
  }>('/api/admin/credits');

  const [priceDrafts, setPriceDrafts] = useState<Record<string, { cost: string; enabled: boolean }>>({});
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const [studentQuery, setStudentQuery] = useState('');
  const [studentHits, setStudentHits] = useState<StudentPick[]>([]);
  const [pickedStudent, setPickedStudent] = useState<StudentPick | null>(null);
  const [grantAmount, setGrantAmount] = useState('100');
  const [grantReason, setGrantReason] = useState('管理员手动发放');
  const [selectedAcc, setSelectedAcc] = useState<CreditAccountRow | null>(null);

  const prices = useMemo(() => query.data?.data?.prices ?? [], [query.data]);
  useEffect(() => {
    setPriceDrafts(
      Object.fromEntries(prices.map((r) => [r.metric, { cost: String(r.credit_cost), enabled: Boolean(r.enabled) }])),
    );
  }, [prices]);

  useEffect(() => {
    const q = studentQuery.trim();
    if (!q || pickedStudent) { setStudentHits([]); return; }
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/students?page=1&pageSize=6&search=${encodeURIComponent(q)}`, { credentials: 'same-origin' });
        const j = await res.json();
        if (res.ok && Array.isArray(j.data)) {
          setStudentHits(j.data.map((s: StudentPick) => ({ user_id: s.user_id, display_name: s.display_name })));
        }
      } catch {}
    }, 200);
    return () => window.clearTimeout(t);
  }, [pickedStudent, studentQuery]);

  const detailQ = useAdminQuery<{ data?: CreditAccountDetail }>(
    selectedAcc ? `/api/admin/credits?userId=${encodeURIComponent(selectedAcc.user_id)}` : null,
  );

  const summary = query.data?.data?.summary ?? null;
  const enforced = Boolean(query.data?.data?.enforcement?.enabled);
  const accounts = useMemo(() => query.data?.data?.accounts ?? [], [query.data]);

  const filteredAccounts = useMemo(() => {
    const q = search.toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.user_id.toLowerCase().includes(q) ||
        (a.display_name || '').toLowerCase().includes(q) ||
        studentPublicCode(a.user_id).toLowerCase().includes(q),
    );
  }, [accounts, search]);

  const runMutation = async (fn: () => Promise<void>) => {
    setSaving(true);
    setErr('');
    try {
      await fn();
      invalidateAdminCache('/api/admin/credits');
      await query.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '操作失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminPageShell
      title="积分与单价管理"
      permission={[ADMIN_PERMISSIONS.usersRead, ADMIN_PERMISSIONS.configWrite]}
      refreshing={query.refreshing}
      actions={
        <div className="flex items-center gap-1.5">
          <OpsSearchInput value={search} onChange={setSearch} placeholder="筛积分账户 / 编号…" className="w-52" />
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {err || query.error ? <AdminBanner tone="error" message={err || query.error} onDismiss={() => setErr('')} /> : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <AdminKpiCard label="积分账户总数" value={fmt(summary?.accountCount)} sub={`总余额池 ${fmt(summary?.totalBalance)} 分`} icon={<Coins className="h-4 w-4" />} tone="lime" />
          <AdminKpiCard label="近 24h 消耗" value={fmt(summary?.spent24h)} sub={`历史总消耗 ${fmt(summary?.totalSpent)} 分`} />
          <AdminKpiCard label="风控异常告警" value={fmt(summary?.alerts?.length)} sub="过期未结预留或突增消耗" icon={<AlertTriangle className="h-4 w-4" />} tone={summary?.alerts?.length ? 'amber' : 'emerald'} />
          <div className="ops-panel flex flex-col justify-between p-5 sm:p-6">
            <div className="flex items-center justify-between text-[13px]" style={{ color: 'var(--ops-muted)' }}>
              <span className="inline-flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4" />强制余额拦截</span>
              <button
                type="button"
                disabled={!canWrite || saving}
                onClick={() =>
                  void runMutation(async () => {
                    const next = !enforced;
                    const res = await fetch('/api/admin/credits', {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ action: 'set_enforcement', enabled: next }),
                    });
                    const j = await res.json();
                    if (!res.ok) throw new Error(j.error?.message || '更新失败');
                    setNotice(next ? '已开启全局积分扣费拦截' : '已切换为试运行模式（不拦截）');
                  })
                }
                className={`ops-btn ops-btn-sm ${enforced ? 'ops-btn-lime' : ''}`}
              >
                {enforced ? '已开启' : '试运行'}
              </button>
            </div>
            <div className="mt-3 text-base font-semibold">{enforced ? '余额不足时阻断调用' : '仅记账不拦截用户'}</div>
          </div>
        </div>

        {canWrite ? (
          <div className="ops-panel relative flex flex-wrap items-center gap-3 p-5 text-[13.5px]">
            <span className="font-semibold">极速发积分：</span>
            <div className="relative w-64">
              <input
                value={
                  pickedStudent
                    ? `${pickedStudent.display_name || studentPublicCode(pickedStudent.user_id)} (${studentPublicCode(pickedStudent.user_id)})`
                    : studentQuery
                }
                onChange={(e) => { setPickedStudent(null); setStudentQuery(e.target.value); }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setStudentHits([]);
                }}
                onBlur={() => window.setTimeout(() => setStudentHits([]), 150)}
                placeholder="输入学员姓名或邮箱搜索…"
                className="ops-input w-full"
              />
              {studentHits.length > 0 && !pickedStudent ? (
                <div className="ops-panel absolute top-11 left-0 z-40 w-full overflow-hidden shadow-lg">
                  {studentHits.map((hit) => (
                    <button
                      key={hit.user_id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setPickedStudent(hit); setStudentHits([]); }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-[var(--ops-hover)]"
                    >
                      <span className="truncate font-medium">{hit.display_name || studentPublicCode(hit.user_id)}</span>
                      <span className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{studentPublicCode(hit.user_id)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {[50, 100, 300, 500].map((p) => (
              <button
                key={p}
                type="button"
                disabled={saving || !pickedStudent}
                onClick={() =>
                  void runMutation(async () => {
                    if (!pickedStudent) return;
                    const res = await fetch('/api/admin/credits', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ userId: pickedStudent.user_id, amount: p, reason: grantReason }),
                    });
                    const j = await res.json();
                    if (!res.ok) throw new Error(j.error?.message || '发放失败');
                    setNotice(`已向 ${pickedStudent.display_name || studentPublicCode(pickedStudent.user_id)} 发放 +${p} 积分`);
                    setPickedStudent(null);
                    setStudentQuery('');
                  })
                }
                className="ops-btn"
              >
                +{p}
              </button>
            ))}
            <input type="number" value={grantAmount} onChange={(e) => setGrantAmount(e.target.value)} className="ops-input w-24 tabular-nums" placeholder="自定义" />
            <input value={grantReason} onChange={(e) => setGrantReason(e.target.value)} className="ops-input min-w-[160px] flex-1" placeholder="发放备注" />
            <button
              type="button"
              disabled={saving || !pickedStudent}
              onClick={() =>
                void runMutation(async () => {
                  if (!pickedStudent) return;
                  const amt = Number(grantAmount);
                  if (!Number.isFinite(amt) || amt <= 0) throw new Error('积分需大于 0');
                  const res = await fetch('/api/admin/credits', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ userId: pickedStudent.user_id, amount: amt, reason: grantReason }),
                  });
                  const j = await res.json();
                  if (!res.ok) throw new Error(j.error?.message || '发放失败');
                  setNotice(`已向 ${pickedStudent.display_name || studentPublicCode(pickedStudent.user_id)} 发放 +${amt} 积分`);
                  setPickedStudent(null);
                  setStudentQuery('');
                })
              }
              className="ops-btn ops-btn-primary"
            >
              <Plus className="h-3.5 w-3.5" />立即到账
            </button>
          </div>
        ) : null}

        <div className="grid gap-5 lg:grid-cols-12">
          <AdminSectionCard noPadding title={`积分账户（${filteredAccounts.length}）`} className="lg:col-span-7">
            {query.initialLoading ? (
              <AdminTableSkeleton rows={8} cols={4} />
            ) : filteredAccounts.length === 0 ? (
              <AdminEmptyState title="暂无积分账户数据" />
            ) : (
              <div className="max-h-[62vh] overflow-y-auto">
                <table className="ops-table">
                  <thead>
                    <tr>
                      <th>学员</th>
                      <th className="text-right">当前余额</th>
                      <th className="text-right">累计发放</th>
                      <th className="text-right">累计消耗</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAccounts.map((acc) => (
                      <tr key={acc.user_id} onClick={() => setSelectedAcc(acc)} className="cursor-pointer">
                        <td>
                          <div className="font-semibold">{acc.display_name || studentPublicCode(acc.user_id)}</div>
                          <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{studentPublicCode(acc.user_id)}</div>
                        </td>
                        <td className="text-right font-semibold">{fmt(acc.balance)}</td>
                        <td className="text-right" style={{ color: 'var(--ops-muted)' }}>{fmt(acc.lifetime_granted)}</td>
                        <td className="text-right" style={{ color: 'var(--ops-muted)' }}>{fmt(acc.lifetime_spent)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AdminSectionCard>

          <OpsCreditsPriceSection
            prices={prices}
            drafts={priceDrafts}
            canWrite={canWrite}
            saving={saving}
            onChangeDraft={(m, next) => setPriceDrafts((p) => ({ ...p, [m]: next }))}
            onSave={(rule) =>
              void runMutation(async () => {
                const draft = priceDrafts[rule.metric];
                if (!draft) return;
                const res = await fetch('/api/admin/credits', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    metric: rule.metric,
                    creditCost: Number(draft.cost),
                    enabled: draft.enabled,
                    maxUnitsPerRequest: rule.max_units_per_request === null ? null : Number(rule.max_units_per_request),
                    notes: rule.notes,
                  }),
                });
                const j = await res.json();
                if (!res.ok) throw new Error(j.error?.message || '保存单价失败');
                setNotice(`已保存「${rule.display_name}」计费单价`);
              })
            }
          />
        </div>
      </div>

      <OpsCreditAccountDrawer
        account={selectedAcc}
        detail={detailQ.data?.data}
        canWrite={canWrite}
        onClose={() => setSelectedAcc(null)}
        onRelease={(id) =>
          void runMutation(async () => {
            const res = await fetch('/api/admin/credits', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'release_reservation', reservationId: id }),
            });
            if (!res.ok) throw new Error('释放预留失败');
            setNotice(`已释放预留 #${id}`);
            await detailQ.reload(true);
          })
        }
      />
    </AdminPageShell>
  );
}
