import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  assertCreditsAvailable,
  commitCredits,
  CreditBalanceError,
  extendCreditHold,
  holdCredits,
  releaseCredits,
} from '@/lib/credits';
import { isSkippedCandidateMessage } from '@/lib/interview-round-flow';

export const INTERVIEW_INITIAL_HOLD_MINUTES = 5;
export const INTERVIEW_EXTEND_BLOCK_MINUTES = 5;
export const INTERVIEW_HOLD_TTL_SECONDS = 3600;
export const INTERVIEW_MAX_TURN_GAP_SECONDS = 180;
export const INTERVIEW_CLOSE_TAIL_MAX_SECONDS = 60;
export const INTERVIEW_IDLE_SETTLE_AFTER_MS = 30 * 60_000;

/**
 * Computes bounded active seconds elapsed since the last recorded activity.
 * Caps each turn gap at 3 minutes so idle browser tabs never overcharge the candidate.
 */
export function computeTurnActiveDeltaSeconds(
  lastActivityAt: string | null | undefined,
  nowMs = Date.now(),
  maxGapSeconds = INTERVIEW_MAX_TURN_GAP_SECONDS,
): number {
  if (!lastActivityAt) return 0;
  const lastMs = Date.parse(lastActivityAt);
  if (!Number.isFinite(lastMs) || nowMs <= lastMs) return 0;
  const rawSeconds = Math.round((nowMs - lastMs) / 1000);
  return Math.max(0, Math.min(maxGapSeconds, rawSeconds));
}

/**
 * Pure billing rule for mock interviews:
 *   - 0 valid candidate answers -> 0 minutes (free release, no accidental charge)
 *   - >= 1 valid answer         -> ceil(activeSeconds / 60), minimum 1 minute
 */
export function computeInterviewBillableMinutes(
  activeSeconds: number,
  validCandidateAnswers: number,
): number {
  if (!Number.isFinite(validCandidateAnswers) || validCandidateAnswers <= 0) return 0;
  const safeSeconds = Number.isFinite(activeSeconds) ? Math.max(1, Math.floor(activeSeconds)) : 1;
  return Math.max(1, Math.ceil(safeSeconds / 60));
}

export function formatInterviewBillingReason(
  targetCompany: string | null | undefined,
  billableMinutes: number,
): string {
  const company = typeof targetCompany === 'string' ? targetCompany.trim() : '';
  return company
    ? `AI 模拟面试 · ${company}（${billableMinutes} 分钟）`
    : `AI 模拟面试（${billableMinutes} 分钟）`;
}

/**
 * Fast pre-check before creating an interview session: user must be able to afford
 * at least 1 minute of `interview_minute`.
 */
export async function assertCanStartInterview(userId: string): Promise<{
  balance: number;
  unitCost: number;
  initialHoldMinutes: number;
}> {
  const { balance, unitCost } = await assertCreditsAvailable({
    userId,
    metric: 'interview_minute',
    units: 1,
  });
  const affordableMinutes = unitCost > 0 ? Math.floor(balance / unitCost) : INTERVIEW_INITIAL_HOLD_MINUTES;
  const initialHoldMinutes = Math.max(1, Math.min(INTERVIEW_INITIAL_HOLD_MINUTES, affordableMinutes));
  return { balance, unitCost, initialHoldMinutes };
}

/**
 * Freezes the initial block of interview minutes right after session creation
 * and binds `billing_hold_id` onto `interview_sessions`.
 */
export async function startInterviewBillingHold(input: {
  userId: string;
  sessionId: number;
  targetCompany?: string | null;
  initialMinutes?: number;
}): Promise<{ holdId: number; units: number; credits: number; available: number }> {
  const precheck = input.initialMinutes
    ? { initialHoldMinutes: Math.max(1, Math.min(INTERVIEW_INITIAL_HOLD_MINUTES, input.initialMinutes)) }
    : await assertCanStartInterview(input.userId);

  const hold = await holdCredits({
    userId: input.userId,
    metric: 'interview_minute',
    units: precheck.initialHoldMinutes,
    idempotencyKey: `interview:session:${input.sessionId}`,
    bizType: 'interview_session',
    bizId: String(input.sessionId),
    ttlSeconds: INTERVIEW_HOLD_TTL_SECONDS,
    metadata: {
      session_id: input.sessionId,
      target_company: input.targetCompany || null,
    },
  });

  const nowIso = new Date().toISOString();
  const { error } = await getSupabaseClient()
    .from('interview_sessions')
    .update({
      billing_hold_id: hold.holdId,
      active_seconds: 0,
      last_activity_at: nowIso,
    })
    .eq('id', input.sessionId)
    .eq('user_id', input.userId);

  if (error) {
    await releaseCredits(hold.holdId, 'bind_session_hold_failed');
    throw new Error(`绑定面试计费冻结失败: ${error.message}`);
  }

  return {
    holdId: hold.holdId,
    units: hold.units,
    credits: hold.credits,
    available: hold.available,
  };
}

/**
 * Advances active duration for an ongoing interview turn and extends the rolling
 * hold whenever projected duration approaches the reserved minute ceiling.
 */
export async function recordInterviewActivityAndEnsureHold(input: {
  sessionId: number;
  userId: string;
  nowMs?: number;
}): Promise<{
  activeSeconds: number;
  reservedMinutes: number;
  lowBalanceWarning: boolean;
}> {
  const client = getSupabaseClient();
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: session, error: sessionError } = await client
    .from('interview_sessions')
    .select('id, billing_hold_id, active_seconds, last_activity_at, billed_at, created_at')
    .eq('id', input.sessionId)
    .eq('user_id', input.userId)
    .maybeSingle();

  if (sessionError || !session || session.billed_at || !session.billing_hold_id) {
    return { activeSeconds: Number(session?.active_seconds || 0), reservedMinutes: 0, lowBalanceWarning: false };
  }

  const anchor = (session.last_activity_at as string | null) || (session.created_at as string | null);
  const deltaSeconds = computeTurnActiveDeltaSeconds(anchor, nowMs);
  const nextActiveSeconds = Number(session.active_seconds || 0) + deltaSeconds;

  await client
    .from('interview_sessions')
    .update({
      active_seconds: nextActiveSeconds,
      last_activity_at: nowIso,
    })
    .eq('id', input.sessionId)
    .eq('user_id', input.userId);

  const { data: holdRow } = await client
    .from('credit_holds')
    .select('id, status, unit_price, units_reserved')
    .eq('id', session.billing_hold_id)
    .maybeSingle();

  if (!holdRow || holdRow.status !== 'active') {
    return { activeSeconds: nextActiveSeconds, reservedMinutes: 0, lowBalanceWarning: false };
  }

  let reservedMinutes = Number(holdRow.units_reserved || 0);
  const unitPrice = Number(holdRow.unit_price || 10);
  const projectedMinutes = Math.ceil((nextActiveSeconds + 60) / 60);
  let lowBalanceWarning = false;

  if (projectedMinutes > reservedMinutes) {
    const { data: account } = await client
      .from('credit_accounts')
      .select('balance')
      .eq('user_id', input.userId)
      .maybeSingle();
    const available = Number(account?.balance || 0);
    const affordableExtra = unitPrice > 0 ? Math.floor(available / unitPrice) : 0;
    const desiredExtra = Math.max(
      projectedMinutes - reservedMinutes,
      INTERVIEW_EXTEND_BLOCK_MINUTES,
    );
    const grantExtra = Math.min(desiredExtra, affordableExtra);

    if (grantExtra >= 1) {
      const extended = await extendCreditHold({
        holdId: Number(holdRow.id),
        additionalUnits: grantExtra,
        ttlSeconds: INTERVIEW_HOLD_TTL_SECONDS,
      });
      if (extended.allowed) {
        reservedMinutes = extended.units;
      }
      if (unitPrice > 0 && extended.available < unitPrice * 2) {
        lowBalanceWarning = true;
      }
    } else {
      lowBalanceWarning = true;
      const alreadyConsumedMinutes = Math.ceil(nextActiveSeconds / 60);
      if (alreadyConsumedMinutes > reservedMinutes) {
        throw new CreditBalanceError(
          'CREDIT_INSUFFICIENT',
          '当前可用积分已不足以继续本场面试，请结束面试查看评估报告或补充积分',
          429,
          available,
        );
      }
    }
  }

  return {
    activeSeconds: nextActiveSeconds,
    reservedMinutes,
    lowBalanceWarning,
  };
}

/**
 * Finalizes billing for an interview session into AT MOST ONE immutable ledger row.
 * Idempotent: safe to call from chat completion, summary generation, and idle cleanup.
 */
export async function settleInterviewSessionBilling(input: {
  sessionId: number;
  userId?: string | null;
  reasonTag?: string;
}): Promise<{
  settled: boolean;
  billableMinutes: number;
  creditsCharged: number;
}> {
  const client = getSupabaseClient();
  let query = client
    .from('interview_sessions')
    .select('id, user_id, billing_hold_id, active_seconds, last_activity_at, billed_at, billed_minutes, billed_credits, target_company, messages, created_at')
    .eq('id', input.sessionId);
  if (input.userId) query = query.eq('user_id', input.userId);

  const { data: session, error } = await query.maybeSingle();
  if (error || !session) {
    return { settled: false, billableMinutes: 0, creditsCharged: 0 };
  }

  if (session.billed_at) {
    return {
      settled: true,
      billableMinutes: Number(session.billed_minutes || 0),
      creditsCharged: Number(session.billed_credits || 0),
    };
  }

  const holdId = session.billing_hold_id ? Number(session.billing_hold_id) : null;
  if (!holdId) {
    return { settled: false, billableMinutes: 0, creditsCharged: 0 };
  }

  const messages = Array.isArray(session.messages)
    ? (session.messages as Array<{ role?: string; content?: string }>)
    : [];
  const validAnswers = messages.filter(
    (m) => m.role === 'candidate' && typeof m.content === 'string' && !isSkippedCandidateMessage(m.content),
  ).length;

  const baseActive = Number(session.active_seconds || 0);
  const tailDelta = validAnswers > 0
    ? computeTurnActiveDeltaSeconds(
      (session.last_activity_at as string | null) || (session.created_at as string | null),
      Date.now(),
      INTERVIEW_CLOSE_TAIL_MAX_SECONDS,
    )
    : 0;
  const finalActiveSeconds = baseActive + tailDelta;
  const billableMinutes = computeInterviewBillableMinutes(finalActiveSeconds, validAnswers);

  let creditsCharged = 0;
  if (billableMinutes <= 0) {
    await releaseCredits(holdId, input.reasonTag || '未提交有效回答，免扣积分');
  } else {
    const reason = formatInterviewBillingReason(session.target_company as string | null, billableMinutes);
    const committed = await commitCredits(holdId, {
      actualUnits: billableMinutes,
      reason,
      metadata: {
        session_id: session.id,
        active_seconds: finalActiveSeconds,
        billable_minutes: billableMinutes,
        valid_answers: validAnswers,
        settle_source: input.reasonTag || 'session_end',
      },
    });
    creditsCharged = committed?.credits ?? 0;
  }

  const nowIso = new Date().toISOString();
  await client
    .from('interview_sessions')
    .update({
      active_seconds: finalActiveSeconds,
      billed_minutes: billableMinutes,
      billed_credits: creditsCharged,
      billed_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', session.id)
    .is('billed_at', null);

  return {
    settled: true,
    billableMinutes,
    creditsCharged,
  };
}

/**
 * Finds and settles interview sessions that have been inactive for > 30 minutes
 * without explicitly ending or generating a summary.
 */
export async function settleIdleInterviewSessions(limit = 50): Promise<number> {
  const client = getSupabaseClient();
  const cutoffIso = new Date(Date.now() - INTERVIEW_IDLE_SETTLE_AFTER_MS).toISOString();
  const { data: rows, error } = await client
    .from('interview_sessions')
    .select('id, user_id')
    .not('billing_hold_id', 'is', null)
    .is('billed_at', null)
    .lt('last_activity_at', cutoffIso)
    .order('last_activity_at', { ascending: true })
    .limit(limit);

  if (error || !rows?.length) return 0;

  let settledCount = 0;
  for (const row of rows) {
    try {
      const res = await settleInterviewSessionBilling({
        sessionId: Number(row.id),
        userId: String(row.user_id),
        reasonTag: 'idle_timeout_auto_settle',
      });
      if (res.settled) settledCount += 1;
    } catch (err) {
      console.error('[InterviewBilling] idle settle failed for session', row.id, err);
    }
  }
  return settledCount;
}
