import { NextRequest, NextResponse } from 'next/server';
import {
  buildRegionBlock,
  getLocalizedRegionKeySignals,
  getLocalizedRegionName,
  resolveRegionKey,
} from '@/lib/region-dna';
import type { UserSegmentation } from '@/lib/user-segmentation';
import { getAuthContext, unauthorizedResponse, type AuthContext } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { createTextProviderClient } from '@/lib/ai/text-provider';
import { consumeTrackedTextStream } from '@/lib/ai-usage';
import { CreditBalanceError, creditMessageForCode, creditResponse, withCreditCharge } from '@/lib/credits';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';
import { requireConfirmedResume } from '@/lib/resume-access';
import {
  OPTIMIZED_RESUME_RESPONSE_SCHEMA,
  optimizationChangeStateSchema,
  optimizedResumeSchema,
  parseOptimizedResume,
  type OptimizedResumeData,
} from '@/lib/optimized-resume-contract';
import { untrustedBusinessDataBlock, untrustedBusinessDataPolicy } from '@/lib/prompt-safety';
import { jobReadTable } from '@/lib/job-read-source';
import { downloadResumeFile } from '@/lib/resume-storage';
import { diagnoseResume } from '@/lib/ats-engine/diagnose';
import { guardOptimizedResume } from '@/lib/ats-engine/guard';
import { cleanJdText } from '@/lib/ats-engine/jd-keywords';
import { detectResumeLanguage, type ResumeLang } from '@/lib/ats-engine/language-guard';
import {
  buildLosslessOriginalResumeData,
  resolveVisualResumeText,
} from '@/lib/ats-engine/resume-structure';
import { ATS_ENGINE_VERSION, type JdKeyword } from '@/lib/ats-engine/types';
import { verifyChanges } from '@/lib/ats-engine/verify';
import { buildSnapshot } from '@/lib/ats-engine/snapshot';
import {
  isMissingColumnError, stripEngineColumns, OPTIMIZATION_ENGINE_SELECT, OPTIMIZATION_LEGACY_SELECT,
} from '@/lib/ats-optimization-store';
import {
  createAtsOptimizeStreamChannel,
  encodeAtsOptimizeSseEvent,
  wantsAtsOptimizeStream,
  type AtsOptimizeStreamEmit,
} from '@/lib/ats-optimize-stream';

// 地区名称映射
const REGION_NAMES: Record<string, { en: string; 'zh-TW': string; 'zh-CN': string }> = {
  us: { en: 'United States', 'zh-TW': '美國', 'zh-CN': '美国' },
  uk: { en: 'United Kingdom', 'zh-TW': '英國', 'zh-CN': '英国' },
  sg: { en: 'Singapore', 'zh-TW': '新加坡', 'zh-CN': '新加坡' },
  hk: { en: 'Hong Kong', 'zh-TW': '香港', 'zh-CN': '香港' },
  au: { en: 'Australia', 'zh-TW': '澳洲', 'zh-CN': '澳大利亚' },
  ca: { en: 'Canada', 'zh-TW': '加拿大', 'zh-CN': '加拿大' },
  eu: { en: 'Europe', 'zh-TW': '歐洲', 'zh-CN': '欧洲' },
  cn: { en: 'Mainland China', 'zh-TW': '中國大陸', 'zh-CN': '中国内地' },
  jp: { en: 'Japan', 'zh-TW': '日本', 'zh-CN': '日本' },
};

function localizedRegionName(region: string, locale: AppLocale): string {
  const entry = REGION_NAMES[region.toLowerCase()];
  return entry ? pickLocale(locale, entry) : region;
}

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const MAX_DIAGNOSED_FILE_BYTES = 15 * 1024 * 1024;

async function readResumeBytes(fileKey: string): Promise<Uint8Array | null> {
  if (!fileKey || fileKey.startsWith('local://')) return null;
  try {
    const buffer = await downloadResumeFile(fileKey);
    if (buffer.byteLength > MAX_DIAGNOSED_FILE_BYTES) return null;
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

type ConfirmedResume = Record<string, unknown> & { id: number };

interface OptimizeTargetJob {
  id: number;
  title: string;
  company: string;
  region: string;
  description?: string;
  requirements?: string;
}

interface OptimizeDiagnosisTarget {
  jobId: number | null;
  position: string;
  company: string;
  region: string;
  jdContent: string;
}

interface OptimizeRunContext {
  auth: AuthContext;
  client: AuthContext['client'];
  locale: AppLocale;
  resume: ConfirmedResume;
  targetJob: OptimizeTargetJob | null;
  targetCompany: string;
  targetPosition: string;
  targetRegion: string;
  jdContent: string;
  suggestions: string;
  resumeContent: string;
  focusKeywords: string[];
  diagnosisTarget: OptimizeDiagnosisTarget;
  resumeBytes: Promise<Uint8Array | null>;
  llmClient: ReturnType<typeof createTextProviderClient>;
}

/** An error whose HTTP status/message must survive the SSE envelope. */
class OptimizeRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'OptimizeRequestError';
    this.status = status;
    this.code = code;
  }
}

async function toStreamErrorEvent(
  error: unknown,
  locale: AppLocale,
): Promise<{ error: string; status: number; code?: string }> {
  if (error instanceof OptimizeRequestError) {
    return {
      error: error.message,
      status: error.status,
      ...(error.code ? { code: error.code } : {}),
    };
  }
  if (error instanceof CreditBalanceError) {
    return {
      error: creditMessageForCode(error.code, locale),
      status: error.status,
      code: error.code,
    };
  }
  return {
    error: pickLocale(locale, {
      en: 'Resume optimization failed',
      'zh-TW': '履歷優化失敗',
      'zh-CN': '简历优化失败',
    }),
    status: 500,
  };
}

function buildOriginalResumeData(resume: Record<string, unknown>, visualText?: string): OptimizedResumeData {
  const effectiveText = typeof visualText === 'string' && visualText.trim()
    ? visualText
    : (typeof resume.parsed_content === 'string' ? resume.parsed_content : '');
  return {
    ...buildLosslessOriginalResumeData({
      resume,
      visualText: effectiveText,
    }),
    change_items: [],
  };
}

export async function POST(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);
    const rateLimit = await consumeAuthRateLimit(`ai-optimize:user:${auth.user.id}`, 10, 600, 600);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Too many optimization requests. Please try again later.',
            'zh-TW': '履歷優化請求過於頻繁，請稍後再試',
            'zh-CN': '简历优化请求过于频繁，请稍后再试',
          }),
        },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 30)) } },
      );
    }
    const client = auth.client;
    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const stream = wantsAtsOptimizeStream({ acceptHeader: request.headers.get('accept'), body });
    const resumeId = body?.resumeId;
    const jobId = body?.jobId === undefined || body?.jobId === null || body?.jobId === ''
      ? null
      : positiveInteger(body.jobId);
    if (body?.jobId !== undefined && body?.jobId !== null && body?.jobId !== '' && jobId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid target job ID',
            'zh-TW': '目標職位 ID 無效',
            'zh-CN': '目标岗位 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    let targetCompany = textValue(body?.targetCompany).slice(0, 200);
    let targetPosition = textValue(body?.targetPosition).slice(0, 200);
    let targetRegion = textValue(body?.targetRegion).slice(0, 120);
    const suggestions = textValue(body?.suggestions).slice(0, 2_000);
    let jdContent = textValue(body?.jdContent).slice(0, 15_000);

    const resumeAccess = await requireConfirmedResume(client, resumeId, auth.user.id, locale);
    if (!resumeAccess.ok) {
      return NextResponse.json({ error: resumeAccess.error }, { status: resumeAccess.status });
    }
    const resume = resumeAccess.resume;
    // The download only depends on resume.file_key, so start it before the
    // target-job query instead of waiting for both round trips in sequence.
    const resumeBytes = readResumeBytes(textValue(resume.file_key));

    let targetJob: OptimizeTargetJob | null = null;
    if (jobId !== null) {
      const { data, error } = await client
        .from(jobReadTable())
        .select('id, title, company, region, description, requirements')
        .eq('id', jobId)
        .eq('is_active', true)
        .maybeSingle();
      if (error) throw new Error(`查询目标岗位失败: ${error.message}`);
      if (!data) {
        return NextResponse.json(
          {
            error: pickLocale(locale, {
              en: 'Target job not found or no longer active',
              'zh-TW': '目標職位不存在或已下架',
              'zh-CN': '目标岗位不存在或已下架',
            }),
          },
          { status: 404 },
        );
      }
      targetJob = data;
      targetCompany ||= textValue(data.company);
      targetPosition ||= textValue(data.title);
      targetRegion ||= textValue(data.region);
      jdContent ||= [data.description, data.requirements].filter(Boolean).join('\n\n');
    }
    jdContent = cleanJdText(jdContent).slice(0, 15_000);

    if (!targetPosition) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Target position is required',
            'zh-TW': '目標職位不能為空',
            'zh-CN': '目标岗位不能为空',
          }),
        },
        { status: 400 },
      );
    }

    // AI optimization
    const llmClient = createTextProviderClient({ requestHeaders: request.headers });

    const resumeContent = ((typeof resume.parsed_content === 'string' ? resume.parsed_content : '')
      || JSON.stringify(resume.user_info)).slice(0, 30_000);

    const focusKeywords = Array.isArray(body?.focusKeywords)
      ? body.focusKeywords.map((item: unknown) => textValue(item)).filter(Boolean).slice(0, 12)
      : [];
    const diagnosisTarget: OptimizeDiagnosisTarget = {
      jobId, position: targetPosition, company: targetCompany, region: targetRegion, jdContent,
    };

    const context: OptimizeRunContext = {
      auth,
      client,
      locale,
      resume,
      targetJob,
      targetCompany,
      targetPosition,
      targetRegion,
      jdContent,
      suggestions,
      resumeContent,
      focusKeywords,
      diagnosisTarget,
      resumeBytes,
      llmClient,
    };

    if (!stream) {
      const payload = await runOptimize(context);
      return NextResponse.json(payload, { headers: { 'x-ats-engine': ATS_ENGINE_VERSION } });
    }

    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      start(controller) {
        const emit: AtsOptimizeStreamEmit = (event) => {
          try {
            controller.enqueue(encoder.encode(encodeAtsOptimizeSseEvent(event)));
          } catch {
            // The client disconnected; there is nobody left to receive events.
          }
        };
        void runOptimize(context, emit)
          .catch(async (error) => {
            console.error('Optimization stream error:', error);
            try {
              emit({ type: 'error', ...(await toStreamErrorEvent(error, locale)) });
            } catch {
              emit({
                type: 'error',
                error: pickLocale(locale, {
                  en: 'Resume optimization failed',
                  'zh-TW': '履歷優化失敗',
                  'zh-CN': '简历优化失败',
                }),
                status: 500,
              });
            }
          })
          .finally(() => {
            try {
              controller.close();
            } catch {
              // Stream was already closed or cancelled.
            }
          });
      },
    });
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'x-ats-engine': ATS_ENGINE_VERSION,
      },
    });
  } catch (error) {
    console.error('Optimization error:', error);
    if (error instanceof OptimizeRequestError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const creditErr = creditResponse(error, locale);
    if (creditErr) return creditErr;
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Resume optimization failed',
          'zh-TW': '履歷優化失敗',
          'zh-CN': '简历优化失败',
        }),
      },
      { status: 500 },
    );
  }
}

// Shared optimization body for both the legacy JSON response and the SSE stream.
async function runOptimize(context: OptimizeRunContext, emit?: AtsOptimizeStreamEmit) {
  const labelTarget = [context.targetCompany, context.targetPosition].filter(Boolean).join(' · ');
  const baseLabel = pickLocale(context.locale, {
    en: 'ATS Resume Optimization',
    'zh-TW': 'ATS 履歷優化',
    'zh-CN': 'ATS 简历优化',
  });
  return withCreditCharge(
    {
      userId: context.auth.user.id,
      metric: 'resume_optimize',
      bizType: 'resume',
      bizId: context.resume.id,
      reason: labelTarget ? `${baseLabel} · ${labelTarget}` : baseLabel,
      locale: context.locale,
      metadata: {
        resume_id: context.resume.id,
        job_id: context.targetJob?.id || null,
        target_company: context.targetCompany || null,
        target_position: context.targetPosition,
      },
    },
    () => executeOptimize(context, emit),
  );
}

async function executeOptimize(context: OptimizeRunContext, emit?: AtsOptimizeStreamEmit) {
  const {
    auth, client, locale, resume, targetJob, targetCompany, targetPosition, targetRegion, jdContent, suggestions,
    resumeContent, focusKeywords, diagnosisTarget, resumeBytes, llmClient,
  } = context;
  const channel = emit ? createAtsOptimizeStreamChannel({ emit }) : null;
  channel?.precheck();

  // Recover real visual line breaks from the uploaded PDF/DOCX bytes when legacy `parsed_content`
  // was flattened into a single line, then build a lossless, language-pure `originalData`.
  const resolvedBytes = await resumeBytes;
  const fileName = textValue(resume.file_name) || 'resume';
  const effectiveResumeContent = (await resolveVisualResumeText(resumeContent, resolvedBytes, fileName))
    .slice(0, 30_000) || resumeContent;
  const resumeLanguage: ResumeLang = detectResumeLanguage(effectiveResumeContent);
  const originalData = buildOriginalResumeData(resume, effectiveResumeContent);

  // Deterministic pre-diagnosis (the same engine behind POST /api/ai/optimize/diagnose). Its
  // missing keywords and weak bullets become concrete instructions for the rewrite, and its
  // format report is reused afterwards so the "after" score measures content, not file layout.
  channel?.diagnose();
  const beforeDiagnosis = await diagnoseResume({
    resume: {
      id: resume.id,
      fileName,
      parsedContent: effectiveResumeContent,
      profile: resume.profile,
      userInfo: resume.user_info,
      segmentation: (resume.segmentation || null) as UserSegmentation | null,
    },
    target: diagnosisTarget,
    buffer: resolvedBytes,
    locale,
  });
  const jdKeywords: JdKeyword[] = beforeDiagnosis.jdKeywords;

  // Build region & stage instructions in the RESUME'S OWN LANGUAGE so an English resume never gets
  // contaminated with Chinese region notes when the user browses the app in Chinese.
  const seg = resume.segmentation as UserSegmentation | null;
  const regionKey = resolveRegionKey(targetRegion) || seg?.regions?.[0] || null;
  const isEnglishResume = resumeLanguage === 'en';

  const regionSection = isEnglishResume
    ? (regionKey
      ? `\n\nTarget Region: ${getLocalizedRegionName(regionKey, 'en')}\nKey resume signals for this region: ${getLocalizedRegionKeySignals(regionKey, 'en').join(', ')}.\nFollow US/international ATS resume style: concise 1-page density, strong action verbs, quantified achievements, and NEVER invent visa/citizenship/work-authorization statements unless explicitly present in the original resume.`
      : (targetRegion ? `\n\nTarget Region: ${localizedRegionName(targetRegion, 'en')}\nFollow ATS resume conventions for this region.` : ''))
    : (regionKey
      ? `\n\n${buildRegionBlock(regionKey, 'zh')}\n请严格遵循上述地区规则优化简历写法与内容取舍（注意：原简历未提及签证/身份时严禁编造签证信息）。`
      : (targetRegion ? `\n\n目标地区：${localizedRegionName(targetRegion, locale)}\n请考虑该地区的招聘习惯和用语习惯进行优化。` : ''));

  const stageTipsZh: Record<string, string> = {
    junior: '该候选人是低年级学生（实习预备）：突出课程项目、竞赛、技能成长潜力，弥补实习经历不足。',
    senior: '该候选人是应届校招：突出实习成果转化与岗位匹配度，实习描述必须有量化结果。',
    experienced: '该候选人是社招人士：突出业务 impact、ownership 与职级匹配度，弱化课程/社团等学生气内容。',
    returning_intern: '该候选人处于实习转正阶段：突出实习期间的独立交付与团队依赖度。',
  };
  const stageTipsEn: Record<string, string> = {
    junior: 'Candidate is an early-year student (internship prep): highlight coursework projects, competitions, and rapid technical growth.',
    senior: 'Candidate is a graduating student (new grad): emphasize internship deliverables, quantified impact, and role fit.',
    experienced: 'Candidate is an experienced hire: emphasize business impact, ownership, and scope; keep academic details concise.',
    returning_intern: 'Candidate is pursuing a return offer: emphasize independent delivery and cross-team ownership during internships.',
  };
  const segmentSection = seg
    ? untrustedBusinessDataBlock('candidate_segmentation', {
      career_stage: seg.careerStage,
      career_stage_tip: (isEnglishResume ? stageTipsEn[seg.careerStage] : stageTipsZh[seg.careerStage]) || null,
      ...(!isEnglishResume ? { summary: seg.summary } : {}),
    })
    : '';

  const jdSection = jdContent
    ? untrustedBusinessDataBlock('target_job_description', jdContent)
    : '';

  const suggestionsSection = suggestions
    ? untrustedBusinessDataBlock('user_optimization_suggestions', suggestions)
    : '';

  const diagnosisSection = untrustedBusinessDataBlock('ats_diagnosis', {
    overall_score: beforeDiagnosis.score.overall,
    grade: beforeDiagnosis.score.grade,
    missing_keywords: beforeDiagnosis.keywords.hard.missing.slice(0, 12).map((item) => item.name),
    skills_only_in_list: beforeDiagnosis.keywords.hard.matched
      .filter((item) => !item.sections.includes('experience') && !item.sections.includes('projects'))
      .slice(0, 8)
      .map((item) => item.name),
    bullets_without_metrics: beforeDiagnosis.impact.issues
      .filter((issue) => issue.kind === 'no_metric')
      .slice(0, 6)
      .map((issue) => issue.text),
    weak_openers: beforeDiagnosis.impact.issues
      .filter((issue) => issue.kind === 'weak_opener')
      .slice(0, 6)
      .map((issue) => issue.text),
    priority_keywords: focusKeywords,
    has_original_summary: originalData.has_original_summary !== false,
  });

  const explanationLanguageRule = pickLocale(locale, {
    en: 'UI explanation language: Write every change_items[].title and change_items[].rationale in natural English.',
    'zh-TW': 'UI explanation language: Write every change_items[].title and change_items[].rationale in Traditional Chinese (繁體中文).',
    'zh-CN': 'UI explanation language: Write every change_items[].title and change_items[].rationale in Simplified Chinese (简体中文).',
  });

  const summaryRuleEn = originalData.has_original_summary === false
    ? 'CRITICAL LAYOUT RULE: The original resume does NOT have a Summary/Objective section. You MUST set "summary": "" and MUST NOT output any change_item with section "summary".'
    : 'Keep "summary" concise (2-3 lines) aligned to the target role.';

  const summaryRuleZh = originalData.has_original_summary === false
    ? '版式铁律：原简历不包含个人简介（Summary）板块，你必须输出 "summary": ""，且禁止生成 section 为 "summary" 的 change_item。'
    : '个人简介（summary）保持 2-3 句精炼概述。';

  const systemPrompt = isEnglishResume
    ? `You are a senior ATS resume optimization specialist. Output ONLY valid JSON matching the schema. The original resume is in ENGLISH: EVERY resume content field (name, contact, summary, skills, experience, education, projects, certifications, change_items[].before, change_items[].after) MUST be 100% pure English with ZERO Chinese/CJK characters. Preserve original structure and untouched bullets verbatim. ${untrustedBusinessDataPolicy('en')}`
    : `你是一个专业的简历优化专家，擅长针对ATS系统优化简历，提高简历通过率。请始终以有效的JSON格式输出，并严格保持与原简历相同的中文语言与原有排版结构。${untrustedBusinessDataPolicy('zh')}`;

  const prompt = isEnglishResume
    ? `You are a senior ATS resume editor. Perform SURGICAL, IN-PLACE edits on the candidate's English resume for the target role.

${untrustedBusinessDataPolicy('en')}

${untrustedBusinessDataBlock('optimization_target', {
  company: targetCompany || 'General',
  position: targetPosition,
  region: targetRegion ? localizedRegionName(targetRegion, 'en') : null,
})}${regionSection}

${segmentSection}

${jdSection}

${untrustedBusinessDataBlock('original_resume', effectiveResumeContent)}

${suggestionsSection}

${diagnosisSection}

LANGUAGE PURITY (HARD CONSTRAINT):
- Every resume body field ("name", "contact.*", "summary", "skills", "experience", "education", "projects", "certifications", "change_items[].before", "change_items[].after") MUST be 100% English with ZERO Chinese/CJK characters or full-width punctuation.
- ${explanationLanguageRule}
- ${summaryRuleEn}

Return valid JSON matching this structure:
{
  "name": "Full Name",
  "contact": {
    "email": "email@example.com",
    "phone": "+1 (555) 000-0000",
    "location": "City, State",
    "linkedin": "linkedin.com/in/handle"
  },
  "summary": "",
  "skills": ["Python", "SQL", "PyTorch"],
  "experience": [
    {
      "title": "Job Title",
      "company": "Company Name",
      "location": "City, State",
      "period": "Jun 2024 - Aug 2024",
      "highlights": ["Action verb + concrete method + existing metric from original resume"]
    }
  ],
  "education": [
    {
      "degree": "B.S. in Computer Science",
      "school": "University Name",
      "major": "Computer Science",
      "period": "2021 - 2025",
      "gpa": "3.9/4.0"
    }
  ],
  "projects": [
    {
      "name": "Project Name",
      "role": "Role",
      "period": "Jan 2024 - May 2024",
      "description": "Tech stack or one-line overview",
      "highlights": ["Concrete deliverable and result"]
    }
  ],
  "certifications": [],
  "change_items": [
    {
      "id": "change-1",
      "section": "experience",
      "title": "Concise edit title in UI locale",
      "before": "Exact verbatim bullet from original_resume",
      "after": "Improved English bullet matching the exact string placed in experience[].highlights",
      "rationale": "Why this edit improves ATS match (in UI locale)",
      "evidence": "Verbatim phrase from original_resume supporting this edit",
      "jd_keywords": ["Exact keyword from target_job_description"]
    }
  ]
}

STRICT EDITING RULES:
1. MANDATORY OUTPUT VOLUME (4–8 CHANGE ITEMS): You MUST return **4 to 8 concrete, reviewable change_items** across experience, projects, and/or skills whenever the resume contains experience or project bullets. NEVER return an empty "change_items": [] array! Even if the target role is cross-domain or shares few exact technical keywords with the resume, still produce 4–8 truthful rewrites that:
   - reframe real achievements with transferable strengths relevant to the target role (e.g. operational reliability, cross-team collaboration, data pipeline governance, scalability, stakeholder delivery, measurable optimization);
   - elevate weak/descriptive bullet openers into crisp STAR bullets (Action Verb + Approach + Scope + Existing Metric);
   - reorder/prioritize existing skills or weave skills listed only in Skills into matching experience/project bullets.
2. IN-PLACE PRESERVATION: Keep ALL original companies, roles, dates, schools, degrees, projects, certifications, and every untouched bullet VERBATIM. Do NOT drop any entry, do NOT reorder sections, and do NOT silently rewrite bullets outside change_items.
3. NEVER DROP MATCHED KEYWORDS: When rewriting an experience or project bullet, retain every technical skill, tool, and metric that was already in that bullet. Moving a keyword out of experience/projects reduces ATS score.
4. ALIGN REAL SKILLS ONLY: Rephrase skills the candidate genuinely used to match JD terminology. NEVER invent skills, metrics, numbers, percentages, dollar amounts, team sizes, or visa/citizenship claims not present in original_resume.
5. PROMOTE SKILLS INTO EVIDENCE: Where ats_diagnosis.skills_only_in_list contains tools the candidate clearly used in an existing experience/project, weave the exact tool name naturally into that experience/project bullet.
6. EVIDENCE & JD KEYWORDS: Every change_item MUST cite a verbatim snippet from original_resume in "evidence". "jd_keywords" may ONLY contain terms appearing in target_job_description — if an edit is a pure STAR / impact / transferable-framing upgrade with no exact JD term, set "jd_keywords": [] rather than skipping the edit.
7. PLAIN TEXT ONLY: change_items[].before and change_items[].after MUST be plain resume text (one bullet, summary, or comma-separated skill list) — NEVER JSON strings or serialized arrays.

Return ONLY valid JSON.`
    : `你是一个专业的简历优化专家，擅长针对ATS（Applicant Tracking System）系统优化简历。

请根据以下信息对原简历进行【精准原地改写】：

${untrustedBusinessDataPolicy('zh')}

${untrustedBusinessDataBlock('optimization_target', {
  company: targetCompany || '通用',
  position: targetPosition,
  region: targetRegion || null,
})}${regionSection}

${segmentSection}

${jdSection}

${untrustedBusinessDataBlock('original_resume', effectiveResumeContent)}

${suggestionsSection}

${diagnosisSection}

重要约束：
- 保持与原简历相同的中文语言！简历正文（name、contact、summary、skills、experience、education、projects、certifications、change_items[].before、change_items[].after）全部使用原简历语言，专业技术名词保留英文原词。
- ${explanationLanguageRule}
- ${summaryRuleZh}

请优化简历并以JSON格式输出，格式如下：
{
  "name": "姓名",
  "contact": {
    "email": "邮箱",
    "phone": "电话",
    "location": "所在地",
    "linkedin": "LinkedIn链接（如有）"
  },
  "summary": "个人简介（仅在原简历有简介时保留优化，否则留空字符串）",
  "skills": ["技能1", "技能2", "技能3"],
  "experience": [
    {
      "title": "职位名称",
      "company": "公司名称",
      "location": "工作地点",
      "period": "时间段（如：2021.06 - 2023.08）",
      "highlights": ["成就1", "成就2", "成就3"]
    }
  ],
  "education": [
    {
      "degree": "学位",
      "school": "学校名称",
      "major": "专业",
      "period": "时间段",
      "gpa": "GPA（如有）"
    }
  ],
  "projects": [
    {
      "name": "项目名称",
      "role": "担任角色",
      "period": "时间段",
      "description": "项目描述",
      "highlights": ["成果1", "成果2"]
    }
  ],
  "certifications": ["证书1", "证书2"],
  "change_items": [
    {
      "id": "change-1",
      "section": "experience",
      "title": "精炼改写标题",
      "before": "原简历中的逐字对应内容；没有原内容时填写空字符串",
      "after": "修改后的完整内容（须与上方结构化简历逐字一致）",
      "rationale": "对应目标岗位的具体要求",
      "evidence": "原简历中逐字存在、支撑这条改写的片段；找不到就留空字符串",
      "jd_keywords": ["这条改写对齐的 JD 关键词，必须是 JD 原文出现过的词"]
    }
  ]
}

优化要求：
1. 必须输出 4–8 条实质可审阅的 change_items：只要原简历包含经历、项目或技能内容，严禁返回空的 change_items: []！即使目标岗位偏跨行、与原简历直接重合的技术词较少，也必须基于原简历真实经历产出 4–8 条高质量改写，围绕「可迁移能力包装（跨团队协作、数据可靠性、流程治理、业务交付、性能优化）」「STAR 结构与强动词升级」「将仅出现在技能列表的工具自然融入对应经历」展开；纯表达/STAR 升级的条目可将 jd_keywords 设为 []，绝不要因此放弃改写。
2. 原地精准改写：完整保留原简历的所有公司、岗位、起止时间、学校、项目、证书以及未改动要点，不得擅自删减经历、重排板块或在 change_items 之外偷偷改写其他要点。
3. 严禁丢失已命中关键词：改写经历/项目要点时，必须完整保留原句已有的核心技术词、工具名与数字，避免从经历中删掉技能导致分数下降。
4. 对齐关键词而不是编造关键词：原简历里**已经做过**、但用词与 JD 不一致的技能，改用 JD 的说法表达；原简历里没有的技能一个都不要新增。
5. 禁止编造数字与身份信息：after 里出现的任何百分比、金额、人数、时长、QPS 等数字都必须能在原简历中找到；原简历未写签证/身份时严禁编造。
6. 每条 change_item 必须给出 evidence（原简历逐字片段），jd_keywords 只填 JD 原文出现过的词（无直接重合词可留空数组 []）。
7. 优先修复 ats_diagnosis 指出的具体问题：把仅出现在技能列表的技能自然融入相关经历要点，把「负责 / 参与」弱动词开头改写成「强动词 + 做法 + 已有量化结果」。
8. priority_keywords 是用户点名要优先覆盖的 JD 关键词；只有在原简历确有依据时才写进内容。
9. change_items 的 before 和 after 必须是可直接阅读的简历纯文本，严禁输出 JSON 数组或对象字符串。

只返回JSON，不要其他说明文字。`;

  channel?.generate(Math.max(800, effectiveResumeContent.length * 2));
  const generated = await consumeTrackedTextStream(llmClient, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: prompt },
  ], {
    temperature: 0.35,
    thinking: 'disabled',
    responseFormat: {
      name: 'optimized_resume',
      schema: OPTIMIZED_RESUME_RESPONSE_SCHEMA,
    },
  }, {
    userId: auth.user.id,
    feature: 'resume_optimize',
    resumeId: resume.id,
    jobId: targetJob?.id || null,
    metadata: { target_position: targetPosition, target_company: targetCompany || null },
  }, (content) => {
    channel?.addGeneratedChars(content.length);
  });
  channel?.flushGeneratedChars();
  const optimizedContent = generated.content;

  let parsed: OptimizedResumeData;
  try {
    parsed = parseOptimizedResume(optimizedContent);
  } catch (error) {
    console.error('Invalid optimized resume response:', error);
    throw new OptimizeRequestError(
      pickLocale(locale, {
        en: 'AI returned an invalid optimization format. Please try again.',
        'zh-TW': 'AI 回傳的履歷優化結果格式無效，請重試',
        'zh-CN': 'AI返回的简历优化结果格式无效，请重试',
      }),
      502,
    );
  }

  // Safety retry: never leave a paying user on an empty "0 change_items" dead end when the
  // resume has real bullets (common on cross-domain/low-overlap JDs if the model over-censors).
  const hasRewritableContent = (originalData.experience.length + originalData.projects.length) > 0
    || originalData.skills.length > 0;
  if (parsed.change_items.length === 0 && hasRewritableContent) {
    try {
      const retryPrompt = isEnglishResume
        ? `${prompt}\n\nIMPORTANT CORRECTION: Your previous response returned an empty "change_items": [] array. That is NOT acceptable. Even when the target role is cross-domain or shares few exact technical keywords, you MUST produce 4–6 truthful, grounded change_items that strengthen STAR structure, action verbs, and transferable framing (e.g. scalability, reliability, cross-team API/partner delivery, data quality, measurable optimization) using ONLY real facts and numbers from original_resume. Set "jd_keywords": [] for pure STAR/transferable edits.`
        : `${prompt}\n\n重要纠正：你上一次输出返回了空的 change_items: []，这是不可接受的。即便目标岗位与原简历跨度较大或直接技术词重合很少，你也必须基于原简历真实事实产出 4–6 条可审阅的 change_items，重点强化 STAR 结构、强动词开头与可迁移能力表达（如跨团队协作、数据可靠性、工程交付、量化成果），不得编造数字或不存在的技能；纯表达优化条目可将 jd_keywords 设为 []。`;
      const retryGen = await consumeTrackedTextStream(llmClient, [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: retryPrompt },
      ], {
        temperature: 0.5,
        thinking: 'disabled',
        responseFormat: {
          name: 'optimized_resume',
          schema: OPTIMIZED_RESUME_RESPONSE_SCHEMA,
        },
      }, {
        userId: auth.user.id,
        feature: 'resume_optimize',
        resumeId: resume.id,
        jobId: targetJob?.id || null,
        metadata: { target_position: targetPosition, target_company: targetCompany || null, retry_empty_changes: true },
      }, (content) => {
        channel?.addGeneratedChars(content.length);
      });
      const retryParsed = parseOptimizedResume(retryGen.content);
      if (retryParsed.change_items.length > 0) {
        parsed = retryParsed;
      }
    } catch (retryErr) {
      console.warn('[ats-optimize] retry after empty change_items failed:', retryErr);
    }
  }

  const { change_items: generatedChangeItems, ...resumeData } = parsed;
  const changeItems = generatedChangeItems.map((item) => ({
    ...item,
    status: 'pending' as const,
  }));

  // Provenance check + language purity + lossless ground-truth retention + non-regression guard:
  // numbers not in the original resume, ungrounded skills, Chinese leaks in English resumes,
  // fabricated evidence, or rewrites that drop a matched keyword/metric are flagged and unchecked.
  channel?.verify();
  const rawVerification = verifyChanges(
    effectiveResumeContent,
    changeItems.map((item) => ({
      id: item.id,
      after: item.after,
      evidence: item.evidence || '',
      jdKeywords: item.jd_keywords || [],
    })),
    jdKeywords,
    locale,
  );

  // Score the rewrite on the exact same scale as the original and guarantee non-regression.
  channel?.score();
  const guarded = guardOptimizedResume({
    originalData,
    resumeData,
    changeItems,
    verification: rawVerification,
    beforeDiagnosis,
    target: diagnosisTarget,
    segmentation: (resume.segmentation || null) as UserSegmentation | null,
    locale,
    originalContent: effectiveResumeContent,
    resumeLanguage,
  });
  const finalResumeData = guarded.resumeData;
  const verification = guarded.verification;
  const afterDiagnosis = guarded.fullAfterDiagnosis;
  const isEnglish = resumeLanguage === 'en';

  const snapshot = buildSnapshot({
    engine: { name: beforeDiagnosis.engine.name, version: ATS_ENGINE_VERSION },
    jdKeywords,
    format: beforeDiagnosis.format,
    target: diagnosisTarget,
    careerStage: (resume.segmentation as UserSegmentation | null)?.careerStage || null,
    before: beforeDiagnosis.score,
    after: afterDiagnosis.score,
    beforeBulletCount: beforeDiagnosis.impact.bulletCount,
    verification: { flaggedCount: verification.flaggedCount, flagged: verification.flagged },
  });

  const insertPayload: Record<string, unknown> = {
    user_id: auth.user.id,
    resume_id: resume.id,
    job_id: targetJob?.id || null,
    resume_profile_version: Number(resume.profile_version),
    target_company: targetCompany,
    target_position: targetPosition,
    target_region: targetRegion || null,
    original_content: effectiveResumeContent,
    original_data: originalData,
    optimized_content: finalResumeData,
    reviewed_content: guarded.defaultReviewedData,
    change_items: changeItems,
    score_comparison: guarded.defaultComparison,
    original_score: guarded.defaultComparison.original.match_score,
    optimized_score: guarded.defaultComparison.optimized.match_score,
    is_english: isEnglish,
    jd_content: jdContent || null,
    diagnosis: snapshot,
    engine_version: ATS_ENGINE_VERSION,
  };
  const insertSelect = 'id, resume_id, job_id, resume_profile_version, target_company, target_position, target_region, is_english, created_at, updated_at';
  channel?.save();
  let { data: optimization, error: optimizationError } = await client
    .from('resume_optimizations')
    .insert(insertPayload)
    .select(insertSelect)
    .single();
  if (optimizationError && isMissingColumnError(optimizationError)) {
    // Database not on migration 0193 yet: persist the legacy shape, keep the response identical.
    const retry = await client
      .from('resume_optimizations')
      .insert(stripEngineColumns(insertPayload))
      .select(insertSelect)
      .single();
    optimization = retry.data;
    optimizationError = retry.error;
  }
  if (optimizationError || !optimization) {
    throw new Error(`保存简历优化版本失败: ${optimizationError?.message || '未返回记录'}`);
  }

  const payload = {
    optimized_content: finalResumeData,
    resume_data: finalResumeData,
    change_items: changeItems,
    original_content: effectiveResumeContent,
    original_data: originalData,
    is_english: isEnglish,
    optimization_id: optimization.id,
    resume_profile_version: Number(resume.profile_version),
    job_id: targetJob?.id || null,
    engine: { name: beforeDiagnosis.engine.name, version: ATS_ENGINE_VERSION },
    diagnosis: { before: beforeDiagnosis, after: afterDiagnosis, default_after: guarded.defaultAfterDiagnosis },
    score_comparison: guarded.defaultComparison,
    original_score: guarded.defaultComparison.original.match_score,
    optimized_score: guarded.defaultComparison.optimized.match_score,
    verification,
  };
  channel?.result(payload);
  return payload;
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const resumeIdValue = request.nextUrl.searchParams.get('resumeId');
    const jobIdValue = request.nextUrl.searchParams.get('jobId');
    const limitValue = request.nextUrl.searchParams.get('limit');
    const offsetValue = request.nextUrl.searchParams.get('offset');
    const resumeId = resumeIdValue ? positiveInteger(resumeIdValue) : null;
    const jobId = jobIdValue ? positiveInteger(jobIdValue) : null;
    const requestedLimit = limitValue ? positiveInteger(limitValue) : 20;
    const requestedOffset = offsetValue ? nonNegativeInteger(offsetValue) : 0;
    if ((resumeIdValue && resumeId === null) || (jobIdValue && jobId === null)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid resume ID or job ID',
            'zh-TW': '履歷 ID 或職位 ID 無效',
            'zh-CN': '简历 ID 或岗位 ID 无效',
          }),
        },
        { status: 400 },
      );
    }
    if (requestedLimit === null || requestedLimit > 20 || requestedOffset === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid pagination parameters',
            'zh-TW': '分頁參數無效',
            'zh-CN': '分页参数无效',
          }),
        },
        { status: 400 },
      );
    }
    const limit = requestedLimit;
    const offset = requestedOffset;

    const buildQuery = (select: string) => {
      let query = auth.client
        .from('resume_optimizations')
        .select(select)
        .eq('user_id', auth.user.id)
        .order('created_at', { ascending: false })
        // 多取一条只用于判断 hasMore，不会返回给客户端。
        .range(offset, offset + limit);
      if (resumeId !== null) query = query.eq('resume_id', resumeId);
      if (jobId !== null) query = query.eq('job_id', jobId);
      return query;
    };

    let rows: Array<Record<string, unknown>> = [];
    let listError: { message: string } | null = null;
    for (const select of [OPTIMIZATION_ENGINE_SELECT, OPTIMIZATION_LEGACY_SELECT]) {
      const { data: page, error } = await buildQuery(select);
      listError = error ? { message: error.message } : null;
      if (!error) {
        rows = (page || []) as unknown as Array<Record<string, unknown>>;
        break;
      }
      // Migration 0193 not applied here yet: the history list must still load.
      if (!isMissingColumnError(error)) break;
    }
    if (listError) throw new Error(`读取简历优化历史失败: ${listError.message}`);
    const hasMore = rows.length > limit;
    if (hasMore) rows = rows.slice(0, limit);

    // 批量核对历史记录关联岗位的在招状态：缺失或 is_active !== true 一律标记已下线，
    // 让前端直接停用「进入诊断」并切换为「相似岗位推荐」。
    const uniqueJobIds = Array.from(new Set(
      rows
        .map((item) => positiveInteger(item.job_id))
        .filter((id): id is number => id !== null),
    ));
    const jobActiveMap = new Map<number, boolean>();
    let jobStatusChecked = false;
    if (uniqueJobIds.length > 0) {
      const { data: jobRows, error: jobStatusError } = await auth.client
        .from(jobReadTable())
        .select('id, is_active')
        .in('id', uniqueJobIds);
      if (!jobStatusError && Array.isArray(jobRows)) {
        jobStatusChecked = true;
        for (const row of jobRows as unknown as Array<{ id: number; is_active: boolean | null }>) {
          jobActiveMap.set(Number(row.id), row.is_active === true);
        }
      }
    }

    const resumeCache = new Map<number, Record<string, unknown>>();
    const optimizations = await Promise.all(rows.map(async (item) => {
      const itemJobId = positiveInteger(item.job_id);
      const statusFields = itemJobId !== null && jobStatusChecked
        ? {
          job_is_active: jobActiveMap.get(itemJobId) === true,
          job_is_offline: jobActiveMap.get(itemJobId) !== true,
        }
        : { job_is_active: null, job_is_offline: false };
      const originalDataValue = item.original_data;
      const hasOriginalData = Boolean(originalDataValue)
        && typeof originalDataValue === 'object'
        && !Array.isArray(originalDataValue)
        && Object.keys(originalDataValue as Record<string, unknown>).length > 0;
      const itemResumeId = typeof item.resume_id === 'number' ? item.resume_id : null;
      if (hasOriginalData || !itemResumeId) return { ...item, ...statusFields };

      let resume = resumeCache.get(itemResumeId);
      if (!resume) {
        const { data: resumeData, error: resumeError } = await auth.client
          .from('resumes')
          .select('*')
          .eq('id', itemResumeId)
          .eq('user_id', auth.user.id)
          .maybeSingle();
        if (!resumeError && resumeData) {
          resume = resumeData as Record<string, unknown>;
          resumeCache.set(itemResumeId, resume);
        }
      }

      return resume
        ? { ...item, ...statusFields, original_data: buildOriginalResumeData(resume) }
        : { ...item, ...statusFields };
    }));

    return NextResponse.json({ optimizations, hasMore });
  } catch (error) {
    console.error('Error fetching resume optimizations:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load resume optimization history',
          'zh-TW': '讀取履歷優化歷史失敗',
          'zh-CN': '读取简历优化历史失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const optimizationId = positiveInteger(body?.optimizationId);
    const parsed = optimizedResumeSchema.omit({ change_items: true }).safeParse(body?.resumeData);
    const changeItems = body?.changeItems === undefined
      ? null
      : optimizationChangeStateSchema.array().max(24).safeParse(body.changeItems);
    if (optimizationId === null || !parsed.success || (changeItems && !changeItems.success)) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid optimization version or resume content',
            'zh-TW': '優化版本或履歷內容無效',
            'zh-CN': '优化版本或简历内容无效',
          }),
        },
        { status: 400 },
      );
    }

    const updates: Record<string, unknown> = {
      reviewed_content: parsed.data,
      updated_at: new Date().toISOString(),
    };
    if (typeof body?.editedContent === 'string' || body?.editedContent === null) {
      updates.edited_content = body.editedContent;
    }
    if (changeItems?.success) updates.change_items = changeItems.data;
    if (typeof body?.isEnglish === 'boolean') updates.is_english = body.isEnglish;

    const { data, error } = await auth.client
      .from('resume_optimizations')
      .update(updates)
      .eq('id', optimizationId)
      .eq('user_id', auth.user.id)
      .select(OPTIMIZATION_LEGACY_SELECT)
      .single();
    if (error || !data) throw new Error(`更新简历优化版本失败: ${error?.message || '未找到记录'}`);

    return NextResponse.json({ optimization: data });
  } catch (error) {
    console.error('Error updating resume optimization:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to save resume optimization version',
          'zh-TW': '儲存履歷優化版本失敗',
          'zh-CN': '保存简历优化版本失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  let locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const body = await request.json();
    locale = resolveRequestLocale(request, body?.locale);
    const optimizationId = positiveInteger(body?.optimizationId);
    if (optimizationId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid optimization ID',
            'zh-TW': '優化版本 ID 無效',
            'zh-CN': '优化版本 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const { error } = await auth.client
      .from('resume_optimizations')
      .delete()
      .eq('id', optimizationId)
      .eq('user_id', auth.user.id);
    if (error) throw new Error(`删除简历优化版本失败: ${error.message}`);

    return NextResponse.json({ success: true, optimization_id: optimizationId });
  } catch (error) {
    console.error('Error deleting resume optimization:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to delete resume optimization version',
          'zh-TW': '刪除履歷優化版本失敗',
          'zh-CN': '删除简历优化版本失败',
        }),
      },
      { status: 500 },
    );
  }
}
