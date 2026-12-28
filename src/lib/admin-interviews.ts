import { getSupabaseClient } from '@/storage/database/supabase-client';
import { studentPublicCode } from '@/lib/admin-student-identity';
import { extractJobTitleFromSessionDescription } from '@/lib/dashboard-interviews';
import {
  analyzeSessionMessages,
  buildDiagnosticTags,
  computeAdminInterviewsSummary,
  computeSessionDurationSec,
  extractHireLevel,
  extractRadarItems,
  matchesOutcomeFilter,
  type AdminInterviewFeedbackBrief,
  type AdminInterviewOutcomeFilter,
  type AdminInterviewSessionListItem,
  type AdminInterviewsSummary,
} from '@/lib/admin-interviews-core';
import {
  resolveAdminInterviewJobTitles,
  resolveAdminInterviewStudentIdentities,
} from '@/lib/admin-interviews-identities';

export { getAdminInterviewDetail } from '@/lib/admin-interviews-detail';

const MAX_SCAN_SESSIONS = 500;

interface SessionListRow {
  id: number;
  user_id: string;
  job_id: number | null;
  job_description: string | null;
  target_company: string | null;
  interview_type: string | null;
  mode: string | null;
  total_rounds: number | null;
  current_round: number | null;
  language: string | null;
  evaluation_mode: string | null;
  practice_mode: string | null;
  voice_route: string | null;
  status: string | null;
  ended_reason: string | null;
  report_generation_status: string | null;
  overall_score: number | null;
  report_grade: string | null;
  active_seconds: number | null;
  billed_minutes: number | null;
  billed_credits: number | string | null;
  dna_source: string | null;
  dna_version: number | null;
  messages: unknown;
  report: unknown;
  created_at: string;
  updated_at: string | null;
  completed_at: string | null;
}

function classifyErrorBucket(feature: string): 'asr' | 'tts' | 'chat' | 'summary' | null {
  if (feature.includes('asr')) return 'asr';
  if (feature.includes('tts')) return 'tts';
  if (feature.includes('summary')) return 'summary';
  if (feature.includes('chat')) return 'chat';
  return null;
}

export async function listAdminInterviews(options: {
  page: number;
  pageSize: number;
  search?: string | null;
  status?: string | null;
  outcome?: AdminInterviewOutcomeFilter;
  mode?: string | null;
  language?: string | null;
  userId?: string | null;
  days?: number | null;
}): Promise<{
  items: AdminInterviewSessionListItem[];
  summary: AdminInterviewsSummary;
  meta: { page: number; pageSize: number; total: number; scanned: number; truncated: boolean };
}> {
  const client = getSupabaseClient();
  let query = client
    .from('interview_sessions')
    .select(
      'id,user_id,job_id,job_description,target_company,interview_type,mode,total_rounds,current_round,language,evaluation_mode,practice_mode,voice_route,status,ended_reason,report_generation_status,overall_score,report_grade,active_seconds,billed_minutes,billed_credits,dna_source,dna_version,messages,report,created_at,updated_at,completed_at',
    )
    .order('created_at', { ascending: false })
    .limit(MAX_SCAN_SESSIONS);

  if (options.userId) query = query.eq('user_id', options.userId);
  if (options.status && options.status !== 'all') query = query.eq('status', options.status);
  if (options.mode && options.mode !== 'all') query = query.eq('mode', options.mode);
  if (options.language && options.language !== 'all') query = query.eq('language', options.language);
  if (options.days && options.days > 0) {
    query = query.gte('created_at', new Date(Date.now() - options.days * 86_400_000).toISOString());
  }

  const { data: sessionData, error: sessionErr } = await query;
  if (sessionErr) throw new Error(sessionErr.message);

  const rawRows = (sessionData || []) as SessionListRow[];
  const sessionIds = rawRows.map((r) => r.id);
  const userIds = rawRows.map((r) => r.user_id);
  const jobIds = rawRows.map((r) => r.job_id).filter((id): id is number => typeof id === 'number' && id > 0);

  const [identityMap, jobTitleMap, feedbackRes, turnsRes, usageRes] = await Promise.all([
    resolveAdminInterviewStudentIdentities(client, userIds),
    resolveAdminInterviewJobTitles(client, jobIds),
    sessionIds.length > 0
      ? client
          .from('interview_feedback')
          .select('id,session_id,realism_score,feedback_text,status,dna_source,dna_version,review_notes,created_at')
          .in('session_id', sessionIds)
      : Promise.resolve({ data: [] }),
    sessionIds.length > 0
      ? client.from('interview_turns').select('session_id,role,input_source,created_at').in('session_id', sessionIds)
      : Promise.resolve({ data: [] }),
    sessionIds.length > 0
      ? client
          .from('ai_usage_events')
          .select('interview_session_id,feature,status,input_audio_seconds,output_audio_seconds')
          .in('interview_session_id', sessionIds)
      : Promise.resolve({ data: [] }),
  ]);

  const feedbackBySession = new Map<number, AdminInterviewFeedbackBrief>();
  for (const fb of (feedbackRes.data || []) as Array<AdminInterviewFeedbackBrief & { session_id: number }>) {
    feedbackBySession.set(fb.session_id, fb);
  }

  const turnMetaBySession = new Map<number, { sources: Set<string>; minTs: number; maxTs: number }>();
  for (const t of (turnsRes.data || []) as Array<{ session_id: number; role: string; input_source: string | null; created_at: string }>) {
    const entry = turnMetaBySession.get(t.session_id) || { sources: new Set<string>(), minTs: Infinity, maxTs: -Infinity };
    if (t.role === 'candidate' && t.input_source) entry.sources.add(t.input_source);
    const ms = Date.parse(t.created_at);
    if (Number.isFinite(ms)) {
      if (ms < entry.minTs) entry.minTs = ms;
      if (ms > entry.maxTs) entry.maxTs = ms;
    }
    turnMetaBySession.set(t.session_id, entry);
  }

  const usageBySession = new Map<number, { voiceSec: number; errorCount: number; errorFeatures: Set<string> }>();
  for (const u of (usageRes.data || []) as Array<{
    interview_session_id: number;
    feature: string | null;
    status: string | null;
    input_audio_seconds: number | null;
    output_audio_seconds: number | null;
  }>) {
    const entry = usageBySession.get(u.interview_session_id) || { voiceSec: 0, errorCount: 0, errorFeatures: new Set<string>() };
    entry.voiceSec += Number(u.input_audio_seconds || 0) + Number(u.output_audio_seconds || 0);
    if (u.status === 'error') {
      entry.errorCount += 1;
      if (u.feature) entry.errorFeatures.add(u.feature);
    }
    usageBySession.set(u.interview_session_id, entry);
  }

  const radarBySession = new Map<number, Array<{ dimension: string; score: number }>>();
  const allItems: AdminInterviewSessionListItem[] = rawRows.map((row) => {
    const msgStats = analyzeSessionMessages(row.messages);
    const turnMeta = turnMetaBySession.get(row.id);
    const turnSpanSec =
      turnMeta && Number.isFinite(turnMeta.minTs) && Number.isFinite(turnMeta.maxTs) && turnMeta.maxTs > turnMeta.minTs
        ? Math.round((turnMeta.maxTs - turnMeta.minTs) / 1000)
        : 0;
    const usage = usageBySession.get(row.id);
    const feedback = feedbackBySession.get(row.id) || null;
    const hasReport = Boolean(row.report);
    const radar = hasReport ? extractRadarItems(row.report) : [];
    if (radar.length > 0) radarBySession.set(row.id, radar);

    const status = row.status || 'in_progress';
    const overallScore = typeof row.overall_score === 'number' ? row.overall_score : null;
    const errorCount = usage?.errorCount || 0;
    const student = identityMap.get(row.user_id) || {
      userId: row.user_id,
      publicCode: studentPublicCode(row.user_id),
      displayName: studentPublicCode(row.user_id),
      nameSource: 'code' as const,
    };
    const jobTitle =
      (typeof row.job_id === 'number' ? jobTitleMap.get(row.job_id) : undefined)
      || extractJobTitleFromSessionDescription(row.job_description, row.target_company)
      || null;

    return {
      id: row.id,
      user_id: row.user_id,
      student,
      target_company: row.target_company || null,
      job_id: row.job_id ?? null,
      job_title: jobTitle,
      interview_type: row.interview_type || 'mixed',
      mode: row.mode || 'single',
      total_rounds: row.total_rounds || 1,
      current_round: row.current_round || 1,
      language: row.language === 'en' ? 'en' : 'zh',
      evaluation_mode: row.evaluation_mode || 'dual',
      practice_mode: row.practice_mode || 'fresh',
      voice_route: row.voice_route || null,
      status,
      ended_reason: row.ended_reason || null,
      report_generation_status: row.report_generation_status || null,
      overall_score: overallScore,
      report_grade: row.report_grade || null,
      hire_level: hasReport ? extractHireLevel(row.report) : null,
      has_report: hasReport,
      candidate_turns: msgStats.candidateTurns,
      skipped_turns: msgStats.skippedTurns,
      interviewer_turns: msgStats.interviewerTurns,
      total_messages: msgStats.totalMessages,
      candidate_chars: msgStats.candidateChars,
      duration_sec: computeSessionDurationSec({
        activeSeconds: row.active_seconds,
        turnSpanSec,
        msgSpanSec: msgStats.msgSpanSec,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at,
        status,
      }),
      input_sources: turnMeta ? Array.from(turnMeta.sources) : [],
      voice_seconds: Math.round((usage?.voiceSec || 0) * 10) / 10,
      error_count: errorCount,
      error_features: usage ? Array.from(usage.errorFeatures) : [],
      billed_minutes: typeof row.billed_minutes === 'number' ? row.billed_minutes : null,
      billed_credits: row.billed_credits !== null && row.billed_credits !== undefined ? Number(row.billed_credits) : null,
      dna_source: row.dna_source || null,
      dna_version: typeof row.dna_version === 'number' ? row.dna_version : null,
      feedback,
      diagnostic_tags: buildDiagnosticTags({
        candidateTurns: msgStats.candidateTurns,
        errorCount,
        status,
        endedReason: row.ended_reason || null,
        hasReport,
        overallScore,
        feedbackRealismScore: feedback ? feedback.realism_score : null,
      }),
      created_at: row.created_at,
      updated_at: row.updated_at,
      completed_at: row.completed_at,
    };
  });

  const q = (options.search || '').trim().toLowerCase();
  const searchFiltered = q
    ? allItems.filter((item) => {
        if (/^\d+$/.test(q) && String(item.id) === q) return true;
        return [
          item.target_company,
          item.job_title,
          item.student.displayName,
          item.student.publicCode,
          item.student.emailHandle,
          item.student.schoolName,
          item.interview_type,
        ].some((field) => (field || '').toLowerCase().includes(q));
      })
    : allItems;

  const filteredIds = new Set(searchFiltered.map((i) => i.id));
  const errorBreakdown = { asrErrors: 0, ttsErrors: 0, chatErrors: 0, summaryErrors: 0 };
  for (const u of (usageRes.data || []) as Array<{ interview_session_id: number; feature: string | null; status: string | null }>) {
    if (u.status !== 'error' || !filteredIds.has(u.interview_session_id) || !u.feature) continue;
    const bucket = classifyErrorBucket(u.feature);
    if (bucket === 'asr') errorBreakdown.asrErrors += 1;
    else if (bucket === 'tts') errorBreakdown.ttsErrors += 1;
    else if (bucket === 'chat') errorBreakdown.chatErrors += 1;
    else if (bucket === 'summary') errorBreakdown.summaryErrors += 1;
  }

  const summary = computeAdminInterviewsSummary(searchFiltered, radarBySession, errorBreakdown);
  const outcomeFiltered = searchFiltered.filter((item) => matchesOutcomeFilter(item, options.outcome || 'all'));
  const start = (options.page - 1) * options.pageSize;

  return {
    items: outcomeFiltered.slice(start, start + options.pageSize),
    summary,
    meta: {
      page: options.page,
      pageSize: options.pageSize,
      total: outcomeFiltered.length,
      scanned: rawRows.length,
      truncated: rawRows.length >= MAX_SCAN_SESSIONS,
    },
  };
}
