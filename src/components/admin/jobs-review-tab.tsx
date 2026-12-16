'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, ExternalLink, Inbox, Loader2, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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

interface Submission {
  id: number;
  title: string;
  company: string;
  region: string | null;
  job_type: string | null;
  job_url: string | null;
  status: 'pending' | 'approved' | 'rejected';
  notes: string | null;
  created_at: string;
}

const PAGE_SIZE = 20;

export function JobsReviewTab() {
  const { hasPermission } = useAdminPermissions();
  const canWrite = hasPermission(ADMIN_PERMISSIONS.jobsWrite);

  const [rows, setRows] = useState<Submission[]>([]);
  const [status, setStatus] = useState('pending');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [reviewing, setReviewing] = useState<{ row: Submission; action: 'approve' | 'reject' } | null>(null);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearch(searchInput.trim());
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), status });
      if (search) params.set('search', search);
      const res = await fetch(`/api/admin/job-submissions?${params.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '加载投稿失败');
      setRows(json.data || []);
      setTotal(Number(json.meta?.total || 0));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载投稿失败');
    } finally {
      setLoading(false);
    }
  }, [page, search, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const submitReview = async () => {
    if (!reviewing) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/job-submissions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: reviewing.row.id, action: reviewing.action, notes }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '审核提交失败');
      setNotice(reviewing.action === 'approve' ? `已批准并入库「${reviewing.row.title}」` : `已驳回投稿「${reviewing.row.title}」`);
      setReviewing(null);
      setNotes('');
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '审核提交失败');
    } finally {
      setSaving(false);
    }
  };

  const removeRow = async (row: Submission) => {
    setError('');
    try {
      const res = await fetch(`/api/admin/job-submissions?id=${row.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '删除投稿失败');
      setNotice(`已删除投稿 #${row.id}`);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除投稿失败');
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}
      {notice && <AdminBanner tone="success" message={notice} onDismiss={() => setNotice('')} />}

      <AdminSectionCard
        noPadding
        title={`投稿队列（${total}）`}
        description="批准后自动写入正式岗位库；默认不展示投稿人敏感信息"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-52">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="搜岗位或公司…" className="h-8 pl-8 text-xs" />
            </div>
            <Select value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
              <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">待审核</SelectItem>
                <SelectItem value="approved">已批准</SelectItem>
                <SelectItem value="rejected">已驳回</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={6} cols={5} />
        ) : rows.length === 0 ? (
          <AdminEmptyState icon={<Inbox className="h-5 w-5" />} title="当前状态暂无投稿记录" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">岗位与公司</th>
                  <th className="px-4 py-2.5">地点</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5">提交时间</th>
                  <th className="px-5 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-5 py-3">
                      <div className="font-medium">{row.title}</div>
                      <div className="text-xs" style={{ color: 'var(--admin-muted)' }}>{row.company}</div>
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--admin-muted)' }}>{row.region || '—'}</td>
                    <td className="px-4 py-3">
                      <AdminStatusPill
                        label={row.status === 'pending' ? '待审核' : row.status === 'approved' ? '已批准' : '已驳回'}
                        tone={row.status === 'pending' ? 'amber' : row.status === 'approved' ? 'emerald' : 'rose'}
                      />
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                      {new Date(row.created_at).toLocaleDateString('zh-CN')}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {row.job_url && (
                          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" asChild>
                            <a href={row.job_url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /></a>
                          </Button>
                        )}
                        {canWrite && row.status === 'pending' && (
                          <>
                            <Button
                              size="sm"
                              className="admin-lime-btn h-7 px-2.5 text-xs"
                              onClick={() => { setReviewing({ row, action: 'approve' }); setNotes(''); }}
                            >
                              <Check className="mr-1 h-3 w-3" />批准
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => { setReviewing({ row, action: 'reject' }); setNotes(''); }}
                            >
                              <X className="mr-1 h-3 w-3" />驳回
                            </Button>
                          </>
                        )}
                        {canWrite && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-rose-600"
                            onClick={() => void removeRow(row)}
                            title="删除记录"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <AdminPagination page={page} totalPages={totalPages} total={total} label="条投稿" onPageChange={setPage} disabled={loading} />
      </AdminSectionCard>

      <Dialog open={Boolean(reviewing)} onOpenChange={(o) => { if (!o) setReviewing(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{reviewing?.action === 'approve' ? '批准投稿并入库' : '驳回岗位投稿'}</DialogTitle>
            <DialogDescription>
              {reviewing?.row.company} · {reviewing?.row.title}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={reviewing?.action === 'approve' ? '审核备注（可选）' : '请填写驳回原因（可选）'}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setReviewing(null)} disabled={saving}>取消</Button>
            <Button
              className={reviewing?.action === 'approve' ? 'admin-lime-btn' : 'bg-rose-600 text-white hover:bg-rose-700'}
              onClick={() => void submitReview()}
              disabled={saving}
            >
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              确认提交
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
