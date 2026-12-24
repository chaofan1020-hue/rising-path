import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import {
  buildNetworkingContext,
  generateNetworkingRecommendations,
  type NetworkingProgress,
} from '@/lib/networking-recommender';
import type { PlanLocale } from '@/lib/resume-types';
import { resolveActiveRegion } from '@/lib/user-region';
import { creditResponse, withCreditCharge } from '@/lib/credits';
import { getUserResume } from '@/lib/resume-selection';

function normalizeLocale(value: unknown): PlanLocale {
  if (value === 'zh-TW' || value === 'en') return value;
  return 'zh-CN';
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse();
    const rateLimit = await consumeAuthRateLimit(`networking-rec:user:${auth.user.id}`, 5, 600, 900);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Networking 建议生成过于频繁，请稍后再试' },
        { status: 429, headers: { 'Retry-After': String(Math.max(rateLimit.retryAfterSeconds, 60)) } },
      );
    }
    const client = auth.client;
    const body = await request.json() as { lang?: unknown; resumeId?: unknown };
    const lang = normalizeLocale(body.lang);

    const resume = await getUserResume(client, auth.user.id, body.resumeId);
    if (body.resumeId != null && !resume) return NextResponse.json({ error: '简历不存在或无权使用' }, { status: 404 });

    const { data: favorites } = await client
      .from('favorites')
      .select('job_id, jobs:jobs_v3!inner(company)')
      .eq('user_id', auth.user.id);
    const favoriteCompanies = (favorites || [])
      .map((row) => {
        const job = Array.isArray(row.jobs) ? row.jobs[0] : row.jobs;
        return typeof job?.company === 'string' ? job.company : '';
      })
      .filter(Boolean) as string[];

    const { data: interviews } = await client
      .from('interview_sessions')
      .select('target_company')
      .eq('user_id', auth.user.id)
      .not('target_company', 'is', null);
    const interviewCompanies = (interviews || [])
      .map((row) => typeof row.target_company === 'string' ? row.target_company : '')
      .filter(Boolean) as string[];

    const { data: userProfile } = await client
      .from('profiles')
      .select('preferred_region')
      .eq('id', auth.user.id)
      .maybeSingle();

    const segmentation = resume?.segmentation as Parameters<typeof buildNetworkingContext>[0]['segmentation'];
    const profile = resume?.profile as Parameters<typeof buildNetworkingContext>[0]['profile'];
    const region = resolveActiveRegion(userProfile?.preferred_region, {
      profile,
      segmentation,
      segmentation_overrides: resume?.segmentation_overrides,
    });
    const context = buildNetworkingContext({
      profile,
      segmentation,
      region,
      favoriteCompanies,
      interviewCompanies,
    });

    const recommendations = await withCreditCharge(
      {
        userId: auth.user.id,
        metric: 'networking_recommendation',
        units: 5,
        bizType: 'resume',
        bizId: resume?.id ?? null,
        reason: 'Networking 人脉建议（完整 5 阶段）',
        metadata: { feature: 'networking_recommendation', stages: 5, region, language: lang },
      },
      () => generateNetworkingRecommendations(context, lang, auth.user.id),
    );

    const currentProfile = (resume?.profile || {}) as Record<string, unknown>;
    const current = (currentProfile.networkingProgress || {
      stage: 1,
      completedMilestones: [],
      recommendations: {},
      updatedAt: '',
    }) as NetworkingProgress;
    const progress: NetworkingProgress = {
      ...current,
      stage: 1,
      recommendations,
      region,
      updatedAt: new Date().toISOString(),
    };
    if (resume?.id) {
      await client
        .from('resumes')
        .update({
          profile: { ...currentProfile, networkingProgress: progress },
          updated_at: new Date().toISOString(),
        })
        .eq('id', resume.id)
        .eq('user_id', auth.user.id);
    }

    return NextResponse.json({
      recommendation: recommendations[String(progress.stage)] || recommendations['1'],
      recommendations,
      context,
      progress,
    });
  } catch (error) {
    const creditError = creditResponse(error);
    if (creditError) return creditError;
    console.error('Error generating networking recommendations:', error);
    return NextResponse.json({ error: '生成 Networking 建议失败' }, { status: 500 });
  }
}
