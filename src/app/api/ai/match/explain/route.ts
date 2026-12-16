import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

/**
 * POST /api/ai/match/explain — retired under R-4 (replaced by deterministic
 * reasons/gap in free GET /api/jobs/recommendations and GET /api/ai/match?jobId=).
 */
export async function POST() {
  return NextResponse.json(
    {
      error: '付费选岗解释已下线，推荐使用免费的「为你推荐」与单岗确定性评估',
      code: 'AI_MATCH_EXPLAIN_RETIRED',
      replacement: '/api/jobs/recommendations',
    },
    { status: 410 },
  );
}
