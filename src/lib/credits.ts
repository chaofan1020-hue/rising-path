import { randomUUID } from 'node:crypto';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export type CreditMetric =
  | 'resume_parse'
  | 'resume_optimize'
  | 'resume_score'
  | 'interview_minute'
  | 'application_profile'
  | 'application_prefill'
  | 'networking_recommendation'
  | 'resume_translate';

export type CreditLedgerEntryType =
  | 'signup_grant'
  | 'admin_grant'
  | 'purchase'
  | 'purchase_refund'
  | 'consume'
  | 'consume_refund'
  | 'admin_adjust'
  // Legacy v1 types (read-only historical display)
  | 'grant'
  | 'reserve'
  | 'refund'
  | 'adjustment';

export interface CreditHold {
  holdId: number;
  metric: CreditMetric;
  units: number;
  credits: number;
  available: number;
  frozen: number;
  replayed?: boolean;
}

export interface CreditCommitResult {
  ok: boolean;
  code: string;
  holdId: number;
  ledgerId: number | null;
  credits: number;
  available: number;
  frozen: number;
}

export class CreditBalanceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly remaining: number;

  constructor(code: string, message: string, status = 429, remaining = 0) {
    super(message);
    this.name = 'CreditBalanceError';
    this.code = code;
    this.status = status;
    this.remaining = remaining;
  }
}

export const SIGNUP_WELCOME_CREDITS = 300;

function messageForCode(code: string): string {
  switch (code) {
    case 'CREDIT_INSUFFICIENT':
      return '当前可用积分不足，请充值或联系管理员补充积分';
    case 'CREDIT_METRIC_NOT_CONFIGURED':
      return '当前功能计费规则未启用';
    case 'CREDIT_REQUEST_TOO_LARGE':
      return '本次请求超过单次使用上限';
    case 'HOLD_ALREADY_RELEASED':
      return '该请求已释放，请发起新请求';
    default:
      return '当前积分服务暂时不可用，请稍后重试';
  }
}

export async function grantSignupWelcomeCredits(userId?: string | null): Promise<void> {
  if (!userId) return;
  try {
    const { error } = await getSupabaseClient().rpc('grant_signup_welcome_credits', {
      p_user_id: userId,
    });
    if (error) console.error('[Credits] signup welcome grant failed:', error.message);
  } catch (error) {
    console.error('[Credits] signup welcome grant failed:', error);
  }
}

export async function holdCredits(input: {
  userId?: string | null;
  metric: CreditMetric;
  units?: number;
  idempotencyKey?: string;
  bizType?: string;
  bizId?: string | number | null;
  ttlSeconds?: number;
  metadata?: Record<string, unknown>;
}): Promise<CreditHold> {
  if (!input.userId) {
    throw new CreditBalanceError('INVALID_CREDIT_REQUEST', '未识别用户身份，无法扣减积分', 401, 0);
  }
  const units = input.units ?? 1;
  const { data, error } = await getSupabaseClient().rpc('credit_hold', {
    p_user_id: input.userId,
    p_metric: input.metric,
    p_units: units,
    p_idempotency_key: input.idempotencyKey || randomUUID(),
    p_biz_type: input.bizType || null,
    p_biz_id: input.bizId === undefined || input.bizId === null ? null : String(input.bizId),
    p_ttl_seconds: input.ttlSeconds ?? 600,
    p_metadata: input.metadata || {},
  });
  if (error) throw new Error(`积分冻结失败: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.r_allowed) {
    const code = String(row?.r_code || 'CREDIT_UNAVAILABLE');
    throw new CreditBalanceError(code, messageForCode(code), 429, Number(row?.r_available || 0));
  }
  return {
    holdId: Number(row.r_hold_id),
    metric: input.metric,
    units: Number(row.r_units || units),
    credits: Number(row.r_credits || 0),
    available: Number(row.r_available || 0),
    frozen: Number(row.r_frozen || 0),
    replayed: String(row.r_code) === 'IDEMPOTENT_REPLAY',
  };
}

export async function extendCreditHold(input: {
  holdId: number;
  additionalUnits: number;
  ttlSeconds?: number;
}): Promise<{
  allowed: boolean;
  code: string;
  units: number;
  credits: number;
  available: number;
  frozen: number;
}> {
  const { data, error } = await getSupabaseClient().rpc('credit_hold_extend', {
    p_hold_id: input.holdId,
    p_additional_units: input.additionalUnits,
    p_ttl_seconds: input.ttlSeconds ?? 1800,
  });
  if (error) throw new Error(`续冻积分失败: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  return {
    allowed: Boolean(row?.r_allowed),
    code: String(row?.r_code || 'CREDIT_UNAVAILABLE'),
    units: Number(row?.r_units || 0),
    credits: Number(row?.r_credits || 0),
    available: Number(row?.r_available || 0),
    frozen: Number(row?.r_frozen || 0),
  };
}

export async function commitCredits(
  holdOrId: CreditHold | number | null | undefined,
  options?: {
    actualUnits?: number;
    reason?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<CreditCommitResult | null> {
  const holdId = typeof holdOrId === 'number' ? holdOrId : holdOrId?.holdId;
  if (!holdId) return null;
  const { data, error } = await getSupabaseClient().rpc('credit_commit', {
    p_hold_id: holdId,
    p_actual_units: options?.actualUnits === undefined ? null : Math.max(0, options.actualUnits),
    p_reason: options?.reason || null,
    p_metadata: options?.metadata || {},
  });
  if (error) {
    console.error('[Credits] commit failed:', error.message, { holdId });
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return {
    ok: Boolean(row?.r_ok),
    code: String(row?.r_code || 'UNKNOWN'),
    holdId,
    ledgerId: row?.r_ledger_id ? Number(row.r_ledger_id) : null,
    credits: Number(row?.r_credits || 0),
    available: Number(row?.r_available || 0),
    frozen: Number(row?.r_frozen || 0),
  };
}

export async function releaseCredits(
  holdOrId: CreditHold | number | null | undefined,
  reason?: string,
): Promise<void> {
  const holdId = typeof holdOrId === 'number' ? holdOrId : holdOrId?.holdId;
  if (!holdId) return;
  const { error } = await getSupabaseClient().rpc('credit_release', {
    p_hold_id: holdId,
    p_reason: reason || null,
  });
  if (error) console.error('[Credits] release failed:', error.message, { holdId });
}

export async function expireStaleCreditHolds(limit = 200): Promise<number> {
  const { data, error } = await getSupabaseClient().rpc('credit_expire_stale_holds', {
    p_limit: limit,
  });
  if (error) {
    console.error('[Credits] expire stale holds failed:', error.message);
    return 0;
  }
  return Number(data || 0);
}

/**
 * Standard business-level billing wrapper:
 *   1. Freezes the required credits into `frozen_balance` (no ledger row written)
 *   2. Executes `work` (including LLM call, JSON parsing, validation, and DB persistence)
 *   3. Commits exactly ONE immutable `consume` row into `credit_ledger` ONLY when `work` succeeds
 *   4. On ANY thrown error, releases the freeze cleanly so the user is charged 0 and sees 0 ledger noise
 */
export async function withCreditCharge<T>(
  input: {
    userId: string;
    metric: CreditMetric;
    units?: number;
    idempotencyKey?: string;
    bizType?: string;
    bizId?: string | number | null;
    ttlSeconds?: number;
    reason?: string;
    metadata?: Record<string, unknown>;
  },
  work: (hold: CreditHold) => Promise<T>,
): Promise<T> {
  const hold = await holdCredits(input);
  try {
    const result = await work(hold);
    await commitCredits(hold, {
      reason: input.reason,
      metadata: input.metadata,
    });
    return result;
  } catch (error) {
    const releaseReason = error instanceof Error ? error.message.slice(0, 200) : 'execution_failed';
    await releaseCredits(hold, releaseReason);
    throw error;
  }
}

export async function assertCreditsAvailable(input: {
  userId?: string | null;
  metric: CreditMetric;
  units?: number;
}): Promise<{ balance: number; unitCost: number; required: number }> {
  if (!input.userId) {
    throw new CreditBalanceError('INVALID_CREDIT_REQUEST', '未识别用户身份', 401, 0);
  }
  const units = input.units ?? 1;
  const client = getSupabaseClient();
  const [{ data: account, error: accountError }, { data: rule, error: ruleError }] = await Promise.all([
    client.from('credit_accounts').select('balance').eq('user_id', input.userId).maybeSingle(),
    client.from('credit_price_rules').select('credit_cost,enabled,max_units_per_request').eq('metric', input.metric).maybeSingle(),
  ]);
  if (accountError || ruleError) throw new Error('积分预检失败');
  if (!rule?.enabled) {
    throw new CreditBalanceError('CREDIT_METRIC_NOT_CONFIGURED', messageForCode('CREDIT_METRIC_NOT_CONFIGURED'));
  }
  if (rule.max_units_per_request !== null && Number(rule.max_units_per_request) < units) {
    throw new CreditBalanceError('CREDIT_REQUEST_TOO_LARGE', messageForCode('CREDIT_REQUEST_TOO_LARGE'));
  }
  const balance = Number(account?.balance || 0);
  const unitCost = Number(rule.credit_cost || 0);
  const required = Number((unitCost * units).toFixed(4));
  if (balance < required) {
    throw new CreditBalanceError('CREDIT_INSUFFICIENT', messageForCode('CREDIT_INSUFFICIENT'), 429, balance);
  }
  return { balance, unitCost, required };
}

export function creditResponse(error: unknown): Response | null {
  if (!(error instanceof CreditBalanceError)) return null;
  return Response.json(
    {
      data: null,
      error: error.message,
      code: error.code,
      remaining: error.remaining,
    },
    { status: error.status },
  );
}
