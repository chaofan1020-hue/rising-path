import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { extractJobTitleFromSessionDescription, hasSubstantiveCandidateAnswer } from '@/lib/dashboard-interviews';
import { jobReadTable } from '@/lib/job-read-source';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await getAuthContext(_request);
  if (!auth) return unauthorizedResponse();

  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: '面试记录 ID 无效' }, { status: 400 });
  }

  const [{ data: interview, error }, { data: feedback }] = await Promise.all([
    auth.client
      .from('interview_sessions')
      .select('id, job_id, job_description, target_company, interview_type, language, ended_reason, mode, total_rounds, current_round, interviewer_ids, messages, report, report_grade, overall_score, summary, status, created_at, updated_at')
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .eq('status', 'completed')
      .maybeSingle(),
    auth.client
      .from('interview_feedback')
      .select('id, realism_score, feedback_text, status, created_at')
      .eq('session_id', Number(id))
      .eq('user_id', auth.user.id)
      .maybeSingle(),
  ]);

  if (error) {
    console.error('[Dashboard interview detail] Failed to load interview:', error);
    return NextResponse.json({ error: '面试记录加载失败' }, { status: 500 });
  }
  if (!interview) {
    return NextResponse.json({ error: '面试记录不存在或无权访问' }, { status: 404 });
  }

  let jobTitle: string | null = null;
  if (typeof interview.job_id === 'number' && interview.job_id > 0) {
    const { data: jobRow } = await auth.client
      .from(jobReadTable())
      .select('title')
      .eq('id', interview.job_id)
      .maybeSingle();
    if (jobRow && typeof jobRow.title === 'string' && jobRow.title.trim()) {
      jobTitle = jobRow.title.trim();
    }
  }
  if (!jobTitle) {
    jobTitle = extractJobTitleFromSessionDescription(interview.job_description, interview.target_company);
  }

  const { job_description: _unusedJd, ...rest } = interview;
  return NextResponse.json({
    interview: {
      ...rest,
      job_title: jobTitle,
      has_valid_answers: hasSubstantiveCandidateAnswer(interview.messages),
      feedback: feedback || null,
    },
  });
}
