'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BriefcaseBusiness, Edit3, ExternalLink, Loader2, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';

interface JobRow {
  id: number;
  title: string;
  company: string;
  region: string | null;
  job_type?: string | null;
  salary_range?: string | null;
  job_url?: string | null;
  description?: string | null;
  requirements?: string | null;
  is_active?: boolean;
  created_at: string;
}

const PAGE_SIZE = 25;
const EMPTY_FORM = {
  title: '',
  company: '',
  region: '',
  salary_range: '',
  job_url: '',
  description: '',
  requirements: '',
  is_active: true,
};

export function JobsCatalogTab() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.jobsWrite);

  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const reqSeq = useRef(0);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<JobRow | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<JobRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearch(searchInput.trim());
    }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    const id = ++reqSeq.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String((page - 1) * PAGE_SIZE),
        status: 'active',
      });
      if (search) params.set('search', search);
      const res = await fetch(`/api/jobs?${params.toString()}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '加载岗位列表失败');
      if (id !== reqSeq.current) return;
      setJobs(data.jobs || []);
      setTotal(Number(data.pagination?.total || 0));
    } catch (reason) {
      if (id !== reqSeq.current) return;
      setError(reason instanceof Error ? reason.message : '加载岗位列表失败');
    } finally {
      if (id === reqSeq.current) setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (job: JobRow) => {
    setEditing(job);
    setForm({
      title: job.title || '',
      company: job.company || '',
      region: job.region || '',
      salary_range: job.salary_range || '',
      job_url: job.job_url || '',
      description: job.description || '',
      requirements: job.requirements || '',
      is_active: job.is_active !== false,
    });
    setDialogOpen(true);
  };

  const saveJob = async () => {
    if (!form.title.trim() || !form.company.trim()) {
      setError('岗位标题与公司名称为必填项');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const url = editing ? `/api/jobs/${editing.id}` : '/api/jobs';
      const method = editing ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '保存岗位失败');
      setDialogOpen(false);
      setNotice(editing ? `已更新岗位「${form.title}」` : `已新建岗位「${form.title}」`);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存岗位失败');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/jobs/${deleteTarget.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '删除岗位失败');
      setNotice(`已删除岗位 #${deleteTarget.id}`);
      setDeleteTarget(null);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除岗位失败');
    } finally {
      setDeleting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <AdminSectionCard
        noPadding
        title={`在招岗位（${total.toLocaleString('zh-CN')}）`}
        description="按 25 条分页加载，支持标题/公司检索与快速编辑"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜岗位标题 / 公司名…"
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
            {canWrite && (
              <Button size="sm" className="admin-lime-btn h-8 text-xs" onClick={openCreate}>
                <Plus className="mr-1 h-3.5 w-3.5" />新增岗位
              </Button>
            )}
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={8} cols={5} />
        ) : jobs.length === 0 ? (
          <AdminEmptyState icon={<BriefcaseBusiness className="h-5 w-5" />} title="暂无匹配的在招岗位" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">岗位与公司</th>
                  <th className="px-4 py-2.5">地点</th>
                  <th className="px-4 py-2.5">类型 / 薪资</th>
                  <th className="px-4 py-2.5">入库时间</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="px-5 py-3">
                      <div className="max-w-md truncate font-medium" style={{ color: 'var(--admin-ink)' }}>
                        {job.title}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs" style={{ color: 'var(--admin-muted)' }}>
                        <span className="truncate">{job.company}</span>
                        <span className="font-mono text-[11px] opacity-60">#{job.id}</span>
                      </div>
                    </td>
                    <td className="max-w-[180px] truncate px-4 py-3 text-xs" style={{ color: 'var(--admin-muted)' }}>
                      {job.region || '—'}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {job.job_type ? <AdminStatusPill label={job.job_type} tone="slate" /> : null}
                        {job.salary_range ? (
                          <span className="text-xs tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                            {job.salary_range}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                      {new Date(job.created_at).toLocaleDateString('zh-CN')}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {job.job_url && (
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" asChild title="打开官方链接">
                            <a href={job.job_url} target="_blank" rel="noreferrer">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          </Button>
                        )}
                        {canWrite && (
                          <>
                            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => openEdit(job)} title="编辑">
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-rose-600 hover:text-rose-700"
                              onClick={() => setDeleteTarget(job)}
                              title="删除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <AdminPagination
          page={page}
          totalPages={totalPages}
          total={total}
          label="条在招岗位"
          onPageChange={setPage}
          disabled={loading}
        />
      </AdminSectionCard>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? `编辑岗位 #${editing.id}` : '新增岗位'}</DialogTitle>
            <DialogDescription>填写核心官方信息，修改后立即同步至岗位库。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">岗位标题 *</Label>
                <Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">公司名称 *</Label>
                <Input value={form.company} onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))} />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs">工作地点</Label>
                <Input value={form.region} onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))} placeholder="San Francisco, CA" />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">薪资范围</Label>
                <Input value={form.salary_range} onChange={(e) => setForm((f) => ({ ...f, salary_range: e.target.value }))} placeholder="$120k - $160k" />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">官方投递链接</Label>
              <Input value={form.job_url} onChange={(e) => setForm((f) => ({ ...f, job_url: e.target.value }))} placeholder="https://..." />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">岗位描述</Label>
              <Textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
            </div>
            <div className="flex items-center justify-between rounded-lg border px-3 py-2" style={{ borderColor: 'var(--admin-line)' }}>
              <Label className="text-xs">保持在招状态（对外可见）</Label>
              <Switch checked={form.is_active} onCheckedChange={(checked) => setForm((f) => ({ ...f, is_active: checked }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>取消</Button>
            <Button className="admin-lime-btn" onClick={() => void saveJob()} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(o) => { if (!o) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除该岗位？</AlertDialogTitle>
            <AlertDialogDescription>
              将永久移除「{deleteTarget?.company} · {deleteTarget?.title}」，操作会记录到审计日志。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
              disabled={deleting}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              {deleting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
