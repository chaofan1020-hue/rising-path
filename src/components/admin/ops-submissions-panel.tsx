'use client';

import { useState } from 'react';
import { Check, ExternalLink, Inbox, Trash2, X } from 'lucide-react';
import {
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminSegmentedTabs,
  AdminStatusPill,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';

export interface SubmissionRow {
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

const fmt = (n: number) => new Intl.NumberFormat('zh-CN').format(n);
const shortTime = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export function OpsSubmissionsPanel({
  submissions,
  total,
  page,
  status,
  loading,
  canWrite,
  onStatusChange,
  onPageChange,
  onReview,
  onDelete,
}: {
  submissions: SubmissionRow[];
  total: number;
  page: number;
  status: string;
  loading: boolean;
  canWrite: boolean;
  onStatusChange: (next: string) => void;
  onPageChange: (next: number) => void;
  onReview: (row: SubmissionRow, action: 'approve' | 'reject') => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}) {
  const [workingId, setWorkingId] = useState<number | null>(null);

  const run = async (id: number, fn: () => Promise<void>) => {
    setWorkingId(id);
    try {
      await fn();
    } finally {
      setWorkingId(null);
    }
  };

  return (
    <AdminSectionCard
      noPadding
      title={`投稿审核队列（${fmt(total)}）`}
      actions={
        <AdminSegmentedTabs
          items={[
            { id: 'pending', label: '待审核' },
            { id: 'approved', label: '已批准' },
            { id: 'rejected', label: '已驳回' },
          ]}
          value={status}
          onChange={onStatusChange}
        />
      }
    >
      {loading ? (
        <AdminTableSkeleton rows={6} cols={5} />
      ) : submissions.length === 0 ? (
        <AdminEmptyState icon={<Inbox className="h-5 w-5" />} title="当前队列暂无投稿记录" />
      ) : (
        <div className="overflow-x-auto">
          <table className="ops-table">
            <thead>
              <tr>
                <th>岗位 / 公司</th>
                <th>地区 / 类型</th>
                <th>状态</th>
                <th>提交时间</th>
                <th className="text-right">快捷审批</th>
              </tr>
            </thead>
            <tbody>
              {submissions.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div className="font-semibold">{row.title}</div>
                    <div className="text-xs" style={{ color: 'var(--ops-muted)' }}>{row.company}</div>
                  </td>
                  <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                    {[row.region, row.job_type].filter(Boolean).join(' · ') || '—'}
                  </td>
                  <td>
                    <AdminStatusPill
                      label={row.status === 'pending' ? '待审核' : row.status === 'approved' ? '已批准' : '已驳回'}
                      tone={row.status === 'pending' ? 'amber' : row.status === 'approved' ? 'emerald' : 'rose'}
                    />
                  </td>
                  <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(row.created_at)}</td>
                  <td className="text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {row.job_url ? (
                        <a href={row.job_url} target="_blank" rel="noreferrer" className="ops-btn ops-btn-sm ops-btn-ghost">
                          <ExternalLink className="h-3 w-3" />链接
                        </a>
                      ) : null}
                      {canWrite && row.status === 'pending' ? (
                        <>
                          <button
                            type="button"
                            disabled={workingId === row.id}
                            onClick={() => void run(row.id, () => onReview(row, 'approve'))}
                            className="ops-btn ops-btn-sm ops-btn-primary"
                          >
                            <Check className="h-3 w-3" />批准
                          </button>
                          <button
                            type="button"
                            disabled={workingId === row.id}
                            onClick={() => void run(row.id, () => onReview(row, 'reject'))}
                            className="ops-btn ops-btn-sm"
                          >
                            <X className="h-3 w-3" />驳回
                          </button>
                        </>
                      ) : null}
                      {canWrite ? (
                        <button
                          type="button"
                          disabled={workingId === row.id}
                          onClick={() => void run(row.id, () => onDelete(row.id))}
                          className="ops-btn ops-btn-sm ops-btn-ghost text-rose-500"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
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
        totalPages={Math.max(1, Math.ceil(total / 20))}
        total={total}
        label="条投稿"
        onPageChange={onPageChange}
      />
    </AdminSectionCard>
  );
}
