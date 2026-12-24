import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { CreditBalanceError, SIGNUP_WELCOME_CREDITS } from '@/lib/credits';
import { classifyCreditLedgerEntry, localizeCreditLedgerReason, resolveAdminGrantScenario } from '@/lib/credit-labels';
import { CREDIT_COST_FALLBACKS, creditCostFromRules, formatCreditCost, mapCreditPriceRows } from '@/lib/credit-prices';
import {
  computeInterviewBillableMinutes,
  computeTurnActiveDeltaSeconds,
  formatInterviewBillingReason,
  INTERVIEW_MAX_TURN_GAP_SECONDS,
} from '@/lib/interview-billing';

// 1. Catalog & pricing helpers
assert.equal(SIGNUP_WELCOME_CREDITS, 300);
assert.equal(CREDIT_COST_FALLBACKS.interview_minute, 10);
assert.equal(CREDIT_COST_FALLBACKS.resume_parse, 20);
assert.equal(CREDIT_COST_FALLBACKS.resume_optimize, 15);
assert.equal(CREDIT_COST_FALLBACKS.resume_translate, 5);
assert.equal('ai_match' in CREDIT_COST_FALLBACKS, false);
assert.equal('interview_turn' in CREDIT_COST_FALLBACKS, false);
assert.equal('asr_minutes' in CREDIT_COST_FALLBACKS, false);
assert.equal('tts_minutes' in CREDIT_COST_FALLBACKS, false);
assert.equal('career_plan_refine' in CREDIT_COST_FALLBACKS, false);

assert.equal(formatCreditCost(10), '10');
assert.equal(formatCreditCost(8.5), '8.5');
assert.equal(creditCostFromRules([{ metric: 'interview_minute', creditCost: 12 }], 'interview_minute', 10), 12);
assert.equal(creditCostFromRules([], 'interview_minute', 10), 10);

const mapped = mapCreditPriceRows([
  { metric: 'interview_minute', display_name: 'AI 模拟面试', unit_name: '分钟', credit_cost: '10.00', max_units_per_request: 120, notes: null },
]);
assert.equal(mapped[0]?.creditCost, 10);
assert.equal(mapped[0]?.unit_name, '分钟');

// 2. Unified per-minute interview metering rules
const baseTs = Date.parse('2026-12-22T02:00:00.000Z');
assert.equal(computeTurnActiveDeltaSeconds('2026-12-22T02:00:00.000Z', baseTs + 45_000), 45);
assert.equal(computeTurnActiveDeltaSeconds('2026-12-22T02:00:00.000Z', baseTs + 15 * 60_000), INTERVIEW_MAX_TURN_GAP_SECONDS);
assert.equal(computeTurnActiveDeltaSeconds(null, baseTs), 0);

// True opening failure (0 interviewer turns AND 0 candidate answers) -> free (0 minutes)
assert.equal(computeInterviewBillableMinutes(120, 0, 0), 0);
assert.equal(computeInterviewBillableMinutes(0, 0, 0), 0);
// AI opening delivered (even if candidate exits without answering or only skips) -> min 1 minute
assert.equal(computeInterviewBillableMinutes(0, 0, 1), 1);
assert.equal(computeInterviewBillableMinutes(20, 0, 1), 1);
assert.equal(computeInterviewBillableMinutes(85, 0, 3), 2);
// >= 1 valid answer -> ceil(activeSeconds / 60), min 1 minute
assert.equal(computeInterviewBillableMinutes(15, 1, 2), 1);
assert.equal(computeInterviewBillableMinutes(60, 1, 2), 1);
assert.equal(computeInterviewBillableMinutes(61, 2, 3), 2);
assert.equal(computeInterviewBillableMinutes(715, 6, 7), 12);

assert.equal(formatInterviewBillingReason('Google', 12), 'AI 模拟面试 · Google（12 分钟）');
assert.equal(formatInterviewBillingReason(null, 5), 'AI 模拟面试（5 分钟）');

// 3. Structural invariants in source code & migrations
const aiUsageSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'ai-usage.ts'), 'utf8');
assert.doesNotMatch(aiUsageSrc, /reserveCredits|settleCredits|@\/lib\/credits/);

const creditsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'credits.ts'), 'utf8');
assert.doesNotMatch(creditsSrc, /credits_enforced|CREDITS_ENFORCED|isCreditsEnforced/);
assert.match(creditsSrc, /export async function withCreditCharge/);
assert.match(creditsSrc, /credit_hold/);
assert.match(creditsSrc, /credit_commit/);
assert.match(creditsSrc, /credit_release/);

const err = new CreditBalanceError('CREDIT_INSUFFICIENT', '余额不足', 429, 5);
assert.equal(err.status, 429);
assert.equal(err.remaining, 5);

const migration0199 = fs.readFileSync(path.join(process.cwd(), 'supabase', 'migrations', '0199_credit_ledger_v2.sql'), 'utf8');
assert.match(migration0199, /frozen_balance numeric\(18, 4\)/);
assert.match(migration0199, /trg_credit_ledger_v2_immutable/);
assert.match(migration0199, /'interview_minute'/);
assert.match(migration0199, /create or replace function public\.credit_hold\(/);
assert.match(migration0199, /create or replace function public\.credit_commit\(/);
assert.match(migration0199, /create or replace function public\.credit_release\(/);
assert.match(migration0199, /create or replace function public\.credit_admin_summary\(/);

const pricesRoute = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'api', 'credits', 'prices', 'route.ts'), 'utf8');
assert.match(pricesRoute, /credit_price_rules/);
assert.match(pricesRoute, /no-store/);

// Cost-leakage & billing hardening invariants
const migration0204 = fs.readFileSync(path.join(process.cwd(), 'supabase', 'migrations', '0204_credit_billing_hardening.sql'), 'utf8');
assert.match(migration0204, /credit_settle_or_expire_hold/);
assert.match(migration0204, /COMMITTED_ON_EXPIRY/);
assert.match(migration0204, /max_units_per_request = greatest/);

const serverSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'server.ts'), 'utf8');
assert.equal((serverSrc.match(/startCreditMaintenanceWorker\(\)/g) || []).length >= 2, true);

for (const rel of [
  'src/app/api/interview/tts/route.ts',
  'src/app/api/interview/asr/route.ts',
  'src/app/api/interview/realtime-ticket/route.ts',
  'src/lib/interview-tts-ws-server.ts',
  'src/lib/interview-asr-ws-server.ts',
]) {
  const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  assert.match(src, /assertActiveInterviewBillingHold/, `${rel} must verify active interview billing hold`);
}

for (const rel of [
  'src/app/api/ai/optimize/route.ts',
  'src/app/api/ai/optimize/score/route.ts',
  'src/app/api/ai/translate-resume/route.ts',
  'src/app/api/ai/translate-resume-content/route.ts',
  'src/app/api/resume/route.ts',
  'src/app/api/resume/reparse/route.ts',
  'src/app/api/networking/recommend/route.ts',
  'src/app/api/application-profile/ai-fill/route.ts',
  'src/app/api/interview/summary/route.ts',
  'src/app/api/interview/tts/route.ts',
  'src/app/api/interview/asr/route.ts',
  'src/app/api/interview/realtime-ticket/route.ts',
]) {
  const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
  assert.match(src, /consumeAuthRateLimit/, `${rel} must enforce rate limiting`);
}

const resumePatchSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'api', 'resume', '[id]', 'route.ts'), 'utf8');
assert.match(resumePatchSrc, /ENABLE_CAREER_PLAN_LLM_REFINEMENT/);
const resumeProcSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'resume-processing.ts'), 'utf8');
assert.match(resumeProcSrc, /ENABLE_CAREER_PLAN_LLM_REFINEMENT/);
const networkingSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'api', 'networking', 'recommend', 'route.ts'), 'utf8');
assert.match(networkingSrc, /units:\s*5/);

// Differentiated grant classification checks
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'signup_grant', reason: '新用户注册赠送 300 积分' }),
  { category: 'signup_welcome', categoryLabel: '注册赠送' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'grant', reason: '新用户注册赠送 300 积分', metadata: { source: 'signup_welcome' } }),
  { category: 'signup_welcome', categoryLabel: '注册赠送' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'admin_grant', reason: '春季活动福利', metadata: { grant_category: 'campaign' } }),
  { category: 'campaign', categoryLabel: '活动赠送' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'admin_grant', reason: '内测体验官', metadata: { grant_category: 'beta_reward' } }),
  { category: 'beta_reward', categoryLabel: '内测福利' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'admin_grant', reason: '管理员手动发放', metadata: { source: 'admin_console' } }),
  { category: 'manual_grant', categoryLabel: '官方发放' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'consume_refund', reason: '异常消费积分退回' }),
  { category: 'consume_refund', categoryLabel: '异常退回' },
);
assert.deepEqual(
  classifyCreditLedgerEntry({ entry_type: 'admin_adjust', reason: '旧版积分小数余额向上取整补足', metadata: { source: 'migration_0199_ceil' } }),
  { category: 'system_rounding', categoryLabel: '精度补足' },
);
assert.equal(resolveAdminGrantScenario('referral').label, '邀请奖励');
assert.equal(resolveAdminGrantScenario('consume_refund').entryType, 'consume_refund');

// Tri-lingual ledger reason localization (historical Chinese rows + v2 rows)
assert.equal(localizeCreditLedgerReason('积分账户取整补齐', 'en'), 'Credit balance rounding adjustment');
assert.equal(localizeCreditLedgerReason('积分账户取整补齐', 'zh-TW'), '積分帳戶取整補足');
assert.equal(localizeCreditLedgerReason('积分账户取整补齐', 'zh-CN'), '积分账户取整补齐');
assert.equal(localizeCreditLedgerReason('预扣积分', 'en'), 'Credit hold');
assert.equal(localizeCreditLedgerReason('预扣积分', 'zh-TW'), '預扣積分');
assert.equal(localizeCreditLedgerReason('语音合成 3.3 秒，按实际时长结算', 'en'), 'Speech synthesis · 3.3s (settled by actual duration)');
assert.equal(localizeCreditLedgerReason('语音合成 3.3 秒，按实际时长结算', 'zh-TW'), '語音合成 3.3 秒，依實際時長結算');
assert.equal(localizeCreditLedgerReason('语音识别 20.9 秒，按实际时长结算', 'en'), 'Speech recognition · 20.9s (settled by actual duration)');
assert.equal(localizeCreditLedgerReason('语音识别 20.9 秒，按实际时长结算', 'zh-TW'), '語音辨識 20.9 秒，依實際時長結算');
assert.equal(localizeCreditLedgerReason('AI 模拟面试 · Google（12 分钟）', 'en'), 'AI Mock Interview · Google (12 min)');
assert.equal(localizeCreditLedgerReason('AI 模拟面试 · Google（12 分钟）', 'zh-TW'), 'AI 模擬面試 · Google（12 分鐘）');
assert.equal(localizeCreditLedgerReason('简历解析与画像 · cv.pdf', 'en'), 'Resume Parsing & Profile · cv.pdf');
assert.equal(localizeCreditLedgerReason('新用户注册赠送 300 积分', 'en'), 'Welcome bonus: 300 credits');

console.log('credit v2 tests passed');
