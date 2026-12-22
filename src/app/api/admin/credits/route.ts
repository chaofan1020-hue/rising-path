import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { adminMigrationUnavailable } from '@/lib/admin-dependency-status';
import { expireStaleCreditHolds, releaseCredits } from '@/lib/credits';
import { classifyCreditLedgerEntry, resolveAdminGrantScenario } from '@/lib/credit-labels';
import { settleIdleInterviewSessions } from '@/lib/interview-billing';

const RETIRED_METRICS = new Set([
  'ai_match',
  'interview_turn',
  'asr_minutes',
  'tts_minutes',
  'career_plan_refine',
]);

function validUserId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.usersRead);
  if (permissionError) return permissionError;
  const client = getSupabaseClient();
  const userId = request.nextUrl.searchParams.get('userId')?.trim() || null;
  if (userId && !validUserId(userId)) {
    return NextResponse.json({ data: null, error: { code: 'INVALID_USER_ID', message: '用户 ID 无效' } }, { status: 400 });
  }

  if (userId) {
    const [accountRes, ledgerRes, holdsRes] = await Promise.all([
      client
        .from('credit_accounts')
        .select('user_id,balance,frozen_balance,lifetime_granted,lifetime_spent,lifetime_refunded,lifetime_adjusted,version,updated_at')
        .eq('user_id', userId)
        .maybeSingle(),
      client
        .from('credit_ledger')
        .select('id,ledger_version,entry_type,delta,balance_after,metric,biz_type,biz_id,units,reason,metadata,created_at')
        .eq('user_id', userId)
        .order('id', { ascending: false })
        .limit(150),
      client
        .from('credit_holds')
        .select('id,metric,biz_type,biz_id,units_reserved,credits_reserved,units_committed,credits_committed,status,idempotency_key,expires_at,created_at,settled_at,metadata')
        .eq('user_id', userId)
        .order('id', { ascending: false })
        .limit(100),
    ]);
    if (accountRes.error || ledgerRes.error || holdsRes.error) {
      return NextResponse.json(
        { data: null, error: { code: 'ADMIN_CREDIT_DETAIL_FAILED', message: '读取用户积分详情失败' } },
        { status: 500 },
      );
    }
    const account = accountRes.data
      ? {
          ...accountRes.data,
          balance: Number(accountRes.data.balance || 0),
          frozen_balance: Number(accountRes.data.frozen_balance || 0),
          lifetime_granted: Number(accountRes.data.lifetime_granted || 0),
          lifetime_spent: Number(accountRes.data.lifetime_spent || 0),
          lifetime_refunded: Number(accountRes.data.lifetime_refunded || 0),
          lifetime_adjusted: Number(accountRes.data.lifetime_adjusted || 0),
        }
      : null;
    return NextResponse.json({
      data: {
        account,
        ledger: (ledgerRes.data || []).map((row) => {
          const classified = classifyCreditLedgerEntry({
            entry_type: row.entry_type,
            metric: row.metric,
            reason: row.reason,
            metadata: (row.metadata as Record<string, unknown> | null) || {},
          });
          return {
            ...row,
            category: classified.category,
            category_label: classified.categoryLabel,
          };
        }),
        holds: holdsRes.data || [],
      },
      error: null,
    });
  }

  const [summaryRes, accountsRes, pricesRes] = await Promise.all([
    client.rpc('credit_admin_summary', { p_days: 14 }),
    client
      .from('credit_accounts')
      .select('user_id,balance,frozen_balance,lifetime_granted,lifetime_spent,lifetime_refunded,lifetime_adjusted,updated_at')
      .order('updated_at', { ascending: false })
      .limit(500),
    client
      .from('credit_price_rules')
      .select('metric,display_name,unit_name,credit_cost,enabled,max_units_per_request,notes')
      .order('id'),
  ]);

  if (summaryRes.error || accountsRes.error || pricesRes.error) {
    return NextResponse.json(
      { data: null, error: { code: 'ADMIN_CREDIT_QUERY_FAILED', message: '读取积分管理数据失败' } },
      { status: 500 },
    );
  }

  const normalizedAccounts = (accountsRes.data || []).map((account) => ({
    ...account,
    balance: Number(account.balance || 0),
    frozen_balance: Number(account.frozen_balance || 0),
    lifetime_granted: Number(account.lifetime_granted || 0),
    lifetime_spent: Number(account.lifetime_spent || 0),
    lifetime_refunded: Number(account.lifetime_refunded || 0),
    lifetime_adjusted: Number(account.lifetime_adjusted || 0),
  }));

  const accountIds = normalizedAccounts.map((a) => a.user_id);
  const profileNames = new Map<string, string>();
  if (accountIds.length > 0) {
    const { data: profiles } = await client
      .from('profiles')
      .select('id,display_name')
      .in('id', accountIds.slice(0, 500));
    for (const row of profiles || []) {
      if (row.id && row.display_name) profileNames.set(String(row.id), String(row.display_name));
    }
  }
  const enrichedAccounts = normalizedAccounts.map((account) => ({
    ...account,
    display_name: profileNames.get(account.user_id) || null,
  }));

  const sqlSummary = (summaryRes.data || {}) as Record<string, unknown>;
  const accountsAgg = (sqlSummary.accounts || {}) as Record<string, unknown>;
  const holdsAgg = (sqlSummary.holds || {}) as Record<string, unknown>;
  const reconciliation = (sqlSummary.reconciliation || {}) as Record<string, unknown>;
  const activePrices = (pricesRes.data || []).filter((rule) => !RETIRED_METRICS.has(rule.metric));

  return NextResponse.json({
    data: {
      accounts: enrichedAccounts,
      prices: activePrices,
      trend: Array.isArray(sqlSummary.trend) ? sqlSummary.trend : [],
      reconciliation: {
        ok: Boolean(reconciliation.ok),
        driftAccountCount: Number(reconciliation.driftAccountCount || 0),
        totalPostedBalance: Number(reconciliation.totalPostedBalance || 0),
        totalLedgerSum: Number(reconciliation.totalLedgerSum || 0),
        v2LedgerRows: Number(reconciliation.v2LedgerRows || 0),
        v1LedgerRows: Number(reconciliation.v1LedgerRows || 0),
        checkedAt: (reconciliation.checkedAt as string | null) || null,
      },
      holds: {
        activeCount: Number(holdsAgg.activeCount || 0),
        activeCredits: Number(holdsAgg.activeCredits || 0),
        staleCount: Number(holdsAgg.staleCount || 0),
        staleCredits: Number(holdsAgg.staleCredits || 0),
      },
      summary: {
        accountCount: Number(accountsAgg.accountCount || 0),
        totalBalance: Number(accountsAgg.totalBalance || 0),
        totalFrozen: Number(accountsAgg.totalFrozen || 0),
        totalGranted: Number(accountsAgg.totalGranted || 0),
        totalSpent: Number(accountsAgg.totalSpent || 0),
        totalRefunded: Number(accountsAgg.totalRefunded || 0),
        totalAdjusted: Number(accountsAgg.totalAdjusted || 0),
        spent24h: Number(sqlSummary.spent24h || 0),
        alerts: Array.isArray(sqlSummary.alerts) ? sqlSummary.alerts : [],
      },
    },
    error: null,
  });
}

export async function POST(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;
  try {
    const body = await request.json() as Record<string, unknown>;

    if (body.action === 'release_hold') {
      const holdId = Number(body.holdId);
      if (!Number.isInteger(holdId) || holdId <= 0) {
        return NextResponse.json({ data: null, error: { code: 'INVALID_HOLD_ID', message: '冻结 ID 无效' } }, { status: 400 });
      }
      await releaseCredits(holdId, 'admin_manual_release');
      await recordAdminAuditEvent({
        request,
        action: 'credits.hold.release',
        resourceType: 'credit_hold',
        resourceId: holdId,
      });
      return NextResponse.json({ data: { released: true, holdId }, error: null });
    }

    if (body.action === 'expire_stale_holds') {
      const settledInterviews = await settleIdleInterviewSessions(50);
      const expiredHolds = await expireStaleCreditHolds(200);
      await recordAdminAuditEvent({
        request,
        action: 'credits.holds.reclaim',
        resourceType: 'credit_hold',
        metadata: { settledInterviews, expiredHolds },
      });
      return NextResponse.json({ data: { settledInterviews, expiredHolds }, error: null });
    }

    if (!validUserId(body.userId)) {
      return NextResponse.json({ data: null, error: { code: 'INVALID_USER_ID', message: '用户 ID 无效' } }, { status: 400 });
    }
    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1_000_000) {
      return NextResponse.json({ data: null, error: { code: 'INVALID_CREDIT_AMOUNT', message: '积分数量必须为非零整数' } }, { status: 400 });
    }

    const scenario = resolveAdminGrantScenario(body.grantCategory ?? body.scenario, body.entryType);
    const entryType = scenario.entryType;

    if (amount < 0 && entryType !== 'admin_adjust') {
      return NextResponse.json(
        { data: null, error: { code: 'NEGATIVE_GRANT_NOT_ALLOWED', message: '扣减积分必须使用人工调账类型' } },
        { status: 400 },
      );
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim().slice(0, 120) : null;
    const { data, error } = await getSupabaseClient().rpc('credit_grant_or_adjust', {
      p_user_id: body.userId,
      p_amount: amount,
      p_entry_type: entryType,
      p_idempotency_key: idempotencyKey,
      p_reason: reason || scenario.defaultReason,
      p_biz_type: 'admin_console',
      p_biz_id: null,
      p_metadata: {
        source: 'admin_console',
        grant_category: scenario.grantCategory,
        scenario: scenario.id,
      },
    });
    if (error) throw new Error(error.message);
    const result = Array.isArray(data) ? data[0] : data;
    await recordAdminAuditEvent({
      request,
      action: 'credits.adjust',
      resourceType: 'credit_account',
      subjectUserId: body.userId,
      metadata: { amount, entryType, grantCategory: scenario.grantCategory, reason: reason || scenario.defaultReason },
    });
    return NextResponse.json({ data: result || null, error: null }, { status: 201 });
  } catch (error) {
    await recordAdminAuditFailure({ request, action: 'credits.adjust', resourceType: 'credit_account', error });
    const migrationResponse = adminMigrationUnavailable(
      error,
      ['0199_credit_ledger_v2.sql'],
      '积分账本 v2 依赖数据库迁移 0199，当前环境尚未部署',
    );
    if (migrationResponse) return migrationResponse;
    console.error('[Admin Credits] operation failed:', error);
    return NextResponse.json({ data: null, error: { code: 'ADMIN_CREDIT_UPDATE_FAILED', message: '调整积分失败' } }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;
  try {
    const body = await request.json() as Record<string, unknown>;
    const metric = typeof body.metric === 'string' ? body.metric.trim() : '';
    const creditCost = Number(body.creditCost);
    if (!metric || !Number.isInteger(creditCost) || creditCost <= 0) {
      return NextResponse.json({ data: null, error: { code: 'INVALID_PRICE_RULE', message: '积分单价必须为正整数' } }, { status: 400 });
    }
    const update = {
      credit_cost: creditCost,
      enabled: body.enabled !== false,
      max_units_per_request: body.maxUnitsPerRequest === null || body.maxUnitsPerRequest === undefined ? null : Number(body.maxUnitsPerRequest),
      notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : null,
      updated_at: new Date().toISOString(),
    };
    if (update.max_units_per_request !== null && (!Number.isFinite(update.max_units_per_request) || update.max_units_per_request <= 0)) {
      return NextResponse.json({ data: null, error: { code: 'INVALID_REQUEST_LIMIT', message: '单次上限无效' } }, { status: 400 });
    }
    const { data, error } = await getSupabaseClient().from('credit_price_rules').update(update).eq('metric', metric).select().single();
    if (error) throw new Error(error.message);
    await recordAdminAuditEvent({ request, action: 'credits.price_rule.update', resourceType: 'credit_price_rule', metadata: { metric, update } });
    return NextResponse.json({ data, error: null });
  } catch (error) {
    await recordAdminAuditFailure({ request, action: 'credits.price_rule.update', resourceType: 'credit_price_rule', error });
    return NextResponse.json({ data: null, error: { code: 'ADMIN_PRICE_RULE_UPDATE_FAILED', message: '更新积分价格失败' } }, { status: 500 });
  }
}
