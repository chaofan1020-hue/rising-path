import { NextRequest, NextResponse } from 'next/server';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { classifyCreditLedgerEntry, localizeCreditLedgerReason } from '@/lib/credit-labels';
import { mapCreditPriceRows } from '@/lib/credit-prices';
import { grantSignupWelcomeCredits } from '@/lib/credits';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';
import { getSupabaseClient } from '@/storage/database/supabase-client';

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0, must-revalidate' };
const RETIRED_METRICS = new Set([
  'ai_match',
  'interview_turn',
  'asr_minutes',
  'tts_minutes',
  'career_plan_refine',
]);

type RawLedgerRow = {
  id: number;
  reservation_id: number | null;
  ledger_version: number | null;
  entry_type: string;
  delta: number | string;
  balance_after: number | string;
  metric: string | null;
  biz_type: string | null;
  biz_id: string | null;
  units: number | string | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
};

/**
 * Seamless historical presentation filter:
 *   - Keeps 100% of v2 immutable rows untouched.
 *   - For legacy v1 rows, hides 0-delta overwrite artifacts and paired
 *     (reserve + full refund) rows that cancelled each other out, so users
 *     see a clean statement while raw rows remain intact in DB for audit.
 */
function filterSeamlessUserLedger(rows: RawLedgerRow[]): RawLedgerRow[] {
  const v1RefundByRes = new Map<number, number>();
  const v1ReserveByRes = new Map<number, number>();
  for (const row of rows) {
    if (Number(row.ledger_version ?? 1) >= 2) continue;
    const resId = row.reservation_id ? Number(row.reservation_id) : null;
    if (!resId) continue;
    const delta = Number(row.delta || 0);
    if (row.entry_type === 'refund' && delta > 0) {
      v1RefundByRes.set(resId, (v1RefundByRes.get(resId) || 0) + delta);
    } else if (row.entry_type === 'reserve' && delta < 0) {
      v1ReserveByRes.set(resId, (v1ReserveByRes.get(resId) || 0) + Math.abs(delta));
    }
  }

  const cancelledResIds = new Set<number>();
  for (const [resId, reservedAmt] of v1ReserveByRes.entries()) {
    const refundedAmt = v1RefundByRes.get(resId) || 0;
    if (Math.abs(reservedAmt - refundedAmt) <= 0.0001) {
      cancelledResIds.add(resId);
    }
  }

  return rows.filter((row) => {
    if (Number(row.ledger_version ?? 1) >= 2) return true;
    const delta = Number(row.delta || 0);
    if (Math.abs(delta) <= 0.0001) return false;
    const resId = row.reservation_id ? Number(row.reservation_id) : null;
    if (resId && cancelledResIds.has(resId) && (row.entry_type === 'reserve' || row.entry_type === 'refund')) {
      return false;
    }
    return true;
  });
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);
  await grantSignupWelcomeCredits(auth.user.id);

  const pageParam = Number(request.nextUrl.searchParams.get('page') || 1);
  const pageSizeParam = Number(request.nextUrl.searchParams.get('pageSize') || 50);
  const page = Number.isInteger(pageParam) && pageParam >= 1 ? pageParam : 1;
  const pageSize = Number.isInteger(pageSizeParam) ? Math.max(1, Math.min(pageSizeParam, 100)) : 50;

  const client = getSupabaseClient();
  const [summaryRes, pricesRes, ledgerRes] = await Promise.all([
    client.rpc('credit_user_summary', { p_user_id: auth.user.id }),
    client
      .from('credit_price_rules')
      .select('metric,display_name,unit_name,credit_cost,max_units_per_request,notes')
      .eq('enabled', true)
      .order('id'),
    client
      .from('credit_ledger')
      .select('id,reservation_id,ledger_version,entry_type,delta,balance_after,metric,biz_type,biz_id,units,reason,metadata,created_at')
      .eq('user_id', auth.user.id)
      .order('id', { ascending: false })
      .limit(500),
  ]);

  if (summaryRes.error || pricesRes.error || ledgerRes.error) {
    return NextResponse.json(
      {
        data: null,
        error: {
          code: 'CREDIT_QUERY_FAILED',
          message: pickLocale(locale, {
            en: 'Failed to load credits information',
            'zh-TW': '讀取積分資訊失敗',
            'zh-CN': '读取积分信息失败',
          }),
        },
      },
      { status: 500, headers: NO_STORE },
    );
  }

  const summary = (summaryRes.data || {}) as Record<string, unknown>;
  const cleanedLedger = filterSeamlessUserLedger((ledgerRes.data || []) as RawLedgerRow[]);
  const start = (page - 1) * pageSize;
  const cleanNum = (v: unknown) => {
    const n = Number(v || 0);
    if (!Number.isFinite(n)) return 0;
    return Number(n.toFixed(2));
  };
  const pageLedger = cleanedLedger.slice(start, start + pageSize).map((row) => {
    const classified = classifyCreditLedgerEntry(
      {
        entry_type: row.entry_type,
        metric: row.metric,
        reason: row.reason,
        metadata: row.metadata || {},
      },
      locale,
    );
    return {
      id: row.id,
      ledger_version: Number(row.ledger_version ?? 1),
      entry_type: row.entry_type,
      category: classified.category,
      category_label: classified.categoryLabel,
      delta: cleanNum(row.delta),
      balance_after: cleanNum(row.balance_after),
      metric: row.metric,
      biz_type: row.biz_type,
      biz_id: row.biz_id,
      units: row.units === null || row.units === undefined ? null : cleanNum(row.units),
      reason: localizeCreditLedgerReason(row.reason, locale),
      metadata: row.metadata || {},
      created_at: row.created_at,
    };
  });

  const activePrices = mapCreditPriceRows(
    (pricesRes.data || []).filter((row) => !RETIRED_METRICS.has(String(row.metric || ''))),
    locale,
  );

  return NextResponse.json(
    {
      data: {
        balance: cleanNum(summary.balance),
        frozenBalance: cleanNum(summary.frozenBalance),
        lifetimeGranted: cleanNum(summary.lifetimeGranted),
        lifetimeSpent: cleanNum(summary.lifetimeSpent),
        lifetimeRefunded: cleanNum(summary.lifetimeRefunded),
        totalSpendCount: Number(summary.totalSpendCount || 0),
        totalSpentCredits: cleanNum(summary.totalSpentCredits),
        updatedAt: (summary.updatedAt as string | null) || null,
        prices: activePrices,
        ledger: pageLedger,
        pagination: {
          page,
          pageSize,
          total: cleanedLedger.length,
          hasMore: start + pageSize < cleanedLedger.length,
        },
      },
      error: null,
    },
    { headers: NO_STORE },
  );
}
