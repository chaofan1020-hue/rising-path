'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Coins, Loader2, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  AdminBanner,
  AdminEmptyState,
  AdminKpiCard,
  AdminSectionCard,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import {
  CreditsDetailDrawer,
  CreditsPriceTable,
  type CreditAccountDetail,
  type CreditAccountRow,
  type CreditPriceRule,
} from '@/components/admin/credits-subpanels';
import { useAdminPermissions } from '@/components/admin-shell';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { studentPublicCode } from '@/lib/admin-student-identity';

type Alert = { userId: string; type: string; severity: 'warning' | 'critical'; value: number; message: string };
type Summary = { accountCount: number; totalBalance: number; totalGranted: number; totalSpent: number; spent24h: number; alerts: Alert[] };
type TrendPoint = { date: string; credits: number };
type StudentPick = { user_id: string; display_name: string };

const fmt = (v: number | string | null | undefined) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(v || 0));

export function CreditsLedgerTab() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.configWrite);

  const [accounts, setAccounts] = useState<CreditAccountRow[]>([]);
  const [prices, setPrices] = useState<CreditPriceRule[]>([]);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [enforced, setEnforced] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [studentQuery, setStudentQuery] = useState('');
  const [studentHits, setStudentHits] = useState<StudentPick[]>([]);
  const [pickedStudent, setPickedStudent] = useState<StudentPick | null>(null);
  const [grantAmount, setGrantAmount] = useState('100');
  const [grantReason, setGrantReason] = useState('管理员手动发放');

  const [detailUser, setDetailUser] = useState<CreditAccountRow | null>(null);
  const [detail, setDetail] = useState<CreditAccountDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/admin/credits', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '加载积分数据失败');
      setAccounts(json.data?.accounts || []);
      setPrices(json.data?.prices || []);
      setTrend(json.data?.trend || []);
      setSummary(json.data?.summary || null);
      setEnforced(Boolean(json.data?.enforcement?.enabled));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载积分数据失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const q = studentQuery.trim();
    if (!q) {
      setStudentHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/students?page=1&pageSize=8&search=${encodeURIComponent(q)}`, { cache: 'no-store' });
        const json = await res.json();
        if (res.ok && Array.isArray(json.data)) {
          setStudentHits(
            json.data.map((s: { user_id: string; display_name: string }) => ({
              user_id: s.user_id,
              display_name: s.display_name,
            })),
          );
        }
      } catch {}
    }, 260);
    return () => window.clearTimeout(timer);
  }, [studentQuery]);

  const openDetail = async (account: CreditAccountRow) => {
    setDetailUser(account);
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await fetch(`/api/admin/credits?userId=${encodeURIComponent(account.user_id)}`, { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) setDetail(json.data || null);
    } finally {
      setDetailLoading(false);
    }
  };

  const grantCredits = async () => {
    if (!pickedStudent) return;
    const amount = Number(grantAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('请输入大于 0 的积分数量');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: pickedStudent.user_id, amount, reason: grantReason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '发放失败');
      setNotice(`已向 ${pickedStudent.display_name || studentPublicCode(pickedStudent.user_id)} 发放 ${amount} 积分`);
      setPickedStudent(null);
      setStudentQuery('');
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '发放失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleEnforcement = async (next: boolean) => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/credits', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set_enforcement', enabled: next }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '更新扣费开关失败');
      setEnforced(Boolean(json.data?.enabled ?? next));
      setNotice(next ? '已开启全局积分扣费拦截' : '已关闭全局积分扣费拦截');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '更新扣费开关失败');
    } finally {
      setSaving(false);
    }
  };

  const savePrice = async (rule: CreditPriceRule) => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/credits', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          metric: rule.metric,
          creditCost: Number(rule.credit_cost),
          enabled: rule.enabled,
          maxUnitsPerRequest: rule.max_units_per_request === null ? null : Number(rule.max_units_per_request),
          notes: rule.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '保存价格失败');
      setNotice(`已保存「${rule.display_name}」单价规则`);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存价格失败');
    } finally {
      setSaving(false);
    }
  };

  const releaseReservation = async (reservationId: number) => {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'release_reservation', reservationId }),
      });
      if (!res.ok) throw new Error('释放预留失败');
      setNotice(`已释放预留 #${reservationId}`);
      if (detailUser) void openDetail(detailUser);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '释放预留失败');
    } finally {
      setSaving(false);
    }
  };

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) =>
        a.user_id.toLowerCase().includes(q)
        || (a.display_name || '').toLowerCase().includes(q)
        || studentPublicCode(a.user_id).toLowerCase().includes(q),
    );
  }, [accounts, search]);

  const trendMax = Math.max(...trend.map((t) => t.credits), 1);

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <AdminKpiCard label="积分账户数" value={fmt(summary?.accountCount)} sub={`剩余总池 ${fmt(summary?.totalBalance)} 分`} icon={<Coins className="h-3.5 w-3.5" />} tone="lime" />
        <AdminKpiCard label="24h 积分消耗" value={fmt(summary?.spent24h)} sub={`累计消耗 ${fmt(summary?.totalSpent)} 分`} tone="default" />
        <AdminKpiCard label="异常告警" value={fmt(summary?.alerts.length)} sub="高消耗或过期未结预留" icon={<AlertTriangle className="h-3.5 w-3.5" />} tone={summary?.alerts.length ? 'amber' : 'emerald'} />
        <div className="admin-surface flex flex-col justify-between p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs font-medium" style={{ color: 'var(--admin-muted)' }}>
            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5" />强制扣费开关</span>
            <Switch checked={enforced} disabled={!canWrite || saving} onCheckedChange={(v) => void toggleEnforcement(v)} />
          </div>
          <p className="mt-3 text-sm font-semibold">{enforced ? '已开启余额校验' : '试运行（不拦截）'}</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--admin-muted-2)' }}>仅影响 ATS 与面试计费</p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        {canWrite && (
          <AdminSectionCard className="lg:col-span-3" title="快捷发放积分" description="按需搜索学员（不再全量加载目录），即时到账并记录审计日志">
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
                <Input
                  value={studentQuery}
                  onChange={(e) => { setStudentQuery(e.target.value); setPickedStudent(null); }}
                  placeholder="输入学员姓名、邮箱或短码搜索…"
                  className="h-9 pl-8 text-xs"
                />
                {studentHits.length > 0 && !pickedStudent && (
                  <div className="admin-surface absolute inset-x-0 top-10 z-20 max-h-44 overflow-y-auto p-1">
                    {studentHits.map((s) => (
                      <button
                        key={s.user_id}
                        type="button"
                        onClick={() => { setPickedStudent(s); setStudentQuery(`${s.display_name} (${studentPublicCode(s.user_id)})`); setStudentHits([]); }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--admin-sur-2)]"
                      >
                        <span className="font-medium">{s.display_name}</span>
                        <span className="font-mono text-[11px] opacity-60">{studentPublicCode(s.user_id)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-[120px_1fr_auto]">
                <Input type="number" min="1" value={grantAmount} onChange={(e) => setGrantAmount(e.target.value)} className="h-9 text-xs" placeholder="积分数量" />
                <Input value={grantReason} onChange={(e) => setGrantReason(e.target.value)} className="h-9 text-xs" placeholder="发放备注" />
                <Button className="admin-lime-btn h-9 text-xs" disabled={saving || !pickedStudent} onClick={() => void grantCredits()}>
                  {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1 h-3.5 w-3.5" />}
                  发放
                </Button>
              </div>
            </div>
          </AdminSectionCard>
        )}

        <AdminSectionCard className={canWrite ? 'lg:col-span-2' : 'lg:col-span-5'} title="近 14 日积分消耗" description="零外部图表库轻量渲染">
          {trend.length === 0 ? (
            <p className="py-6 text-center text-xs" style={{ color: 'var(--admin-muted)' }}>近 14 日暂无消耗</p>
          ) : (
            <div className="flex h-28 items-end gap-1.5">
              {trend.map((p) => (
                <div key={p.date} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                  <div
                    className="w-full max-w-4 rounded-t"
                    style={{ height: `${Math.max(8, Math.round((p.credits / trendMax) * 100))}%`, backgroundColor: 'var(--admin-ink)', opacity: 0.8 }}
                    title={`${p.date}: ${fmt(p.credits)} 分`}
                  />
                  <span className="text-[10px] tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                    {p.date.slice(8)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </AdminSectionCard>
      </div>

      <AdminSectionCard
        noPadding
        title={`账户余额（${filteredAccounts.length}）`}
        description="点击任意行打开右侧流水与预留抽屉"
        actions={
          <div className="flex items-center gap-2">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="筛选姓名或短码…" className="h-8 w-48 text-xs" />
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={6} cols={5} />
        ) : filteredAccounts.length === 0 ? (
          <AdminEmptyState icon={<Coins className="h-5 w-5" />} title="暂无积分账户" />
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">学员</th>
                  <th className="px-4 py-2.5 text-right">当前余额</th>
                  <th className="px-4 py-2.5 text-right">累计发放</th>
                  <th className="px-4 py-2.5 text-right">累计消耗</th>
                  <th className="px-5 py-2.5 text-right">最近变动</th>
                </tr>
              </thead>
              <tbody>
                {filteredAccounts.slice(0, 80).map((acc) => (
                  <tr key={acc.user_id} className="cursor-pointer" onClick={() => void openDetail(acc)}>
                    <td className="px-5 py-2.5">
                      <div className="font-medium">{acc.display_name || '未命名学员'}</div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--admin-muted-2)' }}>
                        {studentPublicCode(acc.user_id)}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{fmt(acc.balance)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>{fmt(acc.lifetime_granted)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>{fmt(acc.lifetime_spent)}</td>
                    <td className="px-5 py-2.5 text-right text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                      {new Date(acc.updated_at).toLocaleDateString('zh-CN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      <CreditsPriceTable
        prices={prices}
        canWrite={canWrite}
        saving={saving}
        onChangeRule={(metric, patch) => setPrices((prev) => prev.map((p) => (p.metric === metric ? { ...p, ...patch } : p)))}
        onSaveRule={(rule) => void savePrice(rule)}
      />

      <CreditsDetailDrawer
        user={detailUser}
        detail={detail}
        loading={detailLoading}
        canWrite={canWrite}
        onClose={() => setDetailUser(null)}
        onReleaseReservation={(id) => void releaseReservation(id)}
      />
    </div>
  );
}
