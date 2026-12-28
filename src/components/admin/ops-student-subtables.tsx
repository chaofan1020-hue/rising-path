'use client';

import { Eye } from 'lucide-react';
import { AdminEmptyState, AdminStatusPill } from '@/components/admin/ui-primitives';
import {
  DiagnosticTagPills,
  formatEndedReasonPill,
  formatInterviewDuration,
  scoreTone,
} from '@/components/admin/ops-interview-badges';
import type { AdminInterviewDiagnosticTag } from '@/lib/admin-interviews-types';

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
  job_title?: string | null;
  interview_type: string | null;
  mode: string | null;
  language?: string | null;
  total_rounds?: number | null;
  current_round?: number | null;
  status: string | null;
  ended_reason?: string | null;
  overall_score: number | null;
  report_grade: string | null;
  candidate_turns?: number | null;
  total_messages?: number | null;
  duration_sec?: number | null;
  error_count?: number | null;
  diagnostic_tags?: AdminInterviewDiagnosticTag[];
  feedback?: { realism_score: number } | null;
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

export function StudentInterviewsTable({
  rows,
  loading,
  onSelectInterview,
}: {
  rows?: StudentInterviewRow[];
  loading: boolean;
  onSelectInterview?: (sessionId: number) => void;
}) {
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
            <th>目标公司 / 岗位</th>
            <th>作答与时长</th>
            <th>评分 / 状态</th>
            <th>时间</th>
            <th className="text-right">复盘</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((iv) => {
            const endedMeta = formatEndedReasonPill(iv.status || 'in_progress', iv.ended_reason || null);
            const turns = typeof iv.candidate_turns === 'number' ? iv.candidate_turns : null;
            return (
              <tr
                key={iv.id}
                onClick={() => onSelectInterview?.(iv.id)}
                className={onSelectInterview ? 'cursor-pointer' : undefined}
              >
                <td>
                  <div className="font-medium">
                    <span className="mr-1.5 font-mono text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                      #{iv.id}
                    </span>
                    {iv.target_company || '通用岗位'}
                  </div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ops-muted)' }}>
                    {iv.job_title ? `${iv.job_title} · ` : ''}
                    {(iv.language || 'zh').toUpperCase()} · {iv.mode === 'gauntlet' ? `多轮` : '单轮'}
                  </div>
                </td>
                <td className="text-xs whitespace-nowrap">
                  <div className="font-medium tabular-nums">
                    {turns !== null ? `${turns} 轮作答` : '—'}
                  </div>
                  <div className="text-[11px] tabular-nums" style={{ color: 'var(--ops-muted)' }}>
                    {formatInterviewDuration(iv.duration_sec)}
                  </div>
                </td>
                <td className="space-y-1 whitespace-nowrap">
                  {iv.overall_score !== null ? (
                    <AdminStatusPill
                      label={`${iv.overall_score} (${iv.report_grade || '-'})`}
                      tone={scoreTone(iv.overall_score)}
                    />
                  ) : (
                    <AdminStatusPill label={endedMeta.label} tone={endedMeta.tone} />
                  )}
                  {iv.diagnostic_tags && iv.diagnostic_tags.length > 0 ? (
                    <DiagnosticTagPills
                      tags={iv.diagnostic_tags.slice(0, 2)}
                      errorCount={iv.error_count || 0}
                      realismScore={iv.feedback?.realism_score ?? null}
                    />
                  ) : null}
                </td>
                <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ops-muted)' }}>
                  {shortTime(iv.created_at)}
                </td>
                <td className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                  {onSelectInterview ? (
                    <button
                      type="button"
                      onClick={() => onSelectInterview(iv.id)}
                      className="ops-btn ops-btn-sm ops-btn-primary"
                    >
                      <Eye className="h-3.5 w-3.5" />查看
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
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
