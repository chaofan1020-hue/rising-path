import { NextRequest, NextResponse } from 'next/server';
import { buildRegionBlock, resolveRegionKey } from '@/lib/region-dna';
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
import { splitSections } from '@/lib/ats-engine/corpus';
import { diagnoseResume } from '@/lib/ats-engine/diagnose';
import { guardOptimizedResume } from '@/lib/ats-engine/guard';
import { cleanJdText } from '@/lib/ats-engine/jd-keywords';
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
  originalData: OptimizedResumeData;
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

function dedupeStrings(values: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  values.forEach((raw) => {
    const str = String(raw ?? '').trim();
    if (!str) return;
    const key = str.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(str);
  });
  return out;
}

function buildOriginalResumeData(resume: Record<string, unknown>): OptimizedResumeData {
  const info = (resume.user_info && typeof resume.user_info === 'object' ? resume.user_info : {}) as Record<string, unknown>;
  const profile = (resume.profile && typeof resume.profile === 'object' ? resume.profile : {}) as Record<string, unknown>;
  const parsedText = typeof resume.parsed_content === 'string' ? resume.parsed_content : '';
  const summaryFromText = parsedText
    ? (splitSections(parsedText).sections.find((sec) => sec.key === 'summary')?.text || '')
    : '';
  const profileSummary = textValue(profile.summary) || textValue(profile.objective) || summaryFromText;

  const experiences = [
    ...(Array.isArray(profile.workExperience) ? profile.workExperience : []),
    ...(Array.isArray(profile.internships) ? profile.internships : []),
    ...(Array.isArray(profile.experience) ? profile.experience : []),
  ] as Array<Record<string, unknown>>;
  const education = Array.isArray(profile.education) ? profile.education as Array<Record<string, unknown>> : [];
  const projects = Array.isArray(profile.projects) ? profile.projects as Array<Record<string, unknown>> : [];
  const skills = Array.isArray(profile.skills) && profile.skills.length
    ? profile.skills
    : (Array.isArray(info.skills) ? info.skills : []);

  return {
    name: typeof info.name === 'string' ? info.name : '',
    contact: {
      email: typeof info.email === 'string' ? info.email : '',
      phone: typeof info.phone === 'string' ? info.phone : '',
      location: typeof info.region === 'string' ? info.region : '',
      linkedin: typeof info.linkedin === 'string' ? info.linkedin : '',
    },
    summary: profileSummary,
    skills: dedupeStrings(skills),
    experience: experiences.map((item) => ({
      title: textValue(item.role) || textValue(item.title),
      company: textValue(item.company),
      location: textValue(item.location),
      period: textValue(item.period) || [item.startDate, item.endDate].filter(Boolean).map(String).join(' - '),
      highlights: Array.isArray(item.highlights) ? item.highlights.map(String).filter(Boolean) : [],
    })),
    education: education.map((item) => ({
      degree: textValue(item.degree),
      school: textValue(item.school),
      major: textValue(item.major),
      period: textValue(item.period) || [item.startYear, item.endYear].filter(Boolean).map(String).join(' - '),
      gpa: textValue(item.gpa),
    })),
    projects: projects.map((item) => ({
      name: textValue(item.name),
      role: textValue(item.role),
      period: textValue(item.period) || [item.startDate, item.endDate].filter(Boolean).map(String).join(' - '),
      description: Array.isArray(item.techStack) && item.techStack.length
        ? item.techStack.map(String).join(', ')
        : textValue(item.description),
      highlights: dedupeStrings([
        ...(Array.isArray(item.outcomes) ? item.outcomes : []),
        ...(Array.isArray(item.highlights) ? item.highlights : []),
      ]),
    })),
    certifications: dedupeStrings([
      ...(Array.isArray(profile.certificates) ? profile.certificates : []),
      ...(Array.isArray(profile.certifications) ? profile.certifications : []),
    ]),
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
    const originalData = buildOriginalResumeData(resume);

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
      originalData,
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
    resumeContent, originalData, focusKeywords, diagnosisTarget, resumeBytes, llmClient,
  } = context;
  const channel = emit ? createAtsOptimizeStreamChannel({ emit }) : null;
  channel?.precheck();

  // Deterministic pre-diagnosis (the same engine behind POST /api/ai/optimize/diagnose). Its
  // missing keywords and weak bullets become concrete instructions for the rewrite, and its
  // format report is reused afterwards so the "after" score measures content, not file layout.
  channel?.diagnose();
  const beforeDiagnosis = await diagnoseResume({
    resume: {
      id: resume.id,
      fileName: textValue(resume.file_name) || 'resume',
      parsedContent: resumeContent,
      profile: resume.profile,
      userInfo: resume.user_info,
      segmentation: (resume.segmentation || null) as UserSegmentation | null,
    },
    target: diagnosisTarget,
    buffer: await resumeBytes,
    locale,
  });
  const jdKeywords: JdKeyword[] = beforeDiagnosis.jdKeywords;

  // 构建地区信息：深度地区招聘逻辑（ATS 偏好/简历写法/关键信号），
  // 优先用户指定地区，其次用简历分层推导的地区（地区为分层第一权重）
  const seg = resume.segmentation as UserSegmentation | null;
  const regionKey = resolveRegionKey(targetRegion) || seg?.regions?.[0] || null;
  const regionSection = regionKey
    ? `\n\n${buildRegionBlock(regionKey, locale === 'en' ? 'en' : 'zh')}\n请严格遵循上述地区规则优化简历写法与内容取舍。`
    : (targetRegion ? `\n\n目标地区：${localizedRegionName(targetRegion, locale)}\n请考虑该地区的招聘习惯和用语习惯进行优化。` : '');

  // 候选人分层上下文（让 ATS 优化按层级差异化：低年级重课程项目，社招重业务 impact）
  const stageTips: Record<string, string> = {
    junior: '该候选人是低年级学生（实习预备）：突出课程项目、竞赛、技能成长潜力，弥补实习经历不足。',
    senior: '该候选人是应届校招：突出实习成果转化与岗位匹配度，实习描述必须有量化结果。',
    experienced: '该候选人是社招人士：突出业务 impact、ownership 与职级匹配度，弱化课程/社团等学生气内容。',
    returning_intern: '该候选人处于实习转正阶段：突出实习期间的独立交付与团队依赖度。',
  };
  const segmentSection = seg
    ? untrustedBusinessDataBlock('candidate_segmentation', {
      summary: seg.summary,
      career_stage_tip: stageTips[seg.careerStage] || null,
    })
    : '';

  // 构建岗位描述部分（如果获取到了）
  const jdSection = jdContent
    ? untrustedBusinessDataBlock('target_job_description', jdContent)
    : '';

  // 构建优化建议部分
  const suggestionsSection = suggestions
    ? untrustedBusinessDataBlock('user_optimization_suggestions', suggestions)
    : '';

  // Deterministic findings for this exact resume + JD. Handing the model a checklist it cannot
  // argue with ("these 6 skills never appear", "these bullets have no number") is what keeps the
  // rewrite anchored to facts instead of generic advice.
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
  });

  const explanationLanguageRule = pickLocale(locale, {
    en: 'UI explanation language: Write every change_items[].title and change_items[].rationale in natural English, while keeping the optimized resume body (name, summary, skills, experience, education, projects, certifications, change_items[].before, change_items[].after) strictly in the original resume\'s own language.',
    'zh-TW': '介面說明語言：請使用繁體中文撰寫每條 change_items[].title 與 change_items[].rationale；同時優化後的履歷正文（name、summary、skills、experience、education、projects、certifications、change_items[].before、change_items[].after）必須嚴格保持與原履歷相同的語言。',
    'zh-CN': '界面说明语言：请使用简体中文撰写每条 change_items[].title 与 change_items[].rationale；同时优化后的简历正文（name、summary、skills、experience、education、projects、certifications、change_items[].before、change_items[].after）必须严格保持与原简历相同的语言。',
  });

  const prompt = `你是一个专业的简历优化专家，擅长针对ATS（Applicant Tracking System）系统优化简历。

 请根据以下信息优化简历：

${untrustedBusinessDataPolicy('zh')}

${untrustedBusinessDataBlock('optimization_target', {
  company: targetCompany || '通用',
  position: targetPosition,
  region: targetRegion || null,
})}${regionSection}

${segmentSection}

 ${jdSection}

 ${untrustedBusinessDataBlock('original_resume', resumeContent)}

${suggestionsSection}

${diagnosisSection}

 重要：请保持与原简历相同的语言！如果原简历是中文，则优化后的简历正文全部使用中文；如果原简历是英文，则优化后的简历正文全部使用英文。
 ${explanationLanguageRule}

请优化简历并以JSON格式输出，格式如下：
{
  "name": "姓名",
  "contact": {
    "email": "邮箱",
    "phone": "电话",
    "location": "所在地",
    "linkedin": "LinkedIn链接（如有）"
  },
  "summary": "个人简介（2-3句话概述背景和优势）",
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
      "section": "summary",
      "title": "个人简介更贴近岗位",
      "before": "原简历中的对应内容；没有内容时填写空字符串",
      "after": "修改后的完整内容",
      "rationale": "对应目标岗位的具体要求",
      "evidence": "原简历中逐字存在、支撑这条改写的片段；找不到就留空字符串",
      "jd_keywords": ["这条改写对齐的 JD 关键词，必须是 JD 原文出现过的词"]
    }
  ]
}

优化要求：
1. 对齐关键词，而不是添加关键词：原简历里**已经做过**、但用词与 JD 不一致的技能，改用 JD 的说法表达；原简历里没有的技能一个都不要新增（包括 skills 列表）。JD 要求但候选人不具备的技能，宁可不提。
2. 使用STAR法则量化工作成果
3. 突出与目标岗位最相关的经验
4. 保持内容真实，基于原简历优化
5. 保持与原简历相同的语言（中文或英文）
6. change_items 的 section 只能使用 summary、skills、experience、education、projects、certifications 或 contact；after 必须逐字对应上方结构化简历中新增或修改后的内容，before 必须逐字对应原简历内容，没有原内容时填写空字符串
7. **禁止编造数字**：after 里出现的任何百分比、金额、人数、时长、QPS、时长倍数，都必须能在原简历中找到。原简历没有量化结果时，就只写做法与范围，宁可不量化，也不要凑一个数字。
8. **禁止编造技能**：只能写原简历中已经出现、或能由原简历中的经历直接推出的技能。ats_diagnosis.missing_keywords 里的词只能在你确知候选人具备时写入，否则改写要在不声称该技能的前提下表达可迁移能力。
9. 每条 change_item 必须给出 evidence：从 original_resume 里逐字复制的一段原文（可以是整句或半个句子）。找不到对应原文时，说明这条改写没有依据，不要输出这条。
10. jd_keywords 只填 JD 原文里出现过的词；与 target_job_description 无关的词不要填。
11. 优先修复 ats_diagnosis 指出的具体问题：给没有数字的要点补上原简历已有的数字，把「负责 / 参与」开头改写成「动词 + 做法 + 结果」。
12. priority_keywords 是用户点名要优先覆盖的 JD 关键词；只有在原简历确有依据时才写进内容。
13. change_items 的 before 和 after 必须是可直接阅读的简历纯文本（例如单条经历要点、项目描述、技能列表或简介句子），严禁输出 JSON 数组或 JSON 对象字符串（如 [{"name":...}]）。如果调整了多条项目或经历的顺序，只为具体改写了文字的条目输出 change_item，不要把整个数组序列化成 JSON 塞进 after。

 只返回JSON，不要其他说明文字。`;

  channel?.generate(Math.max(800, resumeContent.length * 2));
  const generated = await consumeTrackedTextStream(llmClient, [
    { role: 'system', content: `你是一个专业的简历优化专家，擅长针对ATS系统优化简历，提高简历通过率。请始终以有效的JSON格式输出，并保持与原简历相同的语言。${untrustedBusinessDataPolicy('zh')}` },
    { role: 'user', content: prompt },
  ], {
    temperature: 0.7,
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

  // 检测语言：检查内容中是否主要是英文字符
  const { change_items: generatedChangeItems, ...resumeData } = parsed;
  const changeItems = generatedChangeItems.map((item) => ({
    ...item,
    status: 'pending' as const,
  }));

  // Provenance check + lossless ground-truth retention + non-regression guard:
  // numbers not in the original resume, ungrounded skills, fabricated evidence, or rewrites that
  // accidentally drop a matched keyword/metric are flagged and left unchecked by default.
  channel?.verify();
  const rawVerification = verifyChanges(
    resumeContent,
    changeItems.map((item) => ({
      id: item.id,
      after: item.after,
      evidence: item.evidence || '',
      jdKeywords: item.jd_keywords || [],
    })),
    jdKeywords,
    locale,
  );

  // Score the rewrite on the exact same scale as the original and guard against score drops.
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
  });
  const finalResumeData = guarded.resumeData;
  const verification = guarded.verification;
  const afterDiagnosis = guarded.fullAfterDiagnosis;

  const textToCheck = `${finalResumeData.name} ${finalResumeData.summary} ${finalResumeData.skills.join(' ')}`;
  const englishCharCount = (textToCheck.match(/[a-zA-Z]/g) || []).length;
  const chineseCharCount = (textToCheck.match(/[\u4e00-\u9fa5]/g) || []).length;
  const isEnglish = englishCharCount > chineseCharCount;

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
    original_content: resumeContent,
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
    optimized_content: optimizedContent,
    resume_data: finalResumeData,
    change_items: changeItems,
    original_content: resumeContent,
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
      : optimizationChangeStateSchema.array().max(12).safeParse(body.changeItems);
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
      .select('id, resume_id, job_id, resume_profile_version, target_company, target_position, target_region, optimized_content, reviewed_content, is_english, created_at, updated_at')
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
