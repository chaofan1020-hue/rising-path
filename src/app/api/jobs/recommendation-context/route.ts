import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import {
  buildRecommendationContext,
  type ResumeContextInput,
} from '@/lib/job-recommendation-context';
import { getUserResume } from '@/lib/resume-selection';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse();

  const rawResumeId = request.nextUrl.searchParams.get('resumeId');
  if (rawResumeId !== null && rawResumeId.trim() !== '') {
    const parsed = Number(rawResumeId);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return NextResponse.json(
        { error: 'resumeId 必须为正整数', code: 'INVALID_RESUME_ID' },
        { status: 400 },
      );
    }
  }

  try {
    const resume = await getUserResume(auth.client, auth.user.id, rawResumeId);
    const context = buildRecommendationContext(resume as ResumeContextInput | null);
    return NextResponse.json(context, {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[RecommendationContext] failed:', error);
    return NextResponse.json(
      { error: '读取简历筛选上下文失败', code: 'RECOMMENDATION_CONTEXT_ERROR' },
      { status: 500 },
    );
  }
}
