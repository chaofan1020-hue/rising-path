'use client';

import { useCallback, useEffect, useState } from 'react';
import { FileSearch, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { studentPublicCode } from '@/lib/admin-student-identity';

type AuditLog = {
  id: number;
  action: string;
  resource_type: string;
  resource_id: string | null;
  subject_user_id: string | null;
  metadata: Record<string, unknown> | null;
  success: boolean;
  created_at: string;
};

const PAGE_SIZE = 20;

export function SystemAuditTab() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [resourceType, setResourceType] = useState('all');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (resourceType !== 'all') params.set('resourceType', resourceType);
      const res = await fetch(`/api/admin/audit-logs?${params.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || '审计日志加载失败');
      setLogs(json.data || []);
      setTotal(Number(json.meta?.total || 0));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '审计日志加载失败');
    } finally {
      setLoading(false);
    }
  }, [page, resourceType]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}

      <AdminSectionCard
        noPadding
        title="安全审计日志"
        description="全量记录管理员写操作与结果，敏感字段与简历原文自动脱敏"
        actions={
          <div className="flex items-center gap-2">
            <Select value={resourceType} onValueChange={(v) => { setResourceType(v); setPage(1); }}>
              <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部资源</SelectItem>
                <SelectItem value="job">岗位</SelectItem>
                <SelectItem value="job_feed">采集同步</SelectItem>
                <SelectItem value="credit_account">积分账户</SelectItem>
                <SelectItem value="company_dna">企业基因</SelectItem>
                <SelectItem value="interview_feedback">面试反馈</SelectItem>
                <SelectItem value="company_logo">企业 Logo</SelectItem>
                <SelectItem value="admin_user">管理员账号</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
          </div>
        }
      >
        {loading ? (
          <AdminTableSkeleton rows={8} cols={5} />
        ) : logs.length === 0 ? (
          <AdminEmptyState icon={<FileSearch className="h-5 w-5" />} title="暂无审计日志" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[740px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="px-5 py-2.5">时间</th>
                  <th className="px-4 py-2.5">操作</th>
                  <th className="px-4 py-2.5">资源</th>
                  <th className="px-4 py-2.5">关联学员</th>
                  <th className="px-5 py-2.5 text-right">结果</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-5 py-2.5 text-xs tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                      {new Date(log.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs">{log.action}</td>
                    <td className="px-4 py-2.5 text-xs" style={{ color: 'var(--admin-muted)' }}>
                      {log.resource_type}{log.resource_id ? ` #${log.resource_id}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs" style={{ color: 'var(--admin-muted-2)' }}>
                      {log.subject_user_id ? studentPublicCode(log.subject_user_id) : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <AdminStatusPill label={log.success ? '成功' : '失败'} tone={log.success ? 'emerald' : 'rose'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <AdminPagination page={page} totalPages={totalPages} total={total} label="条日志" onPageChange={setPage} disabled={loading} />
      </AdminSectionCard>
    </div>
  );
}
