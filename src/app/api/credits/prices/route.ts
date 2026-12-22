import { NextResponse } from 'next/server';
import { mapCreditPriceRows } from '@/lib/credit-prices';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0, must-revalidate' };
const RETIRED_METRICS = new Set([
  'ai_match',
  'interview_turn',
  'asr_minutes',
  'tts_minutes',
  'career_plan_refine',
]);

export async function GET() {
  const { data, error } = await getSupabaseClient()
    .from('credit_price_rules')
    .select('metric,display_name,unit_name,credit_cost,max_units_per_request,notes')
    .eq('enabled', true)
    .order('id');

  if (error) {
    return NextResponse.json(
      { data: null, error: { code: 'CREDIT_PRICES_QUERY_FAILED', message: '读取功能价格失败' } },
      { status: 500, headers: NO_STORE },
    );
  }

  const active = (data || []).filter((row) => !RETIRED_METRICS.has(String(row.metric || '')));

  return NextResponse.json(
    { data: { prices: mapCreditPriceRows(active) }, error: null },
    { headers: NO_STORE },
  );
}
