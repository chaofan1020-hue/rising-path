import { getSupabaseClient } from '@/storage/database/supabase-client';
import { studentPublicCode } from '@/lib/admin-student-identity';
import { extractJobTitleFromSessionDescription } from '@/lib/dashboard-interviews';
import { INTERVIEWERS, INDUSTRY_LABELS, REGION_LABELS } from '@/lib/interviewers';
import {
  analyzeSessionMessages,
  buildDiagnosticTags,
  computeSessionDurationSec,
  type AdminInterviewDetail,
  type AdminInterviewFeedbackBrief,
  type AdminInterviewInterviewerInfo,
  type AdminInterviewQuestionItem,
  type AdminInterviewUsageEvent,
  type RawTurnLike,
} from '@/lib/admin-interviews-core';
import { mergeInterviewTranscript } from '@/lib/admin-interviews-transcript';
import {
  resolveAdminInterviewJobTitles,
  resolveAdminInterviewStudentIdentities,
} from '@/lib/admin-interviews-identities';

const INTERVIEWER_MAP = new Map(INTERVIEWERS.map((iv) => [iv.id, iv]));

export async function getAdminInterviewDetail(sessionId: number): Promise<AdminInterviewDetail | null> {
  const client = getSupabaseClient();
  const { data: session, error } = await client
    .from('interview_sessions')
    .select(
      'id,user_id,job_id,job_description,target_company,interview_type,mode,total_rounds,current_round,interviewer_ids,messages,status,report,report_grade,overall_score,summary,resume_id,dna_snapshot,dna_source,dna_version,practice_mode,language,evaluation_mode,ended_reason,completed_at,report_generation_status,voice_route,active_seconds,billed_minutes,billed_credits,context_digest,created_at,updated_at',
    )
    .eq('id', sessionId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!session) return null;

  const [identityMap, turnsRes, questionsRes, feedbackRes, usageRes, resumeRes, jobTitleMap] = await Promise.all([
    resolveAdminInterviewStudentIdentities(client, [session.user_id]),
    client
      .from('interview_turns')
      .select('turn_index,round,role,content,input_source,interviewer_id,dimension,intent_key,scenario_key,created_at')
      .eq('session_id', sessionId)
      .order('turn_index', { ascending: true }),
    client
      .from('interview_questions')
      .select('id,round_role,interviewer_id,dimension,intent_key,scenario_key,question_text,asked_at')
      .eq('session_id', sessionId)
      .order('asked_at', { ascending: true }),
    client
      .from('interview_feedback')
      .select('id,realism_score,feedback_text,status,dna_source,dna_version,review_notes,created_at')
      .eq('session_id', sessionId)
      .maybeSingle(),
    client
      .from('ai_usage_events')
      .select('id,feature,provider,model,status,input_audio_seconds,output_audio_seconds,input_tokens,output_tokens,total_tokens,estimated_cost,currency,duration_ms,error_code,created_at')
      .eq('interview_session_id', sessionId)
      .order('created_at', { ascending: true }),
    session.resume_id
      ? client.from('resumes').select('id,file_name,segmentation,segmentation_confirmed').eq('id', session.resume_id).maybeSingle()
      : Promise.resolve({ data: null }),
    session.job_id ? resolveAdminInterviewJobTitles(client, [session.job_id]) : Promise.resolve(new Map<number, string>()),
  ]);

  const turns = (turnsRes.data || []) as RawTurnLike[];
  const usageEvents = (usageRes.data || []) as AdminInterviewUsageEvent[];
  const questions = (questionsRes.data || []) as AdminInterviewQuestionItem[];
  const feedback = (feedbackRes.data || null) as AdminInterviewFeedbackBrief | null;

  const idSet = new Set<number>();
  if (Array.isArray(session.interviewer_ids)) {
    for (const rawId of session.interviewer_ids) {
      const n = Number(rawId);
      if (Number.isInteger(n) && n > 0) idSet.add(n);
    }
  }
  for (const t of turns) {
    if (typeof t.interviewer_id === 'number' && t.interviewer_id > 0) idSet.add(t.interviewer_id);
  }
  const interviewers: AdminInterviewInterviewerInfo[] = [];
  const interviewerNameMap = new Map<number, string>();
  for (const id of idSet) {
    const iv = INTERVIEWER_MAP.get(id);
    if (iv) {
      interviewerNameMap.set(id, iv.name);
      interviewers.push({
        id: iv.id,
        name: iv.name,
        company: iv.company,
        region: REGION_LABELS[iv.region]?.zh || iv.region,
        industry: INDUSTRY_LABELS[iv.industry]?.zh || iv.industry,
        personality: iv.personality,
      });
    }
  }

  const msgStats = analyzeSessionMessages(session.messages);
  const { transcript, avgResponseSec } = mergeInterviewTranscript({
    messages: session.messages,
    turns,
    report: session.report,
    interviewerNameMap,
  });

  const turnTs = turns.map((t) => Date.parse(t.created_at)).filter(Number.isFinite);
  const turnSpanSec = turnTs.length >= 2 ? Math.round((Math.max(...turnTs) - Math.min(...turnTs)) / 1000) : 0;
  const voiceSeconds = Math.round(
    usageEvents.reduce((sum, u) => sum + Number(u.input_audio_seconds || 0) + Number(u.output_audio_seconds || 0), 0) * 10,
  ) / 10;
  const totalTokens = usageEvents.reduce((sum, u) => sum + Number(u.total_tokens || 0), 0);
  const errorCount = usageEvents.filter((u) => u.status === 'error').length;
  const inputSources = [...new Set(turns.filter((t) => t.role === 'candidate' && t.input_source).map((t) => t.input_source as string))];
  const status = session.status || 'in_progress';
  const overallScore = typeof session.overall_score === 'number' ? session.overall_score : null;

  const student = identityMap.get(session.user_id) || {
    userId: session.user_id,
    publicCode: studentPublicCode(session.user_id),
    displayName: studentPublicCode(session.user_id),
    nameSource: 'code' as const,
  };
  const jobTitle =
    (typeof session.job_id === 'number' ? jobTitleMap.get(session.job_id) : undefined)
    || extractJobTitleFromSessionDescription(session.job_description, session.target_company)
    || null;

  return {
    session: {
      id: session.id,
      user_id: session.user_id,
      target_company: session.target_company || null,
      job_id: session.job_id ?? null,
      job_title: jobTitle,
      job_description: session.job_description || null,
      interview_type: session.interview_type || 'mixed',
      mode: session.mode || 'single',
      total_rounds: session.total_rounds || 1,
      current_round: session.current_round || 1,
      language: session.language === 'en' ? 'en' : 'zh',
      evaluation_mode: session.evaluation_mode || 'dual',
      practice_mode: session.practice_mode || 'fresh',
      voice_route: session.voice_route || null,
      status,
      ended_reason: session.ended_reason || null,
      report_generation_status: session.report_generation_status || null,
      overall_score: overallScore,
      report_grade: session.report_grade || null,
      summary: session.summary || null,
      dna_source: session.dna_source || null,
      dna_version: typeof session.dna_version === 'number' ? session.dna_version : null,
      active_seconds: typeof session.active_seconds === 'number' ? session.active_seconds : null,
      billed_minutes: typeof session.billed_minutes === 'number' ? session.billed_minutes : null,
      billed_credits: session.billed_credits !== null && session.billed_credits !== undefined ? Number(session.billed_credits) : null,
      created_at: session.created_at,
      updated_at: session.updated_at || null,
      completed_at: session.completed_at || null,
    },
    student,
    resume: resumeRes.data
      ? {
          id: resumeRes.data.id,
          file_name: resumeRes.data.file_name,
          segmentation_confirmed: resumeRes.data.segmentation_confirmed ?? null,
          segmentation: (resumeRes.data.segmentation as Record<string, unknown> | null) || null,
        }
      : null,
    interviewers,
    stats: {
      durationSec: computeSessionDurationSec({
        activeSeconds: session.active_seconds,
        turnSpanSec,
        msgSpanSec: msgStats.msgSpanSec,
        createdAt: session.created_at,
        updatedAt: session.updated_at,
        completedAt: session.completed_at,
        status,
      }),
      candidateTurns: msgStats.candidateTurns,
      skippedTurns: msgStats.skippedTurns,
      interviewerTurns: msgStats.interviewerTurns,
      candidateChars: msgStats.candidateChars,
      avgResponseSec,
      voiceSeconds,
      totalTokens,
      errorCount,
      inputSources,
    },
    diagnosticTags: buildDiagnosticTags({
      candidateTurns: msgStats.candidateTurns,
      errorCount,
      status,
      endedReason: session.ended_reason || null,
      hasReport: Boolean(session.report),
      overallScore,
      feedbackRealismScore: feedback ? feedback.realism_score : null,
    }),
    transcript,
    questions,
    report: (session.report as Record<string, unknown> | null) || null,
    feedback,
    usageEvents,
    dnaSnapshot: session.dna_snapshot ?? null,
    contextDigest: session.context_digest ?? null,
  };
}
