/**
 * Read-only audit script for the credit ledger, accounts, and reservations.
 *
 * Usage:
 *   pnpm exec tsx scripts/audit-credit-ledger.ts
 *   pnpm exec tsx scripts/audit-credit-ledger.ts --env=.env.local
 *
 * Strictly read-only: NEVER writes to the database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

async function fetchAll<T>(
  queryPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await queryPage(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

async function main() {
  const envArg = process.argv.find((a) => a.startsWith('--env='));
  const envFile = envArg ? envArg.slice('--env='.length) : '.env.local';
  loadEnvFile(path.resolve(process.cwd(), envFile));

  const url = process.env.COZE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.COZE_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Missing Supabase URL or service role key in environment');
  }

  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const host = new URL(url).host;

  const [accounts, ledger, reservations, rules] = await Promise.all([
    fetchAll<{
      id: number;
      user_id: string;
      balance: number | string;
      frozen_balance?: number | string | null;
      lifetime_granted: number | string;
      lifetime_spent: number | string;
    }>((from, to) =>
      client
        .from('credit_accounts')
        .select('id,user_id,balance,lifetime_granted,lifetime_spent')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAll<{
      id: number;
      user_id: string;
      reservation_id: number | null;
      entry_type: string;
      delta: number | string;
      balance_after: number | string;
      metric: string | null;
      created_at: string;
    }>((from, to) =>
      client
        .from('credit_ledger')
        .select('id,user_id,reservation_id,entry_type,delta,balance_after,metric,created_at')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAll<{
      id: number;
      user_id: string;
      metric: string;
      credits: number | string;
      status: string;
      expires_at: string;
      created_at: string;
    }>((from, to) =>
      client
        .from('credit_reservations')
        .select('id,user_id,metric,credits,status,expires_at,created_at')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAll<{
      metric: string;
      display_name: string;
      credit_cost: number | string;
      enabled: boolean;
    }>((from, to) =>
      client
        .from('credit_price_rules')
        .select('metric,display_name,credit_cost,enabled')
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ]);

  const nowMs = Date.now();
  const staleReserved = reservations.filter((r) => r.status === 'reserved' && Date.parse(r.expires_at) <= nowMs);
  const activeReserved = reservations.filter((r) => r.status === 'reserved' && Date.parse(r.expires_at) > nowMs);

  const ledgerByUser = new Map<string, typeof ledger>();
  const entryTypeCounts: Record<string, { count: number; sumDelta: number }> = {};
  let zeroDeltaCount = 0;

  for (const row of ledger) {
    const delta = Number(row.delta || 0);
    if (delta === 0) zeroDeltaCount += 1;
    const bucket = entryTypeCounts[row.entry_type] || { count: 0, sumDelta: 0 };
    bucket.count += 1;
    bucket.sumDelta = Number((bucket.sumDelta + delta).toFixed(4));
    entryTypeCounts[row.entry_type] = bucket;

    const list = ledgerByUser.get(row.user_id) || [];
    list.push(row);
    ledgerByUser.set(row.user_id, list);
  }

  let balanceMismatchCount = 0;
  let timelineJumpCount = 0;
  let formulaDriftCount = 0;
  const mismatchSamples: Array<{
    userId: string;
    accountBalance: number;
    ledgerSum: number;
    diff: number;
    lifetimeGranted: number;
    lifetimeSpent: number;
  }> = [];

  for (const acc of accounts) {
    const rows = ledgerByUser.get(acc.user_id) || [];
    const ledgerSum = Number(rows.reduce((sum, r) => sum + Number(r.delta || 0), 0).toFixed(4));
    const accBalance = Number(Number(acc.balance || 0).toFixed(4));
    const granted = Number(Number(acc.lifetime_granted || 0).toFixed(4));
    const spent = Number(Number(acc.lifetime_spent || 0).toFixed(4));
    const diff = Number((accBalance - ledgerSum).toFixed(4));

    if (Math.abs(diff) > 0.0001) {
      balanceMismatchCount += 1;
      if (mismatchSamples.length < 10) {
        mismatchSamples.push({
          userId: acc.user_id,
          accountBalance: accBalance,
          ledgerSum,
          diff,
          lifetimeGranted: granted,
          lifetimeSpent: spent,
        });
      }
    }

    if (Math.abs(granted - spent - accBalance) > 0.0001) {
      formulaDriftCount += 1;
    }

    let running = 0;
    let userJumped = false;
    for (const r of rows) {
      running = Number((running + Number(r.delta || 0)).toFixed(4));
      const recordedAfter = Number(Number(r.balance_after || 0).toFixed(4));
      if (Math.abs(running - recordedAfter) > 0.0001) {
        userJumped = true;
      }
    }
    if (userJumped) timelineJumpCount += 1;
  }

  const report = {
    targetHost: host,
    auditedAt: new Date().toISOString(),
    accounts: {
      total: accounts.length,
      totalBalance: Number(accounts.reduce((s, a) => s + Number(a.balance || 0), 0).toFixed(4)),
      totalLifetimeGranted: Number(accounts.reduce((s, a) => s + Number(a.lifetime_granted || 0), 0).toFixed(4)),
      totalLifetimeSpent: Number(accounts.reduce((s, a) => s + Number(a.lifetime_spent || 0), 0).toFixed(4)),
    },
    ledger: {
      totalRows: ledger.length,
      zeroDeltaRows: zeroDeltaCount,
      byEntryType: entryTypeCounts,
    },
    reservations: {
      total: reservations.length,
      staleExpiredReserved: staleReserved.length,
      staleExpiredCredits: Number(staleReserved.reduce((s, r) => s + Number(r.credits || 0), 0).toFixed(4)),
      activeReserved: activeReserved.length,
    },
    anomalies: {
      balanceVsLedgerSumMismatchAccounts: balanceMismatchCount,
      grantedMinusSpentVsBalanceDriftAccounts: formulaDriftCount,
      balanceAfterTimelineJumpAccounts: timelineJumpCount,
      mismatchSamples,
    },
    priceRules: rules,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error('[audit-credit-ledger] failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
