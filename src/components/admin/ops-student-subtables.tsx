'use client';

import { AdminEmptyState, AdminStatusPill } from '@/components/admin/ui-primitives';

export interface StudentResumeRow {
  id: number;
  file_name: string;
  processing_status?: string | null;
  segmentation_confirmed?: boolean | null;
  created_at: string;
}

export interface StudentInterviewRow {
  id: number;
  target_company: string | null;
  interview_type: string | null;
  mode: string | null;
  status: string | null;
  overall_score: number | null;
  report_grade: string | null;
  created_at: string;
}

export interface StudentApplicationRow {
  id: number;
  status: string;
  created_at: string;
  jobs: { title: string; company: string } | null;
}

const shortTime = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

export function StudentResumesTable({ rows, loading }: { rows?: StudentResumeRow[]; loading: boolean }) {
  if (!rows?.length) {
    return (
      <div className="ops-panel overflow-hidden">
        <AdminEmptyState title={loading ? '加载简历中…' : '该学员尚未上传简历'} />
      </div>
    );
  }
  return (
    <div className="ops-panel overflow-hidden">
      <table className="ops-table">
        <thead>
          <tr>
            <th>文件名</th>
            <th>解析状态</th>
            <th>分层确认</th>
            <th>上传时间</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="font-medium">{r.file_name}</td>
              <td>
                <AdminStatusPill
                  label={r.processing_status || 'ready'}
                  tone={r.processing_status === 'failed' ? 'rose' : 'emerald'}
                />
              </td>
              <td>
                <AdminStatusPill
                  label={r.segmentation_confirmed ? '已确认' : '待确认'}
                  tone={r.segmentation_confirmed ? 'blue' : 'amber'}
                />
              </td>
              <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(r.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StudentInterviewsTable({ rows, loading }: { rows?: StudentInterviewRow[]; loading: boolean }) {
  if (!rows?.length) {
    return (
      <div className="ops-panel overflow-hidden">
        <AdminEmptyState title={loading ? '加载面试记录中…' : '暂无模拟面试记录'} />
      </div>
    );
  }
  return (
    <div className="ops-panel overflow-hidden">
      <table className="ops-table">
        <thead>
          <tr>
            <th>目标公司</th>
            <th>类型 / 模式</th>
            <th>评分</th>
            <th>时间</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((iv) => (
            <tr key={iv.id}>
              <td className="font-medium">{iv.target_company || '通用岗位'}</td>
              <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>
                {iv.interview_type || '—'} · {iv.mode || 'single'}
              </td>
              <td>
                {iv.overall_score !== null ? `${iv.overall_score} (${iv.report_grade || '-'})` : iv.status || '进行中'}
              </td>
              <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(iv.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StudentApplicationsTable({ rows, loading }: { rows?: StudentApplicationRow[]; loading: boolean }) {
  if (!rows?.length) {
    return (
      <div className="ops-panel overflow-hidden">
        <AdminEmptyState title={loading ? '加载投递记录中…' : '暂无网申投递记录'} />
      </div>
    );
  }
  return (
    <div className="ops-panel overflow-hidden">
      <table className="ops-table">
        <thead>
          <tr>
            <th>岗位与公司</th>
            <th>状态</th>
            <th>时间</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((ap) => (
            <tr key={ap.id}>
              <td>
                <div className="font-medium">{ap.jobs?.title || '未知岗位'}</div>
                <div className="text-[11px]" style={{ color: 'var(--ops-muted)' }}>{ap.jobs?.company || '—'}</div>
              </td>
              <td><AdminStatusPill label={ap.status} tone="slate" /></td>
              <td className="text-xs" style={{ color: 'var(--ops-muted)' }}>{shortTime(ap.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
