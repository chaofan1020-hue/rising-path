/**
 * Read-only dry-run audit for V1-1 sponsorship parser (`parseSponsorshipFromText`).
 * Compares existing DB `sponsorship` values against the new parser without mutating DB.
 *
 * Usage:
 *   .\node_modules\.bin\tsx.cmd scripts/audit-sponsorship-v2.ts --limit=1000
 */
import { config as loadDotenv } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { parseSponsorshipFromText, type SponsorshipReason, type SponsorshipState } from '@/lib/job-sponsorship-parser';

loadDotenv({ path: '.env.local', quiet: true });

function parseLimitArg(): number {
  const flag = process.argv.find((arg) => arg.startsWith('--limit='));
  const raw = flag ? Number(flag.slice('--limit='.length)) : 1000;
  return Number.isFinite(raw) && raw > 0 ? Math.min(Math.trunc(raw), 5000) : 1000;
}

interface JobAuditRow {
  id: number;
  company: string;
  title: string;
  country_code: string | null;
  sponsorship: string | null;
  description: string | null;
}

interface FlipSample {
  id: number;
  company: string;
  title: string;
  country_code: string | null;
  oldState: string;
  newState: SponsorshipState;
  reason: SponsorshipReason;
  quote: string | null;
}

function normOld(raw: string | null): 'yes' | 'no' | 'unknown' {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'yes' || s === 'no') return s;
  return 'unknown';
}

async function main() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    throw new Error('Missing Supabase key in environment (.env.local)');
  }

  const limit = parseLimitArg();
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const rows: JobAuditRow[] = [];
  let cursorId: number | null = null;
  const pageSize = 250;

  while (rows.length < limit) {
    const batchLimit = Math.min(pageSize, limit - rows.length);
    let query = supabase
      .from('jobs_v3')
      .select('id,company,title,country_code,sponsorship,description')
      .eq('is_active', true)
      .not('description', 'is', null)
      .order('id', { ascending: false })
      .limit(batchLimit);
    if (cursorId !== null) {
      query = query.lt('id', cursorId);
    }
    const { data, error } = await query;

    if (error) {
      throw new Error(`Query failed: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    for (const item of data as JobAuditRow[]) {
      rows.push(item);
      if (cursorId === null || item.id < cursorId) cursorId = item.id;
    }
    if (data.length < batchLimit) break;
  }

  const matrix: Record<string, number> = {};
  const reasonCounts: Record<string, number> = {};
  const flips: Record<string, FlipSample[]> = {
    'yes->unknown': [],
    'yes->no': [],
    'no->unknown': [],
    'no->yes': [],
    'unknown->yes': [],
    'unknown->no': [],
  };

  for (const row of rows) {
    const oldState = normOld(row.sponsorship);
    const parsed = parseSponsorshipFromText(row.description);
    const pair = `${oldState}->${parsed.state}`;
    matrix[pair] = (matrix[pair] ?? 0) + 1;
    reasonCounts[parsed.reason] = (reasonCounts[parsed.reason] ?? 0) + 1;

    if (oldState !== parsed.state && flips[pair] && flips[pair].length < 8) {
      flips[pair].push({
        id: row.id,
        company: row.company,
        title: row.title,
        country_code: row.country_code,
        oldState,
        newState: parsed.state,
        reason: parsed.reason,
        quote: parsed.quote,
      });
    }
  }

  console.log(`\n=== Sponsorship V2 Dry-Run Audit (${rows.length} active jobs with description) ===`);
  console.log('\nConfusion Matrix (old -> new):');
  for (const [k, v] of Object.entries(matrix).sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`  ${k.padEnd(18)} ${v}`);
  }

  console.log('\nNew Reason Breakdown:');
  for (const [k, v] of Object.entries(reasonCounts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(24)} ${v}`);
  }

  console.log('\nSample Flips (up to 8 per transition):');
  for (const [transition, samples] of Object.entries(flips)) {
    if (samples.length === 0) continue;
    console.log(`\n[${transition}] (${matrix[transition] ?? 0} total)`);
    for (const sample of samples) {
      const q = (sample.quote ?? '').slice(0, 140);
      console.log(`  #${sample.id} [${sample.country_code ?? '??'}] ${sample.company} — ${sample.title} (${sample.reason}) :: "${q}"`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
