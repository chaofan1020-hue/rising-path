import type { SupabaseClient } from '@supabase/supabase-js';
import { isSkippedCandidateMessage } from '@/lib/interview-round-flow';
import { jobReadTable } from '@/lib/job-read-source';

interface SessionMessageLike {
  role?: string;
  content?: string | null;
}

interface CompletedInterviewRow {
  id: number;
  job_id: number | null;
  job_description: string | null;
  target_company: string | null;
  interview_type: string | null;
  mode: string | null;
  total_rounds: number | null;
  current_round: number | null;
  language: string | null;
  ended_reason: string | null;
  messages: unknown;
  report: unknown;
  report_grade: string | null;
  overall_score: number | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardInterviewItem {
  id: number;
  job_id: number | null;
  job_title: string | null;
  target_company: string | null;
  interview_type: string;
  mode: string;
  total_rounds: number;
  current_round: number;
  language: string;
  ended_reason: string | null;
  report_grade: string | null;
  overall_score: number | null;
  summary: string | null;
  has_report: boolean;
  created_at: string;
  updated_at: string;
}

export function extractJobTitleFromSessionDescription(
  jobDescription: string | null | undefined,
  company: string | null | undefined,
): string | null {
  if (!jobDescription) return null;
  const firstLine = jobDescription.split(/\r?\n/)[0]?.trim() || '';
  if (!firstLine) return null;
  const co = (company || '').trim();
  if (co && firstLine.startsWith(`${co} - `)) {
    const title = firstLine.slice(co.length + 3).trim();
    return title || null;
  }
  const dashIdx = firstLine.indexOf(' - ');
  if (dashIdx > 0) {
    const title = firstLine.slice(dashIdx + 3).trim();
    if (title && title.length <= 160) return title;
  }
  return null;
}

export function hasSubstantiveCandidateAnswer(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  return (messages as SessionMessageLike[]).some(
    (m) => m && m.role === 'candidate' && Boolean((m.content || '').trim()) && !isSkippedCandidateMessage(m.content),
  );
}

export async function listCompletedDashboardInterviews(
  client: SupabaseClient,
  userId: string,
  limit = 20,
): Promise<DashboardInterviewItem[]> {
  const { data, error } = await client
    .from('interview_sessions')
    .select(
      'id, job_id, job_description, target_company, interview_type, mode, total_rounds, current_round, language, ended_reason, messages, report, report_grade, overall_score, summary, created_at, updated_at',
    )
    .eq('user_id', userId)
    .eq('status', 'completed')
    .order('created_at', { ascending: false })
    .limit(Math.max(limit + 12, 30));

  if (error || !data) {
    if (error) console.error('[Dashboard interviews] Failed to list sessions:', error.message);
    return [];
  }

  const eligible = (data as CompletedInterviewRow[])
    .filter((row) => row.ended_reason !== 'error')
    .filter((row) => Boolean(row.report) || hasSubstantiveCandidateAnswer(row.messages))
    .slice(0, limit);

  const jobIds = [...new Set(
    eligible
      .map((row) => (typeof row.job_id === 'number' && row.job_id > 0 ? row.job_id : null))
      .filter((id): id is number => id !== null),
  )];

  const jobTitleMap = new Map<number, string>();
  if (jobIds.length > 0) {
    const { data: jobs } = await client
      .from(jobReadTable())
      .select('id, title')
      .in('id', jobIds);
    for (const j of jobs || []) {
      if (j && typeof j.id === 'number' && typeof j.title === 'string' && j.title.trim()) {
        jobTitleMap.set(j.id, j.title.trim());
      }
    }
  }

  return eligible.map((row) => ({
    id: row.id,
    job_id: row.job_id ?? null,
    job_title:
      (typeof row.job_id === 'number' ? jobTitleMap.get(row.job_id) : undefined)
      || extractJobTitleFromSessionDescription(row.job_description, row.target_company)
      || null,
    target_company: row.target_company || null,
    interview_type: row.interview_type || 'mixed',
    mode: row.mode || 'single',
    total_rounds: row.total_rounds || 1,
    current_round: row.current_round || 1,
    language: row.language === 'en' ? 'en' : 'zh',
    ended_reason: row.ended_reason || null,
    report_grade: row.report_grade || null,
    overall_score: typeof row.overall_score === 'number' ? row.overall_score : null,
    summary: row.summary || null,
    has_report: Boolean(row.report),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}
