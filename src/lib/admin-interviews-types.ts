import type { AdminStudentIdentity } from '@/lib/admin-student-identity';

export type AdminInterviewOutcomeFilter =
  | 'all'
  | 'substantive'
  | 'with_report'
  | 'zero_answer'
  | 'has_errors'
  | 'has_feedback';

export type AdminInterviewDiagnosticTag =
  | 'zero_answer'
  | 'tech_error'
  | 'low_realism'
  | 'early_quit'
  | 'report_missing'
  | 'low_score'
  | 'high_score';

export interface AdminInterviewFeedbackBrief {
  id: number;
  realism_score: number;
  feedback_text: string | null;
  status: string;
  dna_source?: string | null;
  dna_version?: number | null;
  review_notes?: string | null;
  created_at: string;
}

export interface AdminInterviewSessionListItem {
  id: number;
  user_id: string;
  student: AdminStudentIdentity;
  target_company: string | null;
  job_id: number | null;
  job_title: string | null;
  interview_type: string;
  mode: string;
  total_rounds: number;
  current_round: number;
  language: string;
  evaluation_mode: string;
  practice_mode: string;
  voice_route: string | null;
  status: string;
  ended_reason: string | null;
  report_generation_status: string | null;
  overall_score: number | null;
  report_grade: string | null;
  hire_level: string | null;
  has_report: boolean;
  candidate_turns: number;
  skipped_turns: number;
  interviewer_turns: number;
  total_messages: number;
  candidate_chars: number;
  duration_sec: number;
  input_sources: string[];
  voice_seconds: number;
  error_count: number;
  error_features: string[];
  billed_minutes: number | null;
  billed_credits: number | null;
  dna_source: string | null;
  dna_version: number | null;
  feedback: AdminInterviewFeedbackBrief | null;
  diagnostic_tags: AdminInterviewDiagnosticTag[];
  created_at: string;
  updated_at: string | null;
  completed_at: string | null;
}

export interface AdminInterviewsSummary {
  totalSessions: number;
  uniqueStudents: number;
  completedSessions: number;
  inProgressSessions: number;
  reportedSessions: number;
  substantiveSessions: number;
  zeroAnswerSessions: number;
  sessionsWithTechErrors: number;
  feedbackCount: number;
  lowRealismCount: number;
  avgOverallScore: number | null;
  avgCandidateTurns: number | null;
  avgDurationSec: number | null;
  radarAverages: Array<{ dimension: string; avgScore: number; count: number }>;
  endedReasonBreakdown: Array<{ key: string; label: string; count: number }>;
  topCompanies: Array<{
    company: string;
    sessions: number;
    zeroAnswer: number;
    avgScore: number | null;
  }>;
  techErrorBreakdown: {
    asrErrors: number;
    ttsErrors: number;
    chatErrors: number;
    summaryErrors: number;
  };
}

export interface AdminInterviewTranscriptItem {
  index: number;
  role: 'interviewer' | 'candidate';
  content: string;
  round: number;
  interviewerId: number | null;
  interviewerName: string | null;
  inputSource: string | null;
  dimension: string | null;
  intentKey: string | null;
  scenarioKey: string | null;
  createdAt: string | null;
  responseLatencySec: number | null;
  skipped: boolean;
  charCount: number;
  annotations: Array<{ label: string; note: string }>;
}

export interface AdminInterviewUsageEvent {
  id: number;
  feature: string;
  provider: string | null;
  model: string | null;
  status: string;
  input_audio_seconds: number | null;
  output_audio_seconds: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  estimated_cost: number | null;
  currency: string | null;
  duration_ms: number | null;
  error_code: string | null;
  created_at: string;
}

export interface AdminInterviewQuestionItem {
  id: number;
  round_role: string | null;
  interviewer_id: number | null;
  dimension: string;
  intent_key: string;
  scenario_key: string | null;
  question_text: string;
  asked_at: string;
}

export interface AdminInterviewInterviewerInfo {
  id: number;
  name: string;
  company: string;
  region: string;
  industry: string;
  personality: string;
}

export interface AdminInterviewDetail {
  session: {
    id: number;
    user_id: string;
    target_company: string | null;
    job_id: number | null;
    job_title: string | null;
    job_description: string | null;
    interview_type: string;
    mode: string;
    total_rounds: number;
    current_round: number;
    language: string;
    evaluation_mode: string;
    practice_mode: string;
    voice_route: string | null;
    status: string;
    ended_reason: string | null;
    report_generation_status: string | null;
    overall_score: number | null;
    report_grade: string | null;
    summary: string | null;
    dna_source: string | null;
    dna_version: number | null;
    active_seconds: number | null;
    billed_minutes: number | null;
    billed_credits: number | null;
    created_at: string;
    updated_at: string | null;
    completed_at: string | null;
  };
  student: AdminStudentIdentity;
  resume: {
    id: number;
    file_name: string;
    segmentation_confirmed: boolean | null;
    segmentation: Record<string, unknown> | null;
  } | null;
  interviewers: AdminInterviewInterviewerInfo[];
  stats: {
    durationSec: number;
    candidateTurns: number;
    skippedTurns: number;
    interviewerTurns: number;
    candidateChars: number;
    avgResponseSec: number | null;
    voiceSeconds: number;
    totalTokens: number;
    errorCount: number;
    inputSources: string[];
  };
  diagnosticTags: AdminInterviewDiagnosticTag[];
  transcript: AdminInterviewTranscriptItem[];
  questions: AdminInterviewQuestionItem[];
  report: Record<string, unknown> | null;
  feedback: AdminInterviewFeedbackBrief | null;
  usageEvents: AdminInterviewUsageEvent[];
  dnaSnapshot: unknown | null;
  contextDigest: unknown | null;
}

export interface RawMessageLike {
  role?: string;
  content?: string | null;
  round?: number;
  interviewerId?: number;
  ts?: number;
}

export interface RawTurnLike {
  turn_index: number;
  round: number;
  role: string;
  content: string;
  input_source: string | null;
  interviewer_id: number | null;
  dimension: string | null;
  intent_key: string | null;
  scenario_key: string | null;
  created_at: string;
}
