'use client';

import { useState } from 'react';
import { BriefcaseBusiness, Edit3, ExternalLink, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminTableSkeleton,
  OpsDrawer,
  OpsSearchInput,
} from '@/components/admin/ui-primitives';
import { useAdminPermissions } from '@/components/admin-shell';
import { invalidateAdminCache, useAdminQuery } from '@/lib/admin-client-cache';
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

export function OpsJobsView() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.jobsWrite);

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [actionErr, setActionErr] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<JobRow | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const params = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String((page - 1) * PAGE_SIZE),
    status: 'active',
  });
  if (search) params.set('search', search);

  const query = useAdminQuery<{ jobs: JobRow[]; pagination?: { total?: number } }>(
    `/api/jobs?${params.toString()}`,
  );

  const jobs = query.data?.jobs || [];
  const total = Number(query.data?.pagination?.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setActionErr('');
    setDrawerOpen(true);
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
    setActionErr('');
    setDrawerOpen(true);
  };

  const saveJob = async () => {
    if (!form.title.trim() || !form.company.trim()) {
      setActionErr('岗位标题与公司名称为必填项');
      return;
    }
    setSaving(true);
    setActionErr('');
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
      setDrawerOpen(false);
      setNotice(editing ? `已更新岗位「${form.title}」` : `已新建岗位「${form.title}」`);
      invalidateAdminCache('/api/jobs?');
      await query.reload(true);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const removeJob = async (id: number) => {
    setDeletingId(id);
    setActionErr('');
    try {
      const res = await fetch(`/api/jobs/${id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || json.error || '删除失败');
      setConfirmDeleteId(null);
      setNotice(`已删除岗位 #${id}`);
      invalidateAdminCache('/api/jobs?');
      await query.reload(true);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : '删除失败');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <AdminPageShell
      title="在招岗位库"
      description={`当前在招 ${total.toLocaleString('zh-CN')} 条 · 支持毫秒级防抖检索与侧栏快编`}
      permission={ADMIN_PERMISSIONS.jobsRead}
      refreshing={query.refreshing}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          <OpsSearchInput
            value={search}
            onChange={(next) => {
              setPage(1);
              setSearch(next);
            }}
            placeholder="搜岗位标题 / 公司名…"
            className="w-60"
          />
          <button type="button" onClick={() => void query.reload(true)} className="ops-btn">
            <RefreshCw className={`h-3.5 w-3.5 ${query.refreshing ? 'animate-spin' : ''}`} />刷新
          </button>
          {canWrite ? (
            <button type="button" onClick={openCreate} className="ops-btn ops-btn-primary">
              <Plus className="h-3.5 w-3.5" />新建岗位
            </button>
          ) : null}
        </div>
      }
    >
      <div className="mx-auto max-w-[1480px] space-y-5">
        {query.error ? <AdminBanner tone="error" message={query.error} /> : null}
        {actionErr ? <AdminBanner tone="error" message={actionErr} onDismiss={() => setActionErr('')} /> : null}
        {notice ? <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} /> : null}

        <AdminSectionCard noPadding>
          {query.initialLoading ? (
            <AdminTableSkeleton rows={10} cols={5} />
          ) : jobs.length === 0 ? (
            <AdminEmptyState icon={<BriefcaseBusiness className="h-5 w-5" />} title="没有匹配的在招岗位" />
          ) : (
            <div className="overflow-x-auto">
              <table className="ops-table">
                <thead>
                  <tr>
                    <th>岗位名称 / 公司</th>
                    <th>地区</th>
                    <th>用工类型 / 薪资</th>
                    <th>入库日期</th>
                    <th className="text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr key={job.id}>
                      <td>
                        <div className="max-w-md truncate font-semibold">{job.title}</div>
                        <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--ops-muted)' }}>
                          <span className="truncate">{job.company}</span>
                          <span className="font-mono text-[10.5px] opacity-60">#{job.id}</span>
                        </div>
                      </td>
                      <td className="max-w-[180px] truncate text-xs" style={{ color: 'var(--ops-ink-2)' }}>
                        {job.region || '—'}
                      </td>
                      <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                        <div>{job.job_type || '未标注'}</div>
                        {job.salary_range ? <div className="text-[11px]">{job.salary_range}</div> : null}
                      </td>
                      <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                        {job.created_at ? new Date(job.created_at).toLocaleDateString('zh-CN') : '—'}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {job.job_url ? (
                            <a
                              href={job.job_url}
                              target="_blank"
                              rel="noreferrer"
                              className="ops-btn ops-btn-sm ops-btn-ghost"
                              title="打开官方投递链接"
                            >
                              <ExternalLink className="h-3 w-3" />官网
                            </a>
                          ) : null}
                          {canWrite ? (
                            <>
                              <button type="button" onClick={() => openEdit(job)} className="ops-btn ops-btn-sm">
                                <Edit3 className="h-3 w-3" />编辑
                              </button>
                              {confirmDeleteId === job.id ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={deletingId === job.id}
                                    onClick={() => void removeJob(job.id)}
                                    className="ops-btn ops-btn-sm ops-btn-danger"
                                  >
                                    {deletingId === job.id ? '删除中' : '确认删'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="ops-btn ops-btn-sm"
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(job.id)}
                                  className="ops-btn ops-btn-sm ops-btn-ghost text-rose-500"
                                  title="删除岗位"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </>
                          ) : null}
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
            label="条岗位"
            onPageChange={setPage}
            disabled={query.initialLoading}
          />
        </AdminSectionCard>
      </div>

      <OpsDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? `编辑岗位 #${editing.id}` : '新建在招岗位'}
        subtitle={editing ? editing.company : '录入官方核实岗位信息'}
        actions={
          <button type="button" disabled={saving} onClick={() => void saveJob()} className="ops-btn ops-btn-primary">
            {saving ? '保存中…' : '保存岗位'}
          </button>
        }
      >
        <div className="space-y-3 text-xs">
          {actionErr ? <AdminBanner tone="error" message={actionErr} /> : null}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="font-medium">岗位标题 *</label>
              <input
                value={form.title}
                onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                className="ops-input w-full"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium">公司名称 *</label>
              <input
                value={form.company}
                onChange={(e) => setForm((p) => ({ ...p, company: e.target.value }))}
                className="ops-input w-full"
              />
            </div>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="font-medium">办公地区</label>
              <input
                value={form.region}
                onChange={(e) => setForm((p) => ({ ...p, region: e.target.value }))}
                placeholder="例如：New York, US"
                className="ops-input w-full"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium">薪资区间（仅填官方明示）</label>
              <input
                value={form.salary_range}
                onChange={(e) => setForm((p) => ({ ...p, salary_range: e.target.value }))}
                placeholder="未公开可留空"
                className="ops-input w-full"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="font-medium">官方投递 URL</label>
            <input
              value={form.job_url}
              onChange={(e) => setForm((p) => ({ ...p, job_url: e.target.value }))}
              placeholder="https://..."
              className="ops-input w-full font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium">岗位职责描述</label>
            <textarea
              rows={5}
              value={form.description}
              onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
              className="ops-textarea w-full"
            />
          </div>
          <div className="space-y-1">
            <label className="font-medium">任职要求</label>
            <textarea
              rows={4}
              value={form.requirements}
              onChange={(e) => setForm((p) => ({ ...p, requirements: e.target.value }))}
              className="ops-textarea w-full"
            />
          </div>
          <label className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              checked={form.is_active}
              onChange={(e) => setForm((p) => ({ ...p, is_active: e.target.checked }))}
            />
            <span>在招上架状态（取消勾选则从前台隐藏）</span>
          </label>
        </div>
      </OpsDrawer>
    </AdminPageShell>
  );
}
