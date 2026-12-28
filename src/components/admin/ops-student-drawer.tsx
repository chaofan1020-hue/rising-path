'use client';

import { useEffect, useState } from 'react';
import { Check, Coins, Copy, Loader2, Plus, Trash2 } from 'lucide-react';
import {
  AdminBanner,
  AdminEmptyState,
  AdminSegmentedTabs,
  OpsDrawer,
} from '@/components/admin/ui-primitives';
import {
  StudentApplicationsTable,
  StudentInterviewsTable,
  StudentResumesTable,
  type StudentApplicationRow,
  type StudentInterviewRow,
  type StudentResumeRow,
} from '@/components/admin/ops-student-subtables';
import { StudentTelemetryPanel } from '@/components/admin/ops-student-telemetry-card';
import { formatAiFeature } from '@/components/admin/format';
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { studentPublicCode } from '@/lib/admin-student-identity';
import { ADMIN_GRANT_SCENARIOS, resolveAdminGrantScenario } from '@/lib/credit-labels';
import type { StudentTelemetry } from '@/lib/admin-student-telemetry';

type DrawerTab = 'overview' | 'credits' | 'resumes' | 'interviews' | 'applications';

const TABS: Array<{ id: DrawerTab; label: string }> = [
  { id: 'overview', label: '概览与用量' },
  { id: 'credits', label: '积分与发分' },
  { id: 'resumes', label: '简历' },
  { id: 'interviews', label: '模拟面试' },
  { id: 'applications', label: '投递' },
];

interface StudentDetailPayload {
  data: {
    student: {
      id: string;
      publicCode?: string;
      displayName: string;
      schoolName?: string | null;
      preferredRegion?: string | null;
      lastSignInAt?: string | null;
      lastActivityAt?: string | null;
    };
    business: { resumes: number; applications: number; interviews: number; aiMatches: number };
    telemetry?: StudentTelemetry | null;
    usage: { call_count: number; total_tokens: number } | null;
    features: Array<{ feature: string; call_count: number; total_tokens: number }>;
  };
}

interface CreditDetailPayload {
  data: {
    account: { balance: number | string } | null;
    ledger: Array<{
      id: number;
      entry_type?: string;
      category_label?: string;
      delta: number | string;
      balance_after: number | string;
      reason: string | null;
      metric: string | null;
      created_at: string;
    }>;
  };
}

const fmt = (v: number | string | null | undefined) =>
  new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(Number(v || 0));
const shortTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

export function OpsStudentDrawer({
  userId,
  initialTab = 'overview',
  onClose,
  onDeleted,
}: {
  userId: string | null;
  initialTab?: string;
  onClose: () => void;
  onDeleted?: (userId: string) => void;
}) {
  const { hasPermission } = useAdminPermissions();
  const { openInterview } = useOpsRouter();
  const canGrant = hasPermission(ADMIN_PERMISSIONS.configWrite);
  const canDelete = hasPermission(ADMIN_PERMISSIONS.usersWrite);

  const [tab, setTab] = useState<DrawerTab>('overview');
  const [grantAmount, setGrantAmount] = useState('100');
  const [grantScenario, setGrantScenario] = useState<string>('campaign');
  const [grantReason, setGrantReason] = useState('运营活动赠送积分');
  const [granting, setGranting] = useState(false);
  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [showDeleteBox, setShowDeleteBox] = useState(false);
  const [confirmCode, setConfirmCode] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const valid = TABS.some((t) => t.id === initialTab) ? (initialTab as DrawerTab) : 'overview';
    setTab(valid);
    setNotice('');
    setErr('');
    setShowDeleteBox(false);
    setConfirmCode('');
  }, [initialTab, userId]);

  const encoded = userId ? encodeURIComponent(userId) : '';
  const detailQ = useAdminQuery<StudentDetailPayload>(userId ? `/api/admin/students/${encoded}` : null);
  const creditsQ = useAdminQuery<CreditDetailPayload>(
    userId && (tab === 'credits' || tab === 'overview') ? `/api/admin/credits?userId=${encoded}` : null,
  );
  const resumesQ = useAdminQuery<{ data: StudentResumeRow[] }>(
    userId && tab === 'resumes' ? `/api/admin/resumes?userId=${encoded}&page=1&pageSize=30` : null,
  );
  const interviewsQ = useAdminQuery<{ data: StudentInterviewRow[] }>(
    userId && tab === 'interviews' ? `/api/admin/students/${encoded}/interviews?page=1&pageSize=30` : null,
  );
  const appsQ = useAdminQuery<{ data: StudentApplicationRow[] }>(
    userId && tab === 'applications' ? `/api/admin/applications?userId=${encoded}&page=1&pageSize=30` : null,
  );

  const student = detailQ.data?.data?.student;
  const pubCode = student?.publicCode || (userId ? studentPublicCode(userId) : '');

  const handleGrant = async (amountOverride?: number) => {
    if (!userId) return;
    const sc = resolveAdminGrantScenario(grantScenario);
    const amt = amountOverride ?? Number(grantAmount);
    if (!Number.isInteger(amt) || amt === 0) { setErr('请输入非零整数积分'); return; }
    if (amt < 0 && sc.entryType !== 'admin_adjust') { setErr('扣减积分请选择「人工调账」'); return; }
    setGranting(true);
    setErr('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/credits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          amount: amt,
          entryType: sc.entryType,
          grantCategory: sc.id,
          reason: grantReason.trim() || sc.defaultReason,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '发放失败');
      invalidateAdminCache('/api/admin/credits');
      await creditsQ.reload(true);
      setNotice(`已成功${amt > 0 ? `发放 +${amt}` : `调整 ${amt}`} 积分（${sc.label}）`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '发放失败');
    } finally {
      setGranting(false);
    }
  };

  const handleDelete = async () => {
    if (!userId) return;
    setDeleting(true);
    setErr('');
    try {
      const res = await fetch(`/api/admin/students/${encoded}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmCode: confirmCode.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '删除账号失败');
      invalidateAdminCache('/api/admin/students');
      onDeleted?.(userId);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '删除账号失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <OpsDrawer
      open={Boolean(userId)}
      onClose={onClose}
      widthClass="max-w-2xl"
      title={student?.displayName || pubCode || '学员档案'}
      subtitle={student ? `${pubCode}${student.schoolName ? ` · ${student.schoolName}` : ''}${student.preferredRegion ? ` · ${student.preferredRegion}` : ''}` : pubCode}
      actions={
        userId ? (
          <button
            type="button"
            className="ops-btn ops-btn-sm"
            onClick={() => {
              void navigator.clipboard.writeText(pubCode);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}复制编号
          </button>
        ) : null
      }
    >
      <div className="space-y-3.5">
        <AdminSegmentedTabs items={TABS} value={tab} onChange={setTab} />
        {err ? <AdminBanner tone="error" message={err} onDismiss={() => setErr('')} /> : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        {detailQ.initialLoading ? (
          <div className="flex justify-center py-14"><Loader2 className="h-5 w-5 animate-spin" style={{ color: 'var(--ops-muted)' }} /></div>
        ) : tab === 'overview' && detailQ.data?.data ? (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="ops-inset p-3.5"><div className="text-xs" style={{ color: 'var(--ops-muted)' }}>当前积分</div><div className="font-display mt-1.5 text-xl font-bold">{fmt(creditsQ.data?.data?.account?.balance)}</div></div>
              <div className="ops-inset p-3.5"><div className="text-xs" style={{ color: 'var(--ops-muted)' }}>简历数</div><div className="font-display mt-1.5 text-xl font-bold">{fmt(detailQ.data.data.business.resumes)}</div></div>
              <div className="ops-inset p-3.5"><div className="text-xs" style={{ color: 'var(--ops-muted)' }}>模拟面试</div><div className="font-display mt-1.5 text-xl font-bold">{fmt(detailQ.data.data.business.interviews)}</div></div>
              <div className="ops-inset p-3.5"><div className="text-xs" style={{ color: 'var(--ops-muted)' }}>AI 总调用</div><div className="font-display mt-1.5 text-xl font-bold">{fmt(detailQ.data.data.usage?.call_count)}</div></div>
            </div>

            <StudentTelemetryPanel
              telemetry={detailQ.data.data.telemetry}
              lastSignInAt={detailQ.data.data.student.lastSignInAt}
              lastActivityAt={detailQ.data.data.student.lastActivityAt}
            />

            {canGrant ? (
              <div className="ops-inset space-y-2.5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13.5px] font-semibold"><Coins className="h-4 w-4" style={{ color: 'var(--ops-ink)' }} />快捷赠送积分：</div>
                  <select
                    value={grantScenario}
                    onChange={(e) => {
                      const next = resolveAdminGrantScenario(e.target.value);
                      setGrantScenario(next.id);
                      setGrantReason(next.defaultReason);
                    }}
                    className="ops-input h-8 w-28 text-xs"
                    aria-label="赠送场景"
                  >
                    {ADMIN_GRANT_SCENARIOS.filter((s) => s.entryType !== 'admin_adjust').map((item) => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {[50, 100, 300, 500].map((preset) => (
                    <button key={preset} type="button" disabled={granting} onClick={() => void handleGrant(preset)} className="ops-btn ops-btn-sm">+{preset}</button>
                  ))}
                  <button type="button" onClick={() => setTab('credits')} className="ops-btn ops-btn-sm ops-btn-lime">自定义发放</button>
                </div>
              </div>
            ) : null}

            <div className="ops-panel overflow-hidden">
              <div className="border-b px-3 py-2 text-xs font-semibold" style={{ borderColor: 'var(--ops-border)' }}>AI 功能调用分布</div>
              {detailQ.data.data.features.length === 0 ? (
                <AdminEmptyState title="暂无 AI 调用记录" />
              ) : (
                <table className="ops-table">
                  <thead><tr><th>功能项</th><th className="text-right">调用次数</th><th className="text-right">消耗 Tokens</th></tr></thead>
                  <tbody>
                    {detailQ.data.data.features.map((f) => (
                      <tr key={f.feature}>
                        <td>
                          <div className="font-medium">{formatAiFeature(f.feature)}</div>
                          <div className="font-mono text-[10.5px]" style={{ color: 'var(--ops-muted)' }}>{f.feature}</div>
                        </td>
                        <td className="text-right">{fmt(f.call_count)}</td>
                        <td className="text-right">{fmt(f.total_tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {canDelete ? (
              <div className="border-t pt-3" style={{ borderColor: 'var(--ops-border)' }}>
                {!showDeleteBox ? (
                  <button type="button" onClick={() => setShowDeleteBox(true)} className="ops-btn ops-btn-danger ops-btn-sm"><Trash2 className="h-3 w-3" />注销并删除该学员账号…</button>
                ) : (
                  <div className="ops-inset space-y-2 p-3">
                    <p className="text-xs font-medium text-rose-600">高危操作：输入该学员编号 <code className="font-mono font-bold">{pubCode}</code> 确认彻底删除</p>
                    <div className="flex gap-2">
                      <input value={confirmCode} onChange={(e) => setConfirmCode(e.target.value)} placeholder={pubCode} className="ops-input flex-1 font-mono" />
                      <button type="button" onClick={() => setShowDeleteBox(false)} className="ops-btn">取消</button>
                      <button type="button" disabled={deleting || confirmCode.trim().toUpperCase() !== pubCode.toUpperCase()} onClick={() => void handleDelete()} className="ops-btn ops-btn-danger">{deleting ? '删除中…' : '确认删除'}</button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : tab === 'credits' ? (
          <div className="space-y-3">
            {canGrant ? (
              <div className="ops-inset space-y-2.5 p-3">
                <div className="text-xs font-semibold">手动发放 / 调整积分</div>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={grantScenario}
                    onChange={(e) => {
                      const next = resolveAdminGrantScenario(e.target.value);
                      setGrantScenario(next.id);
                      setGrantReason(next.defaultReason);
                    }}
                    className="ops-input w-28"
                    aria-label="发放场景"
                  >
                    {ADMIN_GRANT_SCENARIOS.map((item) => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </select>
                  <input type="number" step="1" value={grantAmount} onChange={(e) => setGrantAmount(e.target.value)} placeholder="整数" className="ops-input w-24 tabular-nums" />
                  <input type="text" value={grantReason} onChange={(e) => setGrantReason(e.target.value)} placeholder="发放原因备注（用户可见）" className="ops-input flex-1" />
                  <button type="button" disabled={granting} onClick={() => void handleGrant()} className="ops-btn ops-btn-primary"><Plus className="h-3.5 w-3.5" />{granting ? '处理中…' : '立即执行'}</button>
                </div>
              </div>
            ) : null}
            <div className="ops-panel overflow-hidden">
              <div className="border-b px-3 py-2 text-xs font-semibold" style={{ borderColor: 'var(--ops-border)' }}>最近积分流水（余额 {fmt(creditsQ.data?.data?.account?.balance)}）</div>
              {!creditsQ.data?.data?.ledger?.length ? (
                <AdminEmptyState title="暂无积分流水" />
              ) : (
                <table className="ops-table">
                  <thead><tr><th>时间</th><th>类型</th><th>变动</th><th>余额</th><th>事由</th></tr></thead>
                  <tbody>
                    {creditsQ.data.data.ledger.slice(0, 25).map((item) => (
                      <tr key={item.id}>
                        <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(item.created_at)}</td>
                        <td className="whitespace-nowrap text-xs">{item.category_label || item.entry_type || '—'}</td>
                        <td className={Number(item.delta) >= 0 ? 'font-semibold text-emerald-600' : 'text-rose-600'}>{Number(item.delta) >= 0 ? `+${fmt(item.delta)}` : fmt(item.delta)}</td>
                        <td>{fmt(item.balance_after)}</td>
                        <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{item.reason || item.metric || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : tab === 'resumes' ? (
          <StudentResumesTable rows={resumesQ.data?.data} loading={resumesQ.initialLoading} />
        ) : tab === 'interviews' ? (
          <StudentInterviewsTable
            rows={interviewsQ.data?.data}
            loading={interviewsQ.initialLoading}
            onSelectInterview={openInterview}
          />
        ) : (
          <StudentApplicationsTable rows={appsQ.data?.data} loading={appsQ.initialLoading} />
        )}
      </div>
    </OpsDrawer>
  );
}
