import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { jobReadTable } from '@/lib/job-read-source';
import { jobTypesForCareerStage } from '@/lib/ai-match-filters';
import type { RecommendationCandidateRow } from '@/lib/job-recommendations';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';
import { requireConfirmedResume } from '@/lib/resume-access';
import { evaluateSingleJobMatchV2 } from '@/lib/single-job-match-v2';
import type { CareerStage, ResumeProfile, UserSegmentation } from '@/lib/resume-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const SINGLE_JOB_COLUMNS =
  'id,title,company,region,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,experience_text,description,requirements,sponsorship,valid_through,salary_range,created_at,is_active,is_closed';

function positiveInteger(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * GET /api/ai/match?jobId=<id>&resumeId=<id>
 *
 * R-4b · Single-job deterministic evaluation unified on the v2 engine.
 * Free, zero LLM, zero credits, and 1:1 aligned with GET /api/jobs/recommendations.
 */
export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const jobId = positiveInteger(request.nextUrl.searchParams.get('jobId'));
    const resumeId = positiveInteger(request.nextUrl.searchParams.get('resumeId'));
    if (resumeId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'A valid resume ID is required',
            'zh-TW': '履歷 ID 必須有效',
            'zh-CN': '简历 ID 必须有效',
          }),
        },
        { status: 400 },
      );
    }
    if (jobId === null) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Batch AI match history has been retired. Use GET /api/jobs/recommendations for free recommendations, or pass jobId for a single-job evaluation.',
            'zh-TW': '批次 AI 選崗歷史已下線，請使用 GET /api/jobs/recommendations 取得免費為你推薦，或傳入 jobId 查看單崗評估',
            'zh-CN': '批量 AI 选岗历史已下线，请使用 GET /api/jobs/recommendations 获取免费为你推荐，或传入 jobId 查看单岗评估',
          }),
          code: 'AI_MATCH_BATCH_RETIRED',
          replacement: '/api/jobs/recommendations',
        },
        { status: 410 },
      );
    }

    const resumeAccess = await requireConfirmedResume(auth.client, resumeId, auth.user.id, locale);
    if (!resumeAccess.ok) {
      return NextResponse.json({ error: resumeAccess.error }, { status: resumeAccess.status });
    }

    const profileVersion = Number(resumeAccess.resume.profile_version);
    const profile = (resumeAccess.resume.profile || null) as ResumeProfile | null;
    const segmentation = (resumeAccess.resume.segmentation || null) as UserSegmentation | null;

    const { data: jobRow, error: jobError } = await auth.client
      .from(jobReadTable())
      .select(SINGLE_JOB_COLUMNS)
      .eq('id', jobId)
      .maybeSingle();

    if (jobError) {
      throw new Error(`读取岗位失败: ${jobError.message}`);
    }
    if (!jobRow) {
      return NextResponse.json({ match: null, resume_profile_version: profileVersion });
    }

    const stage = (segmentation?.careerStage || null) as CareerStage | null;
    const jobTypes = jobTypesForCareerStage(stage);
    const match = evaluateSingleJobMatchV2(
      jobRow as unknown as RecommendationCandidateRow,
      { profile, segmentation, jobTypes },
      profileVersion,
      locale,
    );

    return NextResponse.json(
      {
        match,
        resume_profile_version: profileVersion,
      },
      {
        headers: { 'Cache-Control': 'private, no-store' },
      },
    );
  } catch (error) {
    console.error('[SingleJobMatchV2] GET failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load job match evaluation',
          'zh-TW': '讀取單崗評分失敗',
          'zh-CN': '读取单岗评分失败',
        }),
      },
      { status: 500 },
    );
  }
}

/**
 * POST /api/ai/match — retired under R-4 (replaced by free GET /api/jobs/recommendations).
 */
export async function POST(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  return NextResponse.json(
    {
      error: pickLocale(locale, {
        en: 'Batch AI matching has been retired. Use the free Recommended Jobs feed in the jobs list instead.',
        'zh-TW': '批次 AI 選崗與付費選崗報告已下線，請在職位列表使用免費的「為你推薦」',
        'zh-CN': '批量 AI 选岗与付费选岗报告已下线，请在岗位列表使用免费的「为你推荐」',
      }),
      code: 'AI_MATCH_BATCH_RETIRED',
      replacement: '/api/jobs/recommendations',
    },
    { status: 410 },
  );
}
