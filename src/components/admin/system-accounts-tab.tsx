'use client';

import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2, RefreshCw, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  AdminBanner,
  AdminEmptyState,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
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

const ROLE_LABELS: Record<Role, string> = {
  super_admin: '超级管理员',
  content_admin: '内容管理员',
  support_admin: '支持管理员',
};

export function SystemAccountsTab() {
  const { hasPermission } = useAdminPermissions();
  const canManage = hasPermission(ADMIN_PERMISSIONS.rolesWrite);

  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('super_admin');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingDelete, setPendingDelete] = useState<AdminAccount | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/admin/accounts', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '获取管理员账号失败');
      setAccounts(Array.isArray(json.data) ? json.data : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '获取管理员账号失败');
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  const bind = async () => {
    if (!email.trim()) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), roleKey: role }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '绑定失败');
      setEmail('');
      setNotice('已绑定管理员邮箱，对方可通过验证码登录后台');
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '绑定失败');
    } finally {
      setSaving(false);
    }
  };

  const patch = async (acc: AdminAccount, updates: Partial<Pick<AdminAccount, 'role_key' | 'status'>>) => {
    setError('');
    const res = await fetch('/api/admin/accounts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: acc.id, roleKey: updates.role_key, status: updates.status }),
    });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error?.message || '更新账号失败');
      return;
    }
    setAccounts((prev) => prev.map((item) => (item.id === acc.id ? json.data : item)));
    setNotice('管理员权限已更新');
  };

  const remove = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/admin/accounts', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pendingDelete.id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '删除失败');
      setAccounts((prev) => prev.filter((item) => item.id !== pendingDelete.id));
      setPendingDelete(null);
      setNotice('已移除该管理员账号');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  if (!canManage) {
    return (
      <AdminSectionCard>
        <AdminEmptyState icon={<ShieldCheck className="h-5 w-5" />} title="仅超级管理员可管理后台账号" />
      </AdminSectionCard>
    );
  }

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <AdminSectionCard title="绑定新管理员邮箱" description="尚未注册平台账号时会自动创建，后续通过 6 位邮箱验证码登录">
        <div className="grid gap-2.5 sm:grid-cols-[1fr_160px_auto]">
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@liorvix.com"
            className="h-9 text-xs"
          />
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Object.entries(ROLE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button className="admin-lime-btn h-9 text-xs" disabled={saving || !email.trim()} onClick={() => void bind()}>
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <UserPlus className="mr-1.5 h-3.5 w-3.5" />}
            绑定邮箱
          </Button>
        </div>
      </AdminSectionCard>

      <AdminSectionCard
        noPadding
        title={`已授权管理员（${accounts.length}）`}
        actions={
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
          </Button>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={4} cols={5} />
        ) : accounts.length === 0 ? (
          <AdminEmptyState icon={<KeyRound className="h-5 w-5" />} title="暂无已绑定管理员" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">邮箱</th>
                  <th className="px-4 py-2.5">角色</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5">最近登录</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td className="px-5 py-2.5 font-medium">{acc.email || '已绑定账号'}</td>
                    <td className="px-4 py-2.5">
                      <Select value={acc.role_key} onValueChange={(v) => void patch(acc, { role_key: v as Role })}>
                        <SelectTrigger className="h-7 w-32 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {Object.entries(ROLE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="px-4 py-2.5">
                      <AdminStatusPill label={acc.status === 'active' ? '启用' : '停用'} tone={acc.status === 'active' ? 'emerald' : 'slate'} />
                    </td>
                    <td className="px-4 py-2.5 text-xs tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                      {acc.last_login_at ? new Date(acc.last_login_at).toLocaleString('zh-CN') : '尚未登录'}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => void patch(acc, { status: acc.status === 'active' ? 'suspended' : 'active' })}
                        >
                          {acc.status === 'active' ? '停用' : '启用'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-rose-600"
                          onClick={() => setPendingDelete(acc)}
                          title="删除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSectionCard>

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(o) => { if (!o) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>移除管理员权限？</AlertDialogTitle>
            <AlertDialogDescription>将撤销 {pendingDelete?.email || '该账号'} 的后台登录权限。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void remove(); }} disabled={deleting} className="bg-rose-600 text-white hover:bg-rose-700">
              {deleting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}确认移除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
