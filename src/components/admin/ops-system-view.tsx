'use client';

import { useState } from 'react';
import { ImageIcon, Pencil, Plus, RefreshCw, Trash2, UserPlus } from 'lucide-react';
import { LogoUploadDialog } from '@/components/logo-upload-dialog';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { OpsAuditLogSection, type AuditLogRow } from '@/components/admin/ops-audit-panel';
import { useAdminPermissions, useOpsRouter } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

type Role = 'super_admin' | 'content_admin' | 'support_admin';

interface AdminAccount {
  id: string;
  email?: string | null;
  role_key: Role;
  status: 'active' | 'suspended';
  last_login_at: string | null;
  created_at: string;
}

interface LogoEntry {
  id: number | null;
  company_name: string;
  logo_url: string | null;
  fallback_logo_url: string | null;
  source: 'uploaded' | 'imported' | 'configured' | 'automatic';
  job_count: number;
}

export function OpsSystemView() {
  const { hasPermission } = useAdminPermissions();
  const { route, navigate } = useOpsRouter();
  const canRoles = hasPermission(ADMIN_PERMISSIONS.rolesWrite);
  const canConfig = hasPermission(ADMIN_PERMISSIONS.configWrite);

  const subView = route.sub === 'logos' ? 'logos' : route.sub === 'audit' ? 'audit' : 'accounts';

  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('super_admin');
  const [savingAcc, setSavingAcc] = useState(false);
  const [confirmDelAcc, setConfirmDelAcc] = useState<string | null>(null);

  const [logoPage, setLogoPage] = useState(1);
  const [logoSource, setLogoSource] = useState('all');
  const [logoSearch, setLogoSearch] = useState('');
  const [logoDialogOpen, setLogoDialogOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState('');
  const [editingPreview, setEditingPreview] = useState<{ url: string | null; fallback: string | null } | undefined>();

  const [auditPage, setAuditPage] = useState(1);
  const [auditResource, setAuditResource] = useState('all');

  const [notice, setNotice] = useState('');
  const [err, setErr] = useState('');

  const accountsQ = useAdminQuery<{ data?: AdminAccount[] }>(
    subView === 'accounts' && canRoles ? '/api/admin/accounts' : null,
  );

  const logoParams = new URLSearchParams({ page: String(logoPage), pageSize: '24' });
  if (logoSearch) logoParams.set('search', logoSearch);
  if (logoSource !== 'all') logoParams.set('source', logoSource);
  const logosQ = useAdminQuery<{ logos?: LogoEntry[]; total?: number; totalAll?: number }>(
    subView === 'logos' && canConfig ? `/api/admin/company-logos?${logoParams.toString()}` : null,
  );

  const auditParams = new URLSearchParams({ page: String(auditPage), pageSize: '25' });
  if (auditResource !== 'all') auditParams.set('resourceType', auditResource);
  const auditQ = useAdminQuery<{ data?: AuditLogRow[]; meta?: { total?: number } }>(
    subView === 'audit' ? `/api/admin/audit-logs?${auditParams.toString()}` : null,
  );

  const bindAccount = async () => {
    if (!email.trim()) return;
    setSavingAcc(true);
    setErr('');
    try {
      const res = await fetch('/api/admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), roleKey: role }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || '绑定失败');
      setEmail('');
      setNotice('已授权该管理员邮箱，对方可通过验证码直接登录');
      invalidateAdminCache('/api/admin/accounts');
      await accountsQ.reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '绑定失败');
    } finally {
      setSavingAcc(false);
    }
  };

  const patchAccount = async (id: string, updates: { roleKey?: Role; status?: 'active' | 'suspended' }) => {
    setErr('');
    const res = await fetch('/api/admin/accounts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
    const j = await res.json();
    if (!res.ok) { setErr(j.error?.message || '更新失败'); return; }
    setNotice('管理员权限已即时更新');
    invalidateAdminCache('/api/admin/accounts');
    await accountsQ.reload(true);
  };

  const removeAccount = async (id: string) => {
    setErr('');
    const res = await fetch('/api/admin/accounts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const j = await res.json();
    if (!res.ok) { setErr(j.error?.message || '移除失败'); return; }
    setConfirmDelAcc(null);
    setNotice('已移除该管理员授权');
    invalidateAdminCache('/api/admin/accounts');
    await accountsQ.reload(true);
  };

  const logos = logosQ.data?.logos || [];
  const logoTotal = Number(logosQ.data?.total || 0);

  return (
    <AdminPageShell
      title="系统与安全"
      permission={[ADMIN_PERMISSIONS.rolesWrite, ADMIN_PERMISSIONS.configWrite, ADMIN_PERMISSIONS.auditRead]}
      refreshing={accountsQ.refreshing || logosQ.refreshing || auditQ.refreshing}
      tabs={
        <AdminSegmentedTabs
          items={[
            { id: 'accounts', label: '管理员白名单' },
            { id: 'logos', label: '企业高清 Logo' },
            { id: 'audit', label: '安全审计日志' },
          ]}
          value={subView}
          onChange={(next) => navigate({ view: 'system', sub: next }, true)}
        />
      }
      actions={
        subView === 'logos' ? (
          <div className="flex items-center gap-1.5">
            <OpsSearchInput value={logoSearch} onChange={(v) => { setLogoPage(1); setLogoSearch(v); }} placeholder="搜企业名…" className="w-48" />
            <select value={logoSource} onChange={(e) => { setLogoSource(e.target.value); setLogoPage(1); }} className="ops-select">
              <option value="all">全部来源</option>
              <option value="uploaded">手工上传</option>
              <option value="imported">官方导入</option>
              <option value="configured">配置链接</option>
              <option value="automatic">自动推导</option>
            </select>
            <button type="button" onClick={() => { setEditingCompany(''); setEditingPreview(undefined); setLogoDialogOpen(true); }} className="ops-btn ops-btn-primary">
              <Plus className="h-3.5 w-3.5" />上传 Logo
            </button>
          </div>
        ) : subView === 'audit' ? (
          <div className="flex items-center gap-1.5">
            <select value={auditResource} onChange={(e) => { setAuditResource(e.target.value); setAuditPage(1); }} className="ops-select">
              <option value="all">全部操作对象</option>
              <option value="job">岗位库</option>
              <option value="doubao_interview_voices">豆包音色</option>
              <option value="credit_account">积分账户</option>
              <option value="company_dna">企业基因</option>
              <option value="company_logo">企业 Logo</option>
              <option value="admin_user">管理员账号</option>
            </select>
            <button type="button" onClick={() => void auditQ.reload(true)} className="ops-btn">
              <RefreshCw className={`h-3.5 w-3.5 ${auditQ.refreshing ? 'animate-spin' : ''}`} />刷新
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => void accountsQ.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${accountsQ.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
        )
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {err || accountsQ.error || logosQ.error || auditQ.error ? (
          <AdminBanner tone="error" message={err || accountsQ.error || logosQ.error || auditQ.error} onDismiss={() => setErr('')} />
        ) : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        {subView === 'accounts' ? (
          canRoles ? (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void bindAccount();
                }}
                className="ops-panel flex flex-wrap items-center gap-3 p-5 text-[13.5px]"
              >
                <span className="font-semibold">绑定管理员邮箱：</span>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@company.com" className="ops-input w-64" />
                <select value={role} onChange={(e) => setRole(e.target.value as Role)} className="ops-select">
                  <option value="super_admin">超级管理员（全权限）</option>
                  <option value="content_admin">内容管理员（岗位/采集/DNA）</option>
                  <option value="support_admin">支持管理员（学员/反馈/账单只读）</option>
                </select>
                <button type="submit" disabled={savingAcc || !email.trim()} className="ops-btn ops-btn-primary">
                  <UserPlus className="h-3.5 w-3.5" />{savingAcc ? '授权中…' : '立即授权'}
                </button>
              </form>

              <AdminSectionCard noPadding title="已授权管理员列表">
                {accountsQ.initialLoading ? (
                  <AdminTableSkeleton rows={4} cols={5} />
                ) : !(accountsQ.data?.data || []).length ? (
                  <AdminEmptyState title="尚未绑定管理员邮箱" />
                ) : (
                  <table className="ops-table">
                    <thead><tr><th>邮箱账号</th><th>角色权限</th><th>状态</th><th>最近登录</th><th className="text-right">操作</th></tr></thead>
                    <tbody>
                      {(accountsQ.data?.data || []).map((acc) => (
                        <tr key={acc.id}>
                          <td className="font-medium">{acc.email || acc.id}</td>
                          <td>
                            <select value={acc.role_key} onChange={(e) => void patchAccount(acc.id, { roleKey: e.target.value as Role })} className="ops-select">
                              <option value="super_admin">超级管理员</option>
                              <option value="content_admin">内容管理员</option>
                              <option value="support_admin">支持管理员</option>
                            </select>
                          </td>
                          <td><AdminStatusPill label={acc.status === 'active' ? '正常' : '已冻结'} tone={acc.status === 'active' ? 'emerald' : 'rose'} /></td>
                          <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{acc.last_login_at ? new Date(acc.last_login_at).toLocaleString('zh-CN') : '尚未登录'}</td>
                          <td className="text-right">
                            <div className="inline-flex gap-1">
                              <button type="button" onClick={() => void patchAccount(acc.id, { status: acc.status === 'active' ? 'suspended' : 'active' })} className="ops-btn ops-btn-sm">
                                {acc.status === 'active' ? '冻结' : '解冻'}
                              </button>
                              {confirmDelAcc === acc.id ? (
                                <>
                                  <button type="button" onClick={() => void removeAccount(acc.id)} className="ops-btn ops-btn-sm ops-btn-danger">确认移除</button>
                                  <button type="button" onClick={() => setConfirmDelAcc(null)} className="ops-btn ops-btn-sm">取消</button>
                                </>
                              ) : (
                                <button type="button" onClick={() => setConfirmDelAcc(acc.id)} className="ops-btn ops-btn-sm ops-btn-ghost text-rose-500"><Trash2 className="h-3 w-3" /></button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </AdminSectionCard>
            </>
          ) : (
            <AdminBanner tone="info" message="当前角色无管理员账号修改权限（rolesWrite）。" />
          )
        ) : subView === 'logos' ? (
          <AdminSectionCard noPadding title={`企业高清 Logo 库（全库 ${(logosQ.data?.totalAll || logoTotal).toLocaleString('zh-CN')} 家）`}>
            {logosQ.initialLoading ? (
              <div className="grid gap-2.5 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 8 }).map((_, i) => <div key={i} className="ops-skeleton h-14 w-full" />)}
              </div>
            ) : logos.length === 0 ? (
              <AdminEmptyState icon={<ImageIcon className="h-5 w-5" />} title="未找到匹配的企业 Logo" />
            ) : (
              <div className="grid gap-3.5 p-5 sm:p-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {logos.map((item) => {
                  const imgUrl = item.logo_url || item.fallback_logo_url;
                  return (
                    <div key={item.company_name} className="ops-inset flex items-center justify-between gap-3 p-3.5">
                      <div className="flex min-w-0 items-center gap-3">
                        {imgUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={imgUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg bg-white object-contain p-1" />
                        ) : (
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#111111] text-xs font-bold text-white">{item.company_name.slice(0, 2).toUpperCase()}</span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-semibold">{item.company_name}</div>
                          <div className="mt-0.5 text-xs" style={{ color: 'var(--ops-muted)' }}>{item.job_count} 岗 · {item.source}</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCompany(item.company_name);
                          setEditingPreview({ url: item.logo_url, fallback: item.fallback_logo_url });
                          setLogoDialogOpen(true);
                        }}
                        className="ops-btn ops-btn-sm"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <AdminPagination page={logoPage} totalPages={Math.max(1, Math.ceil(logoTotal / 24))} total={logoTotal} label="家企业" onPageChange={setLogoPage} />
          </AdminSectionCard>
        ) : (
          <OpsAuditLogSection
            logs={auditQ.data?.data || []}
            total={Number(auditQ.data?.meta?.total || 0)}
            page={auditPage}
            loading={auditQ.initialLoading}
            onPageChange={setAuditPage}
          />
        )}
      </div>

      <LogoUploadDialog
        open={logoDialogOpen}
        onOpenChange={setLogoDialogOpen}
        initialCompanyName={editingCompany}
        currentLogoUrl={editingPreview?.url}
        fallbackLogoUrl={editingPreview?.fallback}
        onSuccess={() => {
          invalidateAdminCache('/api/admin/company-logos');
          void logosQ.reload(true);
        }}
      />
    </AdminPageShell>
  );
}
