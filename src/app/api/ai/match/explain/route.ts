import { NextRequest, NextResponse } from 'next/server';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export const runtime = 'nodejs';

/**
 * POST /api/ai/match/explain — retired under R-4 (replaced by deterministic
 * reasons/gap in free GET /api/jobs/recommendations and GET /api/ai/match?jobId=).
 */
export async function POST(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  return NextResponse.json(
    {
      error: pickLocale(locale, {
        en: 'Paid AI match explanations have been retired. Use the free Recommended Jobs feed and single-job evaluation instead.',
        'zh-TW': '付費選崗解釋已下線，推薦使用免費的「為你推薦」與單崗確定性評估',
        'zh-CN': '付费选岗解释已下线，推荐使用免费的「为你推荐」与单岗确定性评估',
      }),
      code: 'AI_MATCH_EXPLAIN_RETIRED',
      replacement: '/api/jobs/recommendations',
    },
    { status: 410 },
  );
}
