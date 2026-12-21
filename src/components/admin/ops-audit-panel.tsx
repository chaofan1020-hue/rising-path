'use client';

import { FileSearch } from 'lucide-react';
import {
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { studentPublicCode } from '@/lib/admin-student-identity';

export interface AuditLogRow {
  id: number;
  action: string;
  resource_type: string;
  resource_id: string | null;
  subject_user_id: string | null;
  success: boolean;
  created_at: string;
}

export function OpsAuditLogSection({
  logs,
  total,
  page,
  loading,
  onPageChange,
}: {
  logs: AuditLogRow[];
  total: number;
  page: number;
  loading: boolean;
  onPageChange: (next: number) => void;
}) {
  return (
    <AdminSectionCard noPadding title={`安全审计日志（共 ${total.toLocaleString('zh-CN')} 条）`}>
      {loading ? (
        <AdminTableSkeleton rows={8} cols={5} />
      ) : logs.length === 0 ? (
        <AdminEmptyState icon={<FileSearch className="h-5 w-5" />} title="暂无审计日志记录" />
      ) : (
        <table className="ops-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>执行动作</th>
              <th>目标资源</th>
              <th>关联学员</th>
              <th className="text-right">状态</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                  {new Date(log.created_at).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
                <td className="font-mono text-xs">{log.action}</td>
                <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                  {log.resource_type}
                  {log.resource_id ? ` #${log.resource_id}` : ''}
                </td>
                <td className="font-mono text-xs" style={{ color: 'var(--ops-muted)' }}>
                  {log.subject_user_id ? studentPublicCode(log.subject_user_id) : '—'}
                </td>
                <td className="text-right">
                  <AdminStatusPill
                    label={log.success ? '成功' : '失败'}
                    tone={log.success ? 'emerald' : 'rose'}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <AdminPagination
        page={page}
        totalPages={Math.max(1, Math.ceil(total / 25))}
        total={total}
        label="条记录"
        onPageChange={onPageChange}
      />
    </AdminSectionCard>
  );
}
