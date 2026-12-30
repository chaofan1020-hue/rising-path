import { NextRequest } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { createTextProviderClient } from '@/lib/ai/text-provider';
import { consumeTrackedTextStream } from '@/lib/ai-usage';
import { betaEntitlementResponse } from '@/lib/beta-entitlements';
import { creditResponse } from '@/lib/credits';
import {
  assertCanStartInterview,
  recordInterviewActivityAndEnsureHold,
  settleInterviewSessionBilling,
  settleOpenInterviewsForUser,
  startInterviewBillingHold,
} from '@/lib/interview-billing';
import { buildDNABlock, type CompanyDNA } from '@/lib/company-dna';
import { getCompanyDNA } from '@/lib/company-dna-service';
import { buildSegmentBlock, type UserSegmentation } from '@/lib/user-segmentation';
import { buildRegionBlock } from '@/lib/region-dna';
import { pickLocale, resolveRequestLocale, toVoiceLanguage } from '@/lib/request-locale';
import { requireConfirmedResume } from '@/lib/resume-access';
import {
  buildQuestionHistoryNote,
  createInterviewSessionSeed,
  getRecentInterviewOpenings,
  getRecentInterviewQuestions,
  hashInterviewQuestion,
  hashInterviewSnapshot,
  classifyInterviewQuestion,
  type PracticeMode,
} from '@/lib/interview-question-history';

// 分层标尺块：候选人分层（评估标尺）+ 目标地区招聘逻辑（地区为分层第一权重）
function buildSegmentationBlock(seg: UserSegmentation | null | undefined, language: string): string {
  if (!seg) return '';
  const lang = language === 'en' ? 'en' as const : 'zh' as const;
  const parts = [buildSegmentBlock(seg, lang)];
  const region = seg.regions?.[0];
  if (region) parts.push(buildRegionBlock(region, lang));
  return parts.join('\n\n');
}
import {
  INTERVIEWERS,
  selectRoundInterviewers,
  selectScriptInterviewers,
  getPersona,
  assignToCompany,
  ARCHETYPE_PARAMS,
  ROUND_ROLE_INFO,
  ROLE_TITLES,
  GAUNTLET_SCRIPTS,
  ROUND_QUESTION_QUOTA,
  ROUND_TIME_LIMIT,
  resolveEffectiveInterviewerVoiceStyle,
  type Interviewer,
  type RoundRole,
} from '@/lib/interviewers';
import { getInterviewerVoiceConfig, type VoiceLanguage } from '@/lib/voice-config';
import {
  resolveInterviewCompanyContext,
  type InterviewVoiceStyle,
} from '@/lib/interview-company-context';
import {
  buildPersonalizedOpening,
  extractRecentInterviewerOpeners,
} from '@/lib/interview-voice-catalog';
import {
  buildInterviewSystemPrompt,
  buildOpeningConversationMessages,
} from '@/lib/interview-dialogue-prompt';
import { ensureRuntimeVoiceCatalogLoaded } from '@/lib/interview-voice-store';
import {
  advanceInterviewFactLedger,
  buildInterviewContextDigest,
  buildInterviewMemoryPrompt,
  emptyInterviewFactLedger,
  parseInterviewContextDigest,
  parseInterviewFactLedger,
} from '@/lib/interview-context-memory';
import { interviewChatRequestSchema } from '@/lib/interview-chat-validation';
import {
  closeSseController,
  enqueueSseEvent,
  resolveCandidateTurnInputSource,
  type SseStreamState,
} from '@/lib/interview-contracts';
import { targetRegionPostgrestClauses } from '@/lib/job-region-scope';
import {
  buildInterviewTurnPlanPrompt,
  createInterviewTurnPlan,
  verifyInterviewTurnPlan,
} from '@/lib/interview-turn-plan';
import { getAppendedInterviewTurns } from '@/lib/interview-turn-commit';
import {
  buildInterviewRoundClosing,
  countRoundProgress,
  decideInterviewTurnAction,
  isSkippedCandidateMessage,
} from '@/lib/interview-round-flow';
import { shouldEndInterviewEarly } from '@/lib/interview-answer-quality';
import { sanitizeRecognizedTranscript } from '@/lib/interview-transcript';

import { jobReadTable } from '@/lib/job-read-source';
interface ChatMessage {
  role: 'interviewer' | 'candidate';
  content: string;
  questionHash?: string;
  round?: number;
  interviewerId?: number;
  ts?: number; // 消息时间戳（毫秒），用于统计反应速度
}

const SINGLE_ROUND_QUESTION_QUOTA = 5;
const COMPANY_DNA_LOOKUP_TIMEOUT_MS = 650;
const RECENT_OPENINGS_LOOKUP_TIMEOUT_MS = 400;
const INTERVIEW_HISTORY_MESSAGE_MAX_CHARS = 900;
const INTERVIEW_HISTORY_MESSAGE_COUNT = 18;
const SINGLE_ROUND_TIME_LIMIT_MINUTES = 12;
const MAX_CLIENT_PAUSED_GRACE_MS = 30 * 60_000;

function classifyInterviewStreamError(error: unknown): { code: string; retryable: boolean } {
  const message = error instanceof Error ? error.message : String(error || '');
  const lower = message.toLowerCase();
  if (/timeout|timed out|etimedout|deadline/.test(lower)) return { code: 'PROVIDER_TIMEOUT', retryable: true };
  if (/credit|积分|entitlement|quota|余额/.test(lower)) return { code: 'CREDITS_UNAVAILABLE', retryable: false };
  if (/conflict|revision|占位|claim|in flight|处理中/.test(lower)) return { code: 'REQUEST_CONFLICT', retryable: true };
  if (/commit|保存面试消息|interview session conflict|transcript/.test(lower)) return { code: 'COMMIT_FAILED', retryable: true };
  return { code: 'INTERVIEW_STREAM_FAILED', retryable: true };
}

function hasServerRoundTimedOut(roundStartedAt: unknown, role: RoundRole | null, pausedMs = 0): boolean {
  const startedAt = typeof roundStartedAt === 'string' ? Date.parse(roundStartedAt) : Number.NaN;
  if (!Number.isFinite(startedAt)) return false;
  const minutes = role ? ROUND_TIME_LIMIT[role] : SINGLE_ROUND_TIME_LIMIT_MINUTES;
  const boundedPause = Number.isFinite(pausedMs)
    ? Math.max(0, Math.min(MAX_CLIENT_PAUSED_GRACE_MS, Math.floor(pausedMs)))
    : 0;
  return Date.now() - boundedPause >= startedAt + minutes * 60_000;
}

function boundInterviewPromptText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const headLength = Math.floor(maxChars * 0.8);
  const tailLength = Math.max(0, maxChars - headLength);
  return `${value.slice(0, headLength)}\n[...context truncated for latency...]\n${value.slice(-tailLength)}`;
}

function sendSseEvent(
  controller: ReadableStreamDefaultController<Uint8Array>,
  encoder: TextEncoder,
  type: string,
  payload: Record<string, unknown>,
  context: { requestId?: string; revision?: number } = {},
  state?: SseStreamState,
) {
  return enqueueSseEvent(controller, encoder, type, payload, context, state);
}

async function getExistingCompanyDNA(
  company: string,
  headers: Headers,
  usageContext: Parameters<typeof getCompanyDNA>[2] = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), COMPANY_DNA_LOOKUP_TIMEOUT_MS);
  });
  try {
    // A missing company profile must not delay the interview opening or
    // trigger an unbudgeted model call. Existing DNA is optional context.
    return await Promise.race([
      getCompanyDNA(company, headers, usageContext, { allowGeneration: false }),
      timeout,
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Historical providers may still emit an obsolete uppercase protocol marker.
// It is never shown to the candidate and, crucially, never changes server state.
function splitProtocolSafe(pending: string): [string, string] {
  const stripped = pending.replace(/\[([A-Z_]{2,})\]/g, '');
  const idx = stripped.lastIndexOf('[');
  if (idx === -1) return [stripped, ''];
  const tail = stripped.slice(idx);
  if (/^\[[A-Z_]*$/.test(tail)) return [stripped.slice(0, idx), tail];
  return [stripped, ''];
}

function cleanProtocolTail(pending: string): string {
  return pending.replace(/\[[A-Z_]*$/, '').trimEnd();
}

async function getRecentOpeningsBounded(
  client: Parameters<typeof getRecentInterviewOpenings>[0],
  userId: string,
): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => resolve([]), RECENT_OPENINGS_LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      getRecentInterviewOpenings(client, userId, 5),
      timeout,
    ]);
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function inferInterviewType(jd: string): string {
  const text = jd.toLowerCase();
  if (/(consulting|case study|case interview|strategy|business analysis|咨询|案例分析|案例面试|战略|商业分析|management consulting)/.test(text)) {
    return 'case';
  }
  if (/(engineer|software|developer|data|infrastructure|algorithm|python|java|sql|cloud|前端|后端|工程师|开发|算法|数据|技术|架构)/.test(text)) {
    return 'technical';
  }
  if (/(leadership|communication|teamwork|collaboration|领导力|沟通|团队|协作)/.test(text)) {
    return 'behavioral';
  }
  return 'mixed';
}

function interviewerPayload(
  interviewer: Interviewer,
  round: number,
  totalRounds: number,
  role: RoundRole | null,
  language: VoiceLanguage,
  sessionInterviewers?: Interviewer[],
  companyVoice?: Parameters<typeof getInterviewerVoiceConfig>[3],
  sessionSeed?: string | null,
) {
  const persona = getPersona(interviewer.id);
  const archetype = ARCHETYPE_PARAMS[persona.archetype];
  const voiceConfig = getInterviewerVoiceConfig(interviewer, language, sessionInterviewers, companyVoice, sessionSeed);
  return {
    language,
    round,
    totalRounds,
    roundRole: role,
    roundRoleLabel: role ? { zh: ROUND_ROLE_INFO[role].labelZh, en: ROUND_ROLE_INFO[role].labelEn } : null,
    // 本轮倒计时（分钟）：按角色差异化——深挖面与单面给足时间，初筛/终面紧凑自然
    timeLimit: role ? ROUND_TIME_LIMIT[role] : SINGLE_ROUND_TIME_LIMIT_MINUTES,
    interviewer: {
      id: interviewer.id,
      name: interviewer.name,
      company: interviewer.company,
      title: role ? { zh: ROLE_TITLES[role].zh, en: ROLE_TITLES[role].en } : null,
      personality: interviewer.personality,
      gender: interviewer.gender,
      voice: voiceConfig.voice,
      voiceSpeaker: voiceConfig.voice,
      speechRate: voiceConfig.speechRate,
      loudnessRate: voiceConfig.loudnessRate,
      pitch: voiceConfig.pitch,
      pauseMs: voiceConfig.pauseMs,
      voiceStyle: voiceConfig.voiceStyle,
      voiceSource: voiceConfig.voiceSource,
      archetype: persona.archetype,
      archetypeLabel: { zh: archetype.labelZh, en: archetype.labelEn },
    },
  };
}

// Graceful fallback opening used only if the live LLM opening stream fails or returns empty.
function buildFastOpening(
  language: VoiceLanguage,
  interviewer: Interviewer,
  jobTitle: string,
  voiceStyle: InterviewVoiceStyle = 'balanced',
  sessionSeed = '',
  digest?: ReturnType<typeof buildInterviewContextDigest> | null,
  interviewType?: string | null,
): string {
  return buildPersonalizedOpening({
    language,
    interviewer,
    jobTitle,
    voiceStyle,
    interviewType,
    digest,
    sessionSeed,
  });
}

export async function POST(request: NextRequest) {
  let uiLocale = resolveRequestLocale(request);
  try {
    const requestStartedAt = Date.now();
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, uiLocale);
    const client = auth.client;
    const rateLimit = await consumeAuthRateLimit(`interview-chat:user:${auth.user.id}`, 30, 300, 900);
    if (!rateLimit.allowed) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Too many interview requests. Please try again later.',
          'zh-TW': '面試請求過於頻繁，請稍後再試',
          'zh-CN': '面试请求过于频繁，请稍后再试',
        }),
      }), {
        status: 429,
        headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) },
      });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Request body must be valid JSON',
          'zh-TW': '請求內容必須是有效 JSON',
          'zh-CN': '请求体必须是有效 JSON',
        }),
      }), { status: 400 });
    }
    if (rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)) {
      uiLocale = resolveRequestLocale(request, (rawBody as Record<string, unknown>).locale);
    }
    const parsedBody = interviewChatRequestSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Invalid interview request parameters',
          'zh-TW': '面試請求參數無效',
          'zh-CN': '面试请求参数无效',
        }),
      }), { status: 400 });
    }
    const body = parsedBody.data;
    uiLocale = resolveRequestLocale(request, body.locale);
    await ensureRuntimeVoiceCatalogLoaded();
    const {
      sessionId,
      interviewType: requestedInterviewType,
      jobDescription,
      jobId,
      resumeId,
      optimizationId,
      answer,
      language: requestedLanguage,
      mode = 'single',
      totalRounds = 1,
      targetCompany,
      timeout = false,
      skipQuestion = false,
      endInterview = false,
      practiceMode = 'fresh',
      switchNext = false,
      pausedMs = 0,
      clientRequestId,
      revision: requestedRevision,
      inputSource = 'system',
      evaluationMode = 'dual',
      turnPlan: clientTurnPlan,
      turnPlanToken,
    } = body;

    const resolvedPracticeMode: PracticeMode = practiceMode;

    const isGauntlet = mode === 'gauntlet' && totalRounds > 1;

    if (!sessionId) {
      if (inputSource !== 'system') {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Interview opening must be initiated by the system',
            'zh-TW': '開場只能由系統發起',
            'zh-CN': '开场只能由系统发起',
          }),
        }), { status: 400 });
      }
      // ===== 开始新面试 =====
      if (!jobId) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Please select a job from the catalog before starting the interview',
            'zh-TW': '請選擇公司目錄中的職位後再開始面試',
            'zh-CN': '请选择公司目录中的岗位后再开始面试',
          }),
          code: 'JOB_REQUIRED',
        }), { status: 400 });
      }

      if (!resumeId) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Please select a resume with a confirmed career profile first',
            'zh-TW': '請先選擇已確認求職畫像的履歷',
            'zh-CN': '请先选择已确认求职画像的简历',
          }),
        }), { status: 409 });
      }

      const openRateLimit = await consumeAuthRateLimit(`interview-open:user:${auth.user.id}`, 8, 600, 900);
      if (!openRateLimit.allowed) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Too many new interview sessions started. Please try again later.',
            'zh-TW': '開啟新面試過於頻繁，請稍後再試',
            'zh-CN': '开启新面试过于频繁，请稍后再试',
          }),
        }), {
          status: 429,
          headers: { 'Retry-After': String(Math.max(openRateLimit.retryAfterSeconds, 60)) },
        });
      }

      // Close and settle any abandoned in-progress session owned by this user
      // BEFORE checking balance or starting a new session.
      await settleOpenInterviewsForUser(auth.user.id);

      // Resume ownership and the catalog job are independent reads. Keeping
      // them serial made every opening wait for two database round trips before
      // it could create a session or warm the realtime sockets.
      const resumeAccessPromise = requireConfirmedResume(client, resumeId, auth.user.id, uiLocale);
      const optimizationPromise = optimizationId
        ? client
            .from('resume_optimizations')
            .select('id, resume_id, job_id, target_company, target_position, reviewed_content, optimized_content, edited_content')
            .eq('id', optimizationId)
            .eq('user_id', auth.user.id)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null });
      const jobPromise = client
        .from(jobReadTable())
        .select('id, title, company, description, requirements, region, direction')
        .eq('id', jobId)
        .eq('is_active', true)
        .or(targetRegionPostgrestClauses().join(','))
        .single();
      const [resumeAccess, { data: optimizationRecord, error: optimizationError }, { data: job, error: jobError }, interviewPrecheck] = await Promise.all([
        resumeAccessPromise,
        optimizationPromise,
        jobPromise,
        assertCanStartInterview(auth.user.id),
      ]);
      if (!resumeAccess.ok) {
        return new Response(JSON.stringify({ error: resumeAccess.error }), { status: resumeAccess.status });
      }
      const confirmedResume = resumeAccess.resume;
      const confirmedResumeId = confirmedResume.id;
      const confirmedProfileVersion = Number(confirmedResume.profile_version);
      if (optimizationId) {
        if (optimizationError || !optimizationRecord) {
          return new Response(JSON.stringify({
            error: pickLocale(uiLocale, {
              en: 'Selected ATS-optimized resume version not found or access denied',
              'zh-TW': '所選 ATS 優化履歷版本不存在或無權存取',
              'zh-CN': '所选 ATS 优化简历版本不存在或无权访问',
            }),
          }), { status: 404 });
        }
        if (Number(optimizationRecord.resume_id) !== confirmedResumeId) {
          return new Response(JSON.stringify({
            error: pickLocale(uiLocale, {
              en: 'Selected ATS optimization does not belong to the chosen resume',
              'zh-TW': '所選 ATS 優化版本與目前履歷不匹配，請重新選擇',
              'zh-CN': '所选 ATS 优化版本与当前简历不匹配，请重新选择',
            }),
          }), { status: 409 });
        }
      }
      const language: VoiceLanguage = requestedLanguage ?? toVoiceLanguage(uiLocale);
      let jdText = '';
      let selectedJobId: number | null = null;
      let jobCompany = '';
      let resolvedJob = job;
      let resolvedJobError = jobError;
      // A user's saved vacancy may remain useful even when the public picker
      // has moved it outside the default market filter. Keep the normal public
      // region guard, but allow an active vacancy only when this user owns the
      // corresponding favorite record.
      if ((!resolvedJob || resolvedJobError) && jobId) {
        const [{ data: favoriteJob }] = await Promise.all([
          client
            .from('favorites')
            .select('job_id, jobs:jobs_v3!inner(id, title, company, description, requirements, region, direction, is_active, is_closed)')
            .eq('user_id', auth.user.id)
            .eq('job_id', jobId)
            .eq('jobs.is_active', true)
            .eq('jobs.is_closed', false)
            .maybeSingle(),
        ]);
        const candidate = favoriteJob?.jobs;
        if (candidate) {
          resolvedJob = Array.isArray(candidate) ? candidate[0] : candidate;
          resolvedJobError = null;
        }
      }
      if (resolvedJobError || !resolvedJob || !resolvedJob.company?.trim()) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'The selected job is closed, expired, or unavailable in your region. Please choose another role.',
            'zh-TW': '所選職位已下線、已過期或不屬於目前地區，請重新選擇職位',
            'zh-CN': '所选岗位已下线、已过期或不属于当前地区，请重新选择岗位',
          }),
          code: 'JOB_NOT_AVAILABLE',
        }), { status: 409 });
      }
      selectedJobId = resolvedJob.id;
      jobCompany = resolvedJob.company.trim();

      // 目标公司：本场所有面试官均来自该公司（画像库仅提供性格参考）
      // A catalog job is the source of truth. Never let a parallel client
      // targetCompany value change the company attached to that job.
      const company = jobCompany;

      const [dnaResult, recentOpenings] = await Promise.all([
        getExistingCompanyDNA(company, request.headers, { userId: auth.user.id }),
        getRecentOpeningsBounded(client, auth.user.id),
      ]);
      const companyContext = resolveInterviewCompanyContext({
        company,
        region: resolvedJob.region,
        jobTitle: resolvedJob.title,
        jobDirection: resolvedJob.direction,
        jobDescription: `${resolvedJob.description || ''}\n${resolvedJob.requirements || ''}`,
        dna: dnaResult?.dna ?? null,
      });
      jdText = `${resolvedJob.company} - ${resolvedJob.title}\n\n${language === 'en' ? 'Job Description' : '岗位描述'}:\n${resolvedJob.description || ''}\n\n${language === 'en' ? 'Requirements' : '岗位要求'}:\n${resolvedJob.requirements || ''}`;
      const interviewType = String(requestedInterviewType || inferInterviewType(jdText));

      let resumeSegmentation: UserSegmentation | null = null;
      {
        resumeSegmentation = (confirmedResume.segmentation as UserSegmentation | null) ?? null;
      }

      // 闯关模式：按剧本角色抽取 N 位面试官；单面模式：随机 1 位
      // 抽出的性格画像全部分配到目标公司（同一场面试所有面试官来自同一家公司）
      const rounds = isGauntlet ? totalRounds : 1;
      const interviewers = (isGauntlet ? selectScriptInterviewers(rounds) : selectRoundInterviewers(rounds))
        .map((it) => assignToCompany(it, company));
      const firstInterviewer = interviewers[0];
      const script = isGauntlet ? GAUNTLET_SCRIPTS[rounds] ?? null : null;
      const firstRole: RoundRole | null = script ? script[0] : null;

      const optimizedResumePayload = optimizationRecord
        ? (optimizationRecord.reviewed_content ?? optimizationRecord.optimized_content ?? null)
        : null;
      const optimizedResumeText = optimizationRecord && typeof optimizationRecord.edited_content === 'string' && optimizationRecord.edited_content.trim()
        ? optimizationRecord.edited_content
        : null;
      const contextDigest = buildInterviewContextDigest({
        language,
        company,
        title: resolvedJob.title,
        direction: resolvedJob.direction,
        jobDescription: resolvedJob.description,
        jobRequirements: resolvedJob.requirements,
        dna: dnaResult?.dna ?? null,
        profile: confirmedResume.profile,
        optimizedResume: optimizedResumePayload,
        resumeSource: optimizationRecord
          ? {
              kind: 'ats_optimized',
              optimizationId: Number(optimizationRecord.id),
              targetCompany: typeof optimizationRecord.target_company === 'string' ? optimizationRecord.target_company : undefined,
              targetPosition: typeof optimizationRecord.target_position === 'string' ? optimizationRecord.target_position : undefined,
            }
          : { kind: 'original' },
        segmentation: resumeSegmentation,
        resumeText: optimizedResumeText || (typeof confirmedResume.parsed_content === 'string' ? confirmedResume.parsed_content : null),
      });
      const openingLedger = emptyInterviewFactLedger();
      const dnaSnapshot = dnaResult?.dna ?? null;
      const sessionSeed = createInterviewSessionSeed();

      const { data: session, error: insertError } = await client
        .from('interview_sessions')
        .insert({
          user_id: auth.user.id,
          interview_type: interviewType,
          job_description: jdText,
          job_id: selectedJobId,
          target_company: company,
          round_started_at: new Date().toISOString(),
          messages: [],
          mode: isGauntlet ? 'gauntlet' : 'single',
          total_rounds: rounds,
          current_round: 1,
          interviewer_ids: interviewers.map((i) => i.id),
          resume_id: confirmedResumeId,
          resume_profile_version: confirmedProfileVersion,
          dna_snapshot: dnaSnapshot,
          dna_source: dnaResult?.source ?? null,
          dna_version: dnaResult?.version ?? null,
          dna_hash: dnaSnapshot ? hashInterviewSnapshot(dnaSnapshot) : null,
          question_strategy_version: 1,
          session_seed: sessionSeed,
          practice_mode: resolvedPracticeMode,
          language,
          evaluation_mode: evaluationMode,
          revision: 0,
          state_version: 1,
          context_digest: contextDigest,
          facts_ledger: openingLedger,
          context_memory_version: 1,
          // All sessions route to ByteDance Doubao Speech; keep legacy
          // check-constrained voice_route null for DB compatibility.
          voice_route: null,
        })
        .select('id')
        .single();

      if (insertError || !session) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Failed to create interview session',
            'zh-TW': '建立面試工作階段失敗',
            'zh-CN': '创建面试会话失败',
          }),
        }), { status: 500 });
      }

      const currentSessionId = session.id;
      try {
        await startInterviewBillingHold({
          userId: auth.user.id,
          sessionId: currentSessionId,
          targetCompany: company,
          initialMinutes: interviewPrecheck.initialHoldMinutes,
        });
      } catch (holdError) {
        await client
          .from('interview_sessions')
          .update({
            status: 'completed',
            ended_reason: 'error',
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', currentSessionId)
          .eq('user_id', auth.user.id);
        throw holdError;
      }
      const encoder = new TextEncoder();
      let fullContent = '';
      const openingVoiceStyle = resolveEffectiveInterviewerVoiceStyle(
        firstInterviewer,
        { style: companyContext.voiceStyle, source: companyContext.voiceSource },
        firstRole,
      );
      const openingMemoryBlock = buildInterviewMemoryPrompt({
        digest: contextDigest,
        ledger: openingLedger,
      });
      const openingPlan = buildOpeningConversationMessages({
        interviewType,
        jobDescription: jdText,
        jobTitle: resolvedJob.title || '',
        language,
        interviewer: firstInterviewer,
        roundRole: firstRole,
        isLastRound: rounds <= 1,
        memoryBlock: openingMemoryBlock,
        voiceStyle: openingVoiceStyle,
        sessionSeed,
        hasResumeEvidence: contextDigest.candidate.evidence.length > 0,
        recentOpenings,
      });
      const fallbackOpening = buildFastOpening(
        language,
        firstInterviewer,
        resolvedJob.title || '',
        openingVoiceStyle,
        sessionSeed,
        contextDigest,
        firstRole ? (firstRole === 'screener' ? 'hr' : firstRole === 'cross' ? 'behavioral' : 'mixed') : interviewType,
      );

      const openingPreflightMs = Date.now() - requestStartedAt;
      const openingStreamState: SseStreamState = { closed: false };
      const openingLlmClient = createTextProviderClient({ requestHeaders: request.headers });
      const readableStream = new ReadableStream({
        cancel() {
          openingStreamState.closed = true;
        },
        async start(controller) {
          try {
            sendSseEvent(controller, encoder, 'session.ready', { sessionId: currentSessionId, language }, { revision: 0 }, openingStreamState);
            sendSseEvent(
              controller,
              encoder,
              'turn.started',
              {
                roundStart: true,
                ...interviewerPayload(
                  firstInterviewer,
                  1,
                  rounds,
                  firstRole,
                  language,
                  interviewers,
                  { style: openingVoiceStyle, source: companyContext.voiceSource },
                  sessionSeed,
                ),
              },
              { revision: 0 },
              openingStreamState,
            );

            let openingTiming = { ttfbMs: 0, totalMs: 0 };
            try {
              let pendingTail = '';
              const generation = await consumeTrackedTextStream(
                openingLlmClient,
                openingPlan.messages,
                { temperature: 0.86, thinking: 'disabled' },
                {
                  userId: auth.user.id,
                  feature: 'interview_chat',
                  resumeId: confirmedResumeId,
                  interviewSessionId: currentSessionId,
                  phase: 'opening',
                  metadata: {
                    mode: isGauntlet ? 'gauntlet' : 'single',
                    round: 1,
                    opening_strategy: openingPlan.strategy.id,
                    voice_style: openingVoiceStyle,
                  },
                },
                (text) => {
                  pendingTail += text;
                  const [emit, rest] = splitProtocolSafe(pendingTail);
                  pendingTail = rest;
                  if (emit) {
                    fullContent += emit;
                    sendSseEvent(controller, encoder, 'interviewer.delta', { content: emit }, { revision: 0 }, openingStreamState);
                  }
                },
              );
              openingTiming = { ttfbMs: generation.ttfbMs ?? 0, totalMs: generation.totalMs };
              const tailText = cleanProtocolTail(pendingTail);
              if (tailText) {
                fullContent += tailText;
                sendSseEvent(controller, encoder, 'interviewer.delta', { content: tailText }, { revision: 0 }, openingStreamState);
              }
            } catch (openingLlmError) {
              console.warn('[InterviewOpeningFallback]', openingLlmError instanceof Error ? openingLlmError.message : String(openingLlmError));
            }

            if (!fullContent.trim()) {
              fullContent = fallbackOpening;
              sendSseEvent(controller, encoder, 'interviewer.delta', { content: fullContent }, { revision: 0 }, openingStreamState);
            }

            const newMessages: ChatMessage[] = [
              {
                role: 'interviewer',
                content: fullContent,
                questionHash: hashInterviewQuestion(fullContent),
                round: 1,
                interviewerId: firstInterviewer.id,
                ts: Date.now(),
              },
            ];
            const openingClassification = classifyInterviewQuestion(fullContent);
            const openingQuestionHash = hashInterviewQuestion(fullContent);
            const nextOpeningLedger = advanceInterviewFactLedger(openingLedger, {}, {
              question: fullContent,
              intentKey: openingClassification.intentKey,
              dimension: openingClassification.dimension,
              threadAction: 'opening',
              depth: 1,
              anchorSummary: openingPlan.strategy.id,
            });
            const { data: openingRevision, error: openingCommitError } = await client.rpc('commit_interview_turn', {
              p_session_id: currentSessionId,
              p_expected_revision: 0,
              p_request_id: null,
              p_messages: newMessages,
              p_current_round: 1,
              p_status: 'in_progress',
              p_ended_reason: null,
              p_turns: [{
                turn_index: 0,
                round: 1,
                role: 'interviewer',
                content: fullContent,
                client_request_id: null,
                input_source: 'system',
                interviewer_id: firstInterviewer.id,
                question_hash: openingQuestionHash,
              }],
              p_questions: [{
                turn_index: 0,
                company_name: company,
                job_id: selectedJobId,
                interview_type: interviewType,
                round_role: firstRole,
                interviewer_id: firstInterviewer.id,
                dimension: openingClassification.dimension,
                intent_key: openingClassification.intentKey,
                scenario_key: openingClassification.scenarioKey,
                question_text: fullContent,
                question_hash: openingQuestionHash,
                dna_version: dnaResult?.version ?? null,
                practice_mode: resolvedPracticeMode,
              }],
              p_context_digest: contextDigest,
              p_facts_ledger: nextOpeningLedger,
            });
            if (openingCommitError || typeof openingRevision !== 'number') {
              throw new Error(`保存面试开场失败: ${openingCommitError?.message || '未返回版本'}`);
            }
            const { error: openingRoundStartError } = await client
              .from('interview_sessions')
              .update({ round_started_at: new Date().toISOString() })
              .eq('id', currentSessionId)
              .eq('revision', openingRevision)
              .eq('status', 'in_progress');
            if (openingRoundStartError) {
              console.error('Failed to record opening interview round start:', openingRoundStartError.message);
            }

            sendSseEvent(
              controller,
              encoder,
              'turn.completed',
              { done: true, timing: { preflightMs: openingPreflightMs, ...openingTiming } },
              { revision: openingRevision },
              openingStreamState,
            );
            closeSseController(controller, openingStreamState);
          } catch (error) {
            const failure = classifyInterviewStreamError(error);
            console.error('[InterviewStreamError]', JSON.stringify({
              phase: 'opening',
              sessionId: currentSessionId,
              requestId: null,
              revision: 0,
              code: failure.code,
              retryable: failure.retryable,
              message: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240),
            }));
            // A failed opening must not leave an empty in-progress session that
            // could authorize realtime tickets or appear in interview history.
            await client
              .from('interview_sessions')
              .update({
                status: 'completed',
                ended_reason: 'error',
                completed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq('id', currentSessionId)
              .eq('user_id', auth.user.id)
              .eq('revision', 0);
            await settleInterviewSessionBilling({
              sessionId: currentSessionId,
              userId: auth.user.id,
              reasonTag: 'opening_error',
            });
            sendSseEvent(controller, encoder, 'error', {
              error: pickLocale(uiLocale, {
                en: 'Interview generation failed. Please try again.',
                'zh-TW': '面試產生失敗，請重試',
                'zh-CN': '面试生成失败，请重试',
              }),
              code: failure.code,
              retryable: failure.retryable,
            }, {}, openingStreamState);
            closeSseController(controller, openingStreamState);
          }
        },
      });

      return new Response(readableStream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
          'Connection': 'keep-alive',
        },
      });
    }

    // ===== 继续面试 =====
    const { data: session, error: sessionError } = await client
      .from('interview_sessions')
      .select('*')
      .eq('id', sessionId)
      .eq('user_id', auth.user.id)
      .single();

    if (sessionError || !session) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Interview session not found',
          'zh-TW': '面試工作階段不存在',
          'zh-CN': '面试会话不存在',
        }),
      }), { status: 404 });
    }

    if (session.status !== 'in_progress') {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Interview has already ended',
          'zh-TW': '面試已結束',
          'zh-CN': '面试已结束',
        }),
      }), { status: 400 });
    }
    if (!clientRequestId) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Missing request idempotency key',
          'zh-TW': '缺少請求冪等鍵',
          'zh-CN': '缺少请求幂等键',
        }),
      }), { status: 400 });
    }

    await recordInterviewActivityAndEnsureHold({
      sessionId,
      userId: auth.user.id,
      enforceBalance: !(endInterview === true && !switchNext),
    });

    // A retry of the same client request must not invoke the provider again.
    // The last request id is intentionally kept on the session as a fast path;
    // the full turn history remains the durable audit trail.
    let replayTurn: { content: string } | null = null;
    if (clientRequestId) {
      const { data: existingCandidate } = await client
        .from('interview_turns')
        .select('turn_index')
        .eq('session_id', sessionId)
        .eq('client_request_id', clientRequestId)
        .eq('role', 'candidate')
        .maybeSingle();
      if (existingCandidate) {
        const existingMessages = (session.messages as ChatMessage[]) || [];
        const matchingInterviewer = existingMessages[existingCandidate.turn_index + 1];
        replayTurn = matchingInterviewer?.role === 'interviewer' ? { content: matchingInterviewer.content } : null;
      }
    }
    if (replayTurn || (clientRequestId && session.last_request_id === clientRequestId)) {
      const lastInterviewer = replayTurn || { content: [...((session.messages as ChatMessage[]) || [])].reverse().find((message) => message.role === 'interviewer')?.content || '' };
      const replayContent = lastInterviewer.content || '';
      const replayRevision = Number(session.revision || 0);
      const replayStreamState: SseStreamState = { closed: false };
      const replay = new ReadableStream({
        cancel() {
          replayStreamState.closed = true;
        },
        start(controller) {
          const encoder = new TextEncoder();
          if (replayContent) {
            sendSseEvent(
              controller,
              encoder,
              'interviewer.delta',
              { content: replayContent, replay: true },
              { requestId: clientRequestId, revision: replayRevision },
              replayStreamState,
            );
          }
          sendSseEvent(
            controller,
            encoder,
            'turn.completed',
            { replay: true, content: replayContent, done: true },
            { requestId: clientRequestId, revision: replayRevision },
            replayStreamState,
          );
          if (session.status === 'completed') {
            sendSseEvent(
              controller,
              encoder,
              'session.completed',
              { endedReason: session.ended_reason || 'round_end', replay: true, round: session.current_round || 1 },
              { requestId: clientRequestId, revision: replayRevision },
              replayStreamState,
            );
          }
          closeSseController(controller, replayStreamState);
        },
      });
      return new Response(replay, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
          Connection: 'keep-alive',
        },
      });
    }
    const currentRevision = Number(session.revision || 0);
    if (requestedRevision !== undefined && requestedRevision !== currentRevision) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Interview state has changed. Please refresh and try again.',
          'zh-TW': '面試狀態已更新，請重新整理後重試',
          'zh-CN': '面试状态已更新，请刷新后重试',
        }),
        code: 'REVISION_CONFLICT',
        revision: currentRevision,
      }), { status: 409 });
    }

    const { data: claimResult, error: claimError } = await client.rpc('claim_interview_request', {
      p_session_id: sessionId,
      p_request_id: clientRequestId,
      p_revision: currentRevision,
    });
    if (claimError) throw new Error(`面试请求占位失败: ${claimError.message}`);
    console.info('[InterviewRequest]', JSON.stringify({
      phase: 'claimed',
      sessionId,
      requestId: clientRequestId,
      revision: currentRevision,
      inputSource,
      elapsedMs: Date.now() - requestStartedAt,
    }));
    if (claimResult === 'busy') {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'The previous interview turn is still processing. Please wait a moment and try again.',
          'zh-TW': '面試正在處理上一條請求，請稍後重試',
          'zh-CN': '面试正在处理上一条请求，请稍后重试',
        }),
        code: 'REQUEST_IN_FLIGHT',
        revision: currentRevision,
      }), { status: 409 });
    }
    if (claimResult === 'conflict') {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'Interview state has changed. Please refresh and try again.',
          'zh-TW': '面試狀態已更新，請重新整理後重試',
          'zh-CN': '面试状态已更新，请刷新后重试',
        }),
        code: 'REVISION_CONFLICT',
        revision: currentRevision,
      }), { status: 409 });
    }

    const messages: ChatMessage[] = (session.messages as ChatMessage[]) || [];
    // `messages` is appended in memory below. Retain the persisted length
    // before doing so; the RPC requires every newly appended transcript item
    // (candidate answer and interviewer response) to have a matching turn.
    const persistedMessageCount = messages.length;
    // A session keeps the language established when it opened.
    const language: VoiceLanguage = session.language === 'en'
      ? 'en'
      : session.language === 'zh'
        ? 'zh'
        : toVoiceLanguage(uiLocale);
    const sessionMode = session.mode || 'single';
    const rounds: number = session.total_rounds || 1;
    const interviewerIds: number[] = (session.interviewer_ids as number[]) || [];
    const currentRound: number = session.current_round || 1;
    const sessionCompany: string = session.target_company || '';
    const sessionPracticeMode: PracticeMode =
      session.practice_mode === 'targeted' || session.practice_mode === 'review'
        ? session.practice_mode
        : 'fresh';

    const currentInterviewerId = interviewerIds[currentRound - 1] || null;
    const script = sessionMode === 'gauntlet' ? GAUNTLET_SCRIPTS[rounds] ?? null : null;
    const activeRole: RoundRole | null = script ? script[currentRound - 1] ?? null : null;
    // The browser countdown is display-only. The server remains the authority
    // for a round deadline so background-tab throttling cannot change results.
    const isSwitchNext = switchNext;
    const serverRoundTimedOut = hasServerRoundTimedOut(session.round_started_at, activeRole, pausedMs);
    if (timeout === true && !isSwitchNext && !skipQuestion && !serverRoundTimedOut) {
      return new Response(JSON.stringify({
        error: pickLocale(uiLocale, {
          en: 'This round has not reached its time limit yet',
          'zh-TW': '本輪尚未到時限',
          'zh-CN': '本轮尚未到时限',
        }),
        code: 'ROUND_NOT_EXPIRED',
      }), { status: 409 });
    }
    const isTimeout = !isSwitchNext && !skipQuestion && serverRoundTimedOut;
    const isManualEnd = endInterview === true && !isSwitchNext;
    const isSkipQuestion = skipQuestion === true && !isSwitchNext && !isManualEnd && !isTimeout;
    const isCandidateAnswerTurn = !isSwitchNext && !isTimeout && !isManualEnd && !isSkipQuestion;
    const cleanedAnswer =
      isCandidateAnswerTurn && answer !== undefined && answer !== null
        ? (inputSource === 'asr' || inputSource === 'asr_fallback'
            ? sanitizeRecognizedTranscript(String(answer), language)
            : String(answer).trim())
        : '';
    if (isSkipQuestion) {
      messages.push({
        role: 'candidate',
        content: language === 'en' ? '(Skipped this question)' : '（跳过本题）',
        round: currentRound,
        interviewerId: currentInterviewerId ?? undefined,
        ts: Date.now(),
      });
    } else if (isCandidateAnswerTurn) {
      if (inputSource !== 'asr' && inputSource !== 'asr_fallback' && inputSource !== 'typed') {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Invalid mock interview answer input source',
            'zh-TW': '模擬面試回答來源無效',
            'zh-CN': '模拟面试回答来源无效',
          }),
        }), { status: 400 });
      }
      if (!cleanedAnswer) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'Answer content is required',
            'zh-TW': '缺少回答內容',
            'zh-CN': '缺少回答内容',
          }),
        }), { status: 400 });
      }
      // 追加候选人回答（归属当前轮）
      messages.push({ role: 'candidate', content: cleanedAnswer, round: currentRound, interviewerId: currentInterviewerId ?? undefined, ts: Date.now() });
    }

    const llmClient = createTextProviderClient({ requestHeaders: request.headers });

    const rawInterviewer = INTERVIEWERS.find((i) => i.id === currentInterviewerId) || null;
    // 性格画像分配到本场目标公司（兼容无 target_company 的历史会话）
    const activeInterviewer: Interviewer | null =
      rawInterviewer && sessionCompany ? assignToCompany(rawInterviewer, sessionCompany) : rawInterviewer;

    const isLastRound = currentRound >= rounds;

    // 企业面试基因：优先使用创建会话时保存的快照，保证同一场面试版本稳定。
    const sessionDNA = (session.dna_snapshot as CompanyDNA | null) ?? null;
    // DNA is snapshotted when the session opens. Looking up or generating it
    // during every answer used to put an avoidable database/model wait before
    // the next interviewer token, especially for legacy sessions.
    const persistedDigest = parseInterviewContextDigest(session.context_digest);
    const dnaBlock = persistedDigest ? '' : sessionDNA ? buildDNABlock(sessionDNA) : '';
    const companyContext = resolveInterviewCompanyContext({
      company: sessionCompany,
      dna: sessionDNA,
      jobDescription: session.job_description || '',
    });
    const companyVoice = {
      style: companyContext.voiceStyle,
      source: companyContext.voiceSource,
    };
    // 候选人分层标尺：从会话关联简历读取（与新会话路径保持同一评估标尺）
    const recentQuestionsPromise = sessionPracticeMode === 'review'
      ? Promise.resolve<string[]>([])
      : getRecentInterviewQuestions(
          client,
          auth.user.id,
          sessionCompany,
          session.job_id ?? null,
          session.id,
        );
    let resumeSegmentation: UserSegmentation | null = null;
    let resumeProfile: unknown = null;
    // Context-memory sessions already contain the candidate baseline and
    // selected resume evidence. Legacy sessions retain the old snapshot read
    // so they remain interviewable before their next persisted turn.
    if (!persistedDigest && session.resume_id && session.resume_profile_version) {
      const { data: profileVersion } = await client
        .from('resume_profile_versions')
        .select('profile, segmentation')
        .eq('resume_id', session.resume_id)
        .eq('user_id', auth.user.id)
        .eq('version', session.resume_profile_version)
        .single();
      if (!profileVersion) {
        return new Response(JSON.stringify({
          error: pickLocale(uiLocale, {
            en: 'The resume profile version used by this interview no longer exists',
            'zh-TW': '面試使用的畫像版本不存在，無法繼續',
            'zh-CN': '面试使用的画像版本不存在，无法继续',
          }),
        }), { status: 409 });
      }
      resumeSegmentation = (profileVersion.segmentation as UserSegmentation | null) ?? null;
      resumeProfile = profileVersion.profile;
    } else if (!persistedDigest && session.resume_id) {
      // Legacy sessions created before profile version snapshots remain readable.
      const { data: resume } = await client
        .from('resumes')
        .select('profile, segmentation, parsed_content')
        .eq('id', session.resume_id)
        .eq('user_id', auth.user.id)
        .single();
      resumeSegmentation = (resume?.segmentation as UserSegmentation | null) ?? null;
      resumeProfile = resume?.profile ?? null;
    }
    const contextDigest = persistedDigest || buildInterviewContextDigest({
      language,
      company: sessionCompany,
      jobDescription: session.job_description || '',
      dna: sessionDNA,
      profile: resumeProfile,
      segmentation: resumeSegmentation,
    });
    // State transitions are server decisions, based on the configured round contract.
    // Skipped turns never consume the candidate's substantive question quota.
    const {
      substantiveAnswers: answersThisRound,
      skippedTurns: skippedTurnsThisRound,
    } = countRoundProgress(messages, currentRound);
    const questionQuota = activeRole ? ROUND_QUESTION_QUOTA[activeRole] : SINGLE_ROUND_QUESTION_QUOTA;

    const currentLedger = parseInterviewFactLedger(session.facts_ledger);
    const latestQuestionBeforeAnswer = [...messages].reverse().find((message) => message.role === 'interviewer')?.content || '';
    const currentQuestionClassification = latestQuestionBeforeAnswer
      ? classifyInterviewQuestion(latestQuestionBeforeAnswer)
      : null;
    const verifiedTurnPlan = isCandidateAnswerTurn && answer
      ? verifyInterviewTurnPlan(
          clientTurnPlan,
          turnPlanToken,
          session.session_seed,
          sessionId,
          currentRevision,
          String(answer),
        )
      : null;
    // If the client skipped waiting on /api/interview/turn-plan for latency,
    // compute the progressive turn plan in-memory right here (< 1 ms).
    const effectiveTurnPlan = verifiedTurnPlan
      || (isCandidateAnswerTurn && cleanedAnswer
        ? createInterviewTurnPlan({
            digest: contextDigest,
            ledger: currentLedger,
            previousQuestion: latestQuestionBeforeAnswer,
            answer: cleanedAnswer,
            roundProgress: {
              answersThisRound,
              questionQuota,
              roundRole: activeRole,
              interviewType: session.interview_type,
            },
          })
        : null);
    const effectiveVoiceStyle = resolveEffectiveInterviewerVoiceStyle(
      activeInterviewer,
      companyVoice,
      activeRole,
    );
    const interviewerTurnNumber = messages.filter((m) => m.role === 'interviewer').length + 1;
    const recentOpeners = extractRecentInterviewerOpeners(messages, language);
    const segmentBlock = persistedDigest ? '' : buildSegmentationBlock(resumeSegmentation, language);
    const memoryBlock = buildInterviewMemoryPrompt({
      digest: contextDigest,
      ledger: currentLedger,
      currentIntent: currentQuestionClassification?.intentKey,
      currentDimension: currentQuestionClassification?.dimension,
      currentAnswer: isCandidateAnswerTurn ? cleanedAnswer : null,
    });
    const systemPrompt = buildInterviewSystemPrompt({
      interviewType: session.interview_type,
      jobDescription: session.job_description || '',
      language,
      interviewer: activeInterviewer,
      isNewInterviewer: isSwitchNext,
      roundRole: activeRole,
      isLastRound,
      dnaBlock,
      segmentBlock,
      memoryBlock,
      voiceStyle: effectiveVoiceStyle,
      voiceCraftOptions: {
        turnNumber: interviewerTurnNumber,
        sessionSeed: session.session_seed,
        recentOpeners,
        planAction: effectiveTurnPlan?.action ?? null,
        planStage: effectiveTurnPlan?.stage ?? null,
        planDepth: effectiveTurnPlan?.depth ?? null,
      },
    });

    // 构建 LLM 消息历史（保留最近 18 条，覆盖完整单轮对话确保前后逻辑连贯）
    const llmMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];
    const recent = messages.slice(-INTERVIEW_HISTORY_MESSAGE_COUNT);
    for (const msg of recent) {
      llmMessages.push({
        role: msg.role === 'interviewer' ? 'assistant' : 'user',
        content: boundInterviewPromptText(msg.content, INTERVIEW_HISTORY_MESSAGE_MAX_CHARS),
      });
    }

    // 已问问题清单：防止重复提问或换壳重问
    const boundedAskedQuestions = messages
      .filter((m) => m.role === 'interviewer')
      .slice(-10)
      .map((m) => m.content.trim().slice(0, 100))
      .filter(Boolean)
      .join('\n');
    const noRepeatNote = language === 'en'
      ? `\n\nQuestions already asked (including previous rounds). Do NOT repeat them or re-ask the exact same point in different words, though you should probe one layer deeper on details the candidate just shared:\n${boundedAskedQuestions}`
      : `\n\n【已问过的问题（含之前轮次）】禁止重复提问或换种说法重问已经答清楚的点；但可以顺着候选人刚才回答里未展开的细节继续往深追问：\n${boundedAskedQuestions}`;
    const recentQuestions = await recentQuestionsPromise;
    const historicalQuestionNote = buildQuestionHistoryNote(recentQuestions, language);

    const previousAnswersThisRound = isCandidateAnswerTurn
      ? messages
        .filter((m) => m.role === 'candidate' && m.round === currentRound && !isSkippedCandidateMessage(m.content))
        .slice(0, -1)
        .map((m) => m.content)
      : [];
    const earlyExit = isCandidateAnswerTurn && shouldEndInterviewEarly({
      answer: cleanedAnswer,
      previousAnswers: previousAnswersThisRound,
      answersThisRound,
    });
    const turnAction = isSwitchNext
      ? 'continue'
      : isManualEnd
        ? 'session_complete'
      : earlyExit
        ? 'session_complete'
        : decideInterviewTurnAction({
            isTimeout,
            isLastRound,
            answersThisRound,
            questionQuota,
            skippedTurnsThisRound,
          });
    const closeNote = turnAction !== 'continue'
      ? (language === 'en'
          ? 'The server is closing this stage now. Do NOT ask a new question. Give only a natural candidate-visible closing sentence or two. Do not use brackets, markers, scores, or hiring decisions.'
          : '服务端现在将结束本阶段。不要再提出新问题，只输出一到两句候选人可听到的自然收尾语。禁止使用方括号标记、评分或录用结论。')
      : '';

    // 防御：switchNext 正常只在上轮结束后触发（轮次已推进）；若本轮面试官已开过场
    // （异常时序/重试），用"继续"文案避免重复自我介绍与重复提问
    const hasOpeningThisRound = messages.some((m) => m.role === 'interviewer' && m.round === currentRound);
    llmMessages.push({
      role: 'user',
      content: isSwitchNext
        ? (hasOpeningThisRound
            ? (language === 'en'
                ? 'Continue the interview naturally with your next question (you have already introduced yourself).'
                : '请自然继续本轮面试，提出你的下一个问题（你已做过自我介绍，不要重复）。')
            : (language === 'en'
                ? 'The previous round just finished. You are the new interviewer stepping in for this round. Greet the candidate warmly, briefly acknowledge the handoff without evaluating earlier answers, and open your round with an easy-to-enter Stage-1 question.'
                : '上一轮刚刚结束，你是本轮新接手的面试官。请自然打个招呼报出名字，简短承接一下进入新的一轮（不做评价），再提出一个容易展开的开场问题。')) + noRepeatNote + historicalQuestionNote
        : isTimeout
          ? closeNote
          : isSkipQuestion
            ? (language === 'en'
                ? 'The candidate chose to skip the previous question. Do not comment on the skip and do not revisit that topic. Smoothly move to a fresh, approachable angle for this round and ask one clear question.'
                : '候选人选择跳过刚才这个问题。不要点评或提及跳过，也不要回到刚才的话题，自然切入本轮一个全新的考察角度，先从好开口的具体情境问起。') + noRepeatNote + historicalQuestionNote + closeNote
            : (language === 'en'
                ? 'The candidate just finished answering. Respond like a real interviewer: briefly pick up one concrete detail from what they said (without praising or grading), then ask your next logical question following the turn plan.'
                : '候选人刚回答完。请像真人面试官一样先用半句平实的话接住对方刚才提到的具体内容（不评价不夸奖），再严格按本轮规划顺理成章提出下一个递进问题。') + noRepeatNote + historicalQuestionNote + closeNote,
    });
    if (effectiveTurnPlan) {
      llmMessages[llmMessages.length - 1].content += buildInterviewTurnPlanPrompt(effectiveTurnPlan, language);
    }

    const encoder = new TextEncoder();
    let fullContent = '';

    const continuationPreflightMs = Date.now() - requestStartedAt;
    const continuationStreamState: SseStreamState = { closed: false };
    const readableStream = new ReadableStream({
      cancel() {
        continuationStreamState.closed = true;
      },
      async start(controller) {
        try {
          if (activeInterviewer) {
            // 每次回复都携带面试官信息（含场次去重后的音色与语速）——
            // 否则同轮追问时前端拿不到音色，TTS 会回落默认音色导致"同一面试官声音不停变"
            const sessionInterviewers = interviewerIds
              .map((id) => INTERVIEWERS.find((i) => i.id === id))
              .filter((i): i is Interviewer => Boolean(i));
            const payload = interviewerPayload(
              activeInterviewer,
              currentRound,
              rounds,
              activeRole,
              language,
              sessionInterviewers,
              { style: effectiveVoiceStyle, source: companyVoice.source },
              session.session_seed,
            );
            if (isSwitchNext) {
              // 下一位面试官开场帧（round > 1 时前端触发轮间等待，开场内容后台累积）
              sendSseEvent(controller, encoder, 'turn.started', { roundStart: true, ...payload }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
            } else {
              // 同轮帧：仅携带面试官信息，刷新音色/语速
              sendSseEvent(controller, encoder, 'turn.started', { interviewer: payload.interviewer }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
            }
          }

          let generationTiming = { ttfbMs: 0, totalMs: 0 };
          if (turnAction !== 'continue') {
            // A terminal turn must never carry a new question. This is server
            // authored rather than merely prompted, so a model cannot orphan a
            // question by emitting it immediately before a round transition.
            fullContent = buildInterviewRoundClosing({
              language,
              action: turnAction,
              timedOut: isTimeout,
              earlyExit,
              voiceStyle: effectiveVoiceStyle,
              sessionSeed: session.session_seed,
            });
            sendSseEvent(controller, encoder, 'interviewer.delta', { content: fullContent }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
          } else {
            // Provider protocol remnants are compatibility-filtered and never influence state.
            let pendingTail = '';
            console.info('[InterviewRequest]', JSON.stringify({
              phase: 'provider_start',
              sessionId,
              requestId: clientRequestId,
              revision: currentRevision,
              round: currentRound,
            }));
            const generation = await consumeTrackedTextStream(llmClient, llmMessages, { temperature: 0.78, thinking: 'disabled' }, {
              userId: auth.user.id,
              feature: 'interview_chat',
              resumeId: session.resume_id,
              interviewSessionId: sessionId,
              phase: isSwitchNext ? 'round_opening' : 'follow_up',
              metadata: {
                mode: 'continuation',
                round: currentRound,
                switch_next: isSwitchNext,
                timeout: isTimeout,
                turn_plan: effectiveTurnPlan ? {
                  action: effectiveTurnPlan.action,
                  intent_key: effectiveTurnPlan.intentKey,
                  dimension: effectiveTurnPlan.dimension,
                } : null,
                strategy_fallback: !verifiedTurnPlan,
              },
              }, (text) => {
                pendingTail += text;
                const [emit, rest] = splitProtocolSafe(pendingTail);
              pendingTail = rest;
              if (emit) {
                fullContent += emit;
                sendSseEvent(controller, encoder, 'interviewer.delta', { content: emit }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
              }
            });
            generationTiming = { ttfbMs: generation.ttfbMs ?? 0, totalMs: generation.totalMs };
            console.info('[InterviewRequest]', JSON.stringify({
              phase: 'provider_finish',
              sessionId,
              requestId: clientRequestId,
              revision: currentRevision,
              chars: fullContent.length,
              ttfbMs: generationTiming.ttfbMs,
              totalMs: generationTiming.totalMs,
            }));

            // Flush the final candidate-visible text.
            const tailText = cleanProtocolTail(pendingTail);
            if (tailText) {
              fullContent += tailText;
              sendSseEvent(controller, encoder, 'interviewer.delta', { content: tailText }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
            }
            if (!fullContent.trim()) {
              const fallbackQuestion = language === 'en'
                ? 'Could you walk me through a concrete challenge from your recent work, the key trade-off you faced, and the measurable result?'
                : '能结合你最近做过的一个核心项目，具体讲讲当时最棘手的一个权衡决策，以及最终量化结果是怎么验证的吗？';
              fullContent = fallbackQuestion;
              sendSseEvent(controller, encoder, 'interviewer.delta', { content: fallbackQuestion }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
            }
          }
          const newMessages: ChatMessage[] = [...messages];
          if (fullContent.trim()) {
            newMessages.push({
              role: 'interviewer',
              content: fullContent,
              // A deterministic stage close is candidate-visible speech, not
              // an interview question. Keeping it out of the question ledger
              // prevents it from polluting repetition checks and future plans.
              questionHash: turnAction === 'continue' ? hashInterviewQuestion(fullContent) : undefined,
              round: currentRound,
              interviewerId: activeInterviewer?.id,
              ts: Date.now(),
            });
          }
          // The compatibility transcript and normalized rows are committed together.
          const candidateInputSource = resolveCandidateTurnInputSource(inputSource);
          const turnRows = getAppendedInterviewTurns(newMessages, persistedMessageCount)
            .map(({ message, turnIndex }) => ({
              user_id: auth.user.id,
              session_id: sessionId,
              turn_index: turnIndex,
              round: message.round || currentRound,
              role: message.role,
              content: message.content,
              client_request_id: message.role === 'candidate' ? clientRequestId ?? null : null,
              input_source: message.role === 'candidate' ? candidateInputSource : 'system',
              interviewer_id: message.interviewerId ?? null,
              question_hash: message.role === 'interviewer' ? message.questionHash ?? null : null,
            }));
          if (process.env.INTERVIEW_DEBUG_LOGGING === 'true') {
            console.info('[InterviewCommitDebug]', JSON.stringify({
              sessionId,
              requestId: clientRequestId,
              persistedMessageCount,
              messageCount: newMessages.length,
              appendedTurnCount: turnRows.length,
              turnIndexes: turnRows.map((turn) => turn.turn_index),
              turnRoles: turnRows.map((turn) => turn.role),
              answerChars: String(answer || '').trim().length,
              interviewerChars: fullContent.trim().length,
              switchNext: isSwitchNext,
              timeout: isTimeout,
            }));
          }
          const latestInterviewer = newMessages.at(-1);
          const questionRows = latestInterviewer?.role === 'interviewer' && latestInterviewer.questionHash && latestInterviewer.content?.trim()
            ? (() => {
              const classification = classifyInterviewQuestion(latestInterviewer.content);
              return [{
              turn_index: newMessages.length - 1,
              user_id: auth.user.id,
              session_id: sessionId,
              company_name: sessionCompany,
              job_id: session.job_id ?? null,
              interview_type: session.interview_type,
              round_role: activeRole,
              interviewer_id: latestInterviewer.interviewerId ?? null,
              intent_key: classification.intentKey,
              dimension: classification.dimension,
              scenario_key: classification.scenarioKey,
              question_text: latestInterviewer.content,
              question_hash: latestInterviewer.questionHash || hashInterviewQuestion(latestInterviewer.content),
              dna_version: session.dna_version ?? null,
              practice_mode: sessionPracticeMode,
              }];
            })()
            : [];
          const latestQuestionClassification = latestInterviewer?.role === 'interviewer' && latestInterviewer.questionHash && latestInterviewer.content?.trim()
            ? classifyInterviewQuestion(latestInterviewer.content)
            : null;
          const candidateTurnIndex = isCandidateAnswerTurn
            ? newMessages.findLastIndex((message) => message.role === 'candidate')
            : -1;
          const nextLedger = advanceInterviewFactLedger(
            currentLedger,
            isCandidateAnswerTurn
              ? {
                  answer: cleanedAnswer,
                  answerTurnIndex: candidateTurnIndex,
                  currentIntent: currentQuestionClassification?.intentKey,
                }
              : {},
            latestInterviewer?.role === 'interviewer' && latestInterviewer.questionHash
              ? {
                  question: latestInterviewer.content,
                  intentKey: effectiveTurnPlan?.intentKey || latestQuestionClassification?.intentKey,
                  dimension: effectiveTurnPlan?.dimension || latestQuestionClassification?.dimension,
                  threadAction: isSkipQuestion
                    ? 'skip'
                    : isSwitchNext
                      ? 'opening'
                      : effectiveTurnPlan?.action ?? 'probe',
                  depth: effectiveTurnPlan?.depth ?? (isSwitchNext || isSkipQuestion ? 1 : undefined),
                }
              : {},
          );
          console.info('[InterviewRequest]', JSON.stringify({
            phase: 'commit_start',
            sessionId,
            requestId: clientRequestId,
            revision: currentRevision,
            appendedTurnCount: turnRows.length,
            inputSource,
          }));
          const { data: nextRevision, error: commitError } = await client.rpc('commit_interview_turn', {
            p_session_id: sessionId,
            p_expected_revision: currentRevision,
            p_request_id: clientRequestId,
            p_messages: newMessages,
            p_current_round: turnAction === 'round_end' ? currentRound + 1 : currentRound,
            p_status: turnAction === 'session_complete' ? 'completed' : 'in_progress',
            p_ended_reason: turnAction === 'session_complete'
              ? (isManualEnd ? 'manual' : earlyExit ? 'eliminated' : isTimeout ? 'timeout' : 'round_end')
              : null,
            p_turns: turnRows,
            p_questions: questionRows,
            p_context_digest: contextDigest,
            p_facts_ledger: nextLedger,
          });
          if (commitError || typeof nextRevision !== 'number') {
            if (process.env.INTERVIEW_DEBUG_LOGGING === 'true') {
              console.error('[InterviewCommitDebug]', JSON.stringify({
                phase: 'commit_error',
                sessionId,
                requestId: clientRequestId,
                error: commitError?.message || 'missing revision',
                persistedMessageCount,
                messageCount: newMessages.length,
                appendedTurnCount: turnRows.length,
                turnIndexes: turnRows.map((turn) => turn.turn_index),
                turnRoles: turnRows.map((turn) => turn.role),
              }));
            }
            throw new Error(`保存面试消息失败: ${commitError?.message || '未返回版本'}`);
          }
          console.info('[InterviewRequest]', JSON.stringify({
            phase: 'commit_finish',
            sessionId,
            requestId: clientRequestId,
            revision: nextRevision,
            totalMs: Date.now() - requestStartedAt,
          }));

          if (turnAction === 'round_end') {
            const { error: roundStartError } = await client
              .from('interview_sessions')
              .update({ round_started_at: new Date().toISOString() })
              .eq('id', sessionId)
              .eq('revision', nextRevision)
              .eq('current_round', currentRound + 1)
              .eq('status', 'in_progress');
            if (roundStartError) {
              console.error('Failed to record next interview round start:', roundStartError.message);
            }
          }

          // Finalize the interviewer turn BEFORE emitting stage/session transitions
          // so the client has flushed TTS clauses, committed the message, and never
          // overwrites round-end or session-complete UI state on turn.completed.
          sendSseEvent(
            controller,
            encoder,
            'turn.completed',
            { done: true, timing: { preflightMs: continuationPreflightMs, ...generationTiming } },
            { requestId: clientRequestId, revision: nextRevision },
            continuationStreamState,
          );
          if (turnAction === 'round_end') {
            sendSseEvent(controller, encoder, 'round.ended', { roundEnd: true, round: currentRound }, { requestId: clientRequestId, revision: nextRevision }, continuationStreamState);
          } else if (turnAction === 'session_complete') {
            await settleInterviewSessionBilling({
              sessionId,
              userId: auth.user.id,
              reasonTag: isManualEnd ? 'manual' : earlyExit ? 'eliminated' : isTimeout ? 'timeout' : 'round_end',
            });
            sendSseEvent(controller, encoder, 'session.completed', {
              endedReason: isManualEnd ? 'manual' : earlyExit ? 'eliminated' : isTimeout ? 'timeout' : 'round_end',
              earlyExit,
              round: currentRound,
            }, { requestId: clientRequestId, revision: nextRevision }, continuationStreamState);
          }
          closeSseController(controller, continuationStreamState);
          } catch (error) {
            const failure = classifyInterviewStreamError(error);
            console.error('[InterviewStreamError]', JSON.stringify({
              phase: 'continuation',
              sessionId,
              requestId: clientRequestId,
              revision: currentRevision,
              code: failure.code,
              retryable: failure.retryable,
              message: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240),
            }));
            await client
            .from('interview_sessions')
            .update({ active_request_id: null, active_request_started_at: null, updated_at: new Date().toISOString() })
            .eq('id', sessionId)
            .eq('active_request_id', clientRequestId);
            const creditErr = creditResponse(error, uiLocale) || betaEntitlementResponse(error);
            sendSseEvent(controller, encoder, 'error', creditErr
              ? { error: (await creditErr.json()).error, code: 'CREDITS_UNAVAILABLE', retryable: false }
              : {
                error: pickLocale(uiLocale, {
                  en: 'Interview generation failed. Please try again.',
                  'zh-TW': '面試產生失敗，請重試',
                  'zh-CN': '面试生成失败，请重试',
                }),
                code: failure.code,
                retryable: failure.retryable,
              }, { requestId: clientRequestId, revision: currentRevision }, continuationStreamState);
          closeSseController(controller, continuationStreamState);
        }
      },
    });

    return new Response(readableStream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    console.error('Interview chat error:', error);
    const creditErr = creditResponse(error, uiLocale) || betaEntitlementResponse(error);
    if (creditErr) return creditErr;
    return new Response(JSON.stringify({
      error: pickLocale(uiLocale, {
        en: 'Server error. Please try again later.',
        'zh-TW': '伺服器錯誤',
        'zh-CN': '服务器错误',
      }),
    }), { status: 500 });
  }
}
