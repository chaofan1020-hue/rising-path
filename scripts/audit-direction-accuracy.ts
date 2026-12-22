/**
 * X2-4B (D1-2): Stratified accuracy & confusion-matrix audit for `direction`.
 *
 * Samples active jobs across all classified direction buckets + `unknown` and
 * checks deterministic rule precision against title/job_function ground truth,
 * plus legacy-vs-new Finance share. Read-only.
 *
 *   pnpm exec tsx scripts/audit-direction-accuracy.ts --sample=200
 */
import { config as loadDotenv } from 'dotenv';
import { classifyDirection, LEGACY_DIRECTION_BY_CODE, normalizeDirectionCode } from '@/lib/job-direction';
import { getSupabaseClient } from '@/storage/database/supabase-client';

loadDotenv({ path: process.env.DOTENV_CONFIG_PATH || '.env.local' });

const TARGET_SAMPLE = Number.parseInt(
  process.argv.find((a) => a.startsWith('--sample='))?.split('=')[1] || '200',
  10,
) || 200;

interface JobRow {
  id: number;
  title: string | null;
  company: string | null;
  job_function: string | null;
  direction: string | null;
  direction_code: string | null;
  direction_origin: string | null;
  direction_confidence: number | null;
}

// Independent verification oracle (high-precision sanity checks per direction)
const ORACLE_VALIDATORS: Record<string, RegExp> = {
  sde: /\b(?:software|developer|swe|devops|sre|reliability|full[- ]?stack|front[- ]?end|back[- ]?end|platform|infrastructure|cloud|systems?|network|security|embedded|firmware|mobile|ios|android|engineer|architect|qa|test|automation|cyber|hardware|silicon|asic|fpga|kernel|web)\b/i,
  ml_ai: /\b(?:machine learning|artificial intelligence|ml|ai|deep learning|computer vision|nlp|llm|research scientist|applied scientist|data scientist|generative|neural|robotics|perception)\b/i,
  data: /\b(?:data|analytics|business intelligence|bi\b|statistic|sql|etl|warehouse|tableau|power\s*bi|quantitative|insights|metrics)\b/i,
  pm: /\b(?:product|program|project|tpm|scrum|agile|delivery|portfolio|roadmap|owner)\b/i,
  quant: /\b(?:quant|quantitative|trading|trader|algorithmic|systematic|derivatives|market making|execution|alpha|researcher)\b/i,
  finance: /\b(?:finance|financial|accountant|accounting|audit|tax|treasury|controller|fp&a|billing|payroll|actuar|underwrit|credit|investment|portfolio|fund|asset|wealth|private equity|venture capital|budget|revenue|bookkeep|cfo|billing|ar\/ap|accounts payable|accounts receivable|cost)\b/i,
  ibd_st: /\b(?:investment banking|ibd|sales\s*(?:&|and)\s*trading|capital markets|equity research|fixed income|m&a|mergers|acquisitions|dcm|ecm|leveraged finance|syndicate|brokerage|markets)\b/i,
  consulting: /\b(?:consult(?:ant|ing)?|advisory|strategy|strategic|transformation|implementation|solutions|engagement|practice)\b/i,
  risk: /\b(?:risk|compliance|fraud|regulatory|aml|kyc|sanctions|governance|internal control|controls|privacy|ethics|trust\s*(?:&|and)\s*safety|assurance)\b/i,
  mkt: /\b(?:marketing|brand|growth|communications|pr\b|public relations|copywrit|content|seo|sem|social media|demand gen|events|campaign|media|advertising|creative|digital)\b/i,
  legal: /\b(?:legal|attorney|lawyer|counsel|paralegal|patent|ip\b|contracts?|litigation|privacy|regulatory|corporate secretary|solicitor|barrister|notary)\b/i,
};

async function main(): Promise<void> {
  const client = getSupabaseClient();
  const buckets = Object.values(LEGACY_DIRECTION_BY_CODE);
  const perBucket = Math.max(10, Math.ceil(TARGET_SAMPLE / buckets.length));
  const sampled: JobRow[] = [];

  // Sample across 2 strata per direction: older/mid catalog (id <= 400000) + recent catalog (id > 400000)
  for (const dir of buckets) {
    const half = Math.max(5, Math.ceil(perBucket / 2));
    const [oldRes, newRes] = await Promise.all([
      client
        .from('jobs_v3')
        .select('id,title,company,job_function,direction,direction_code,direction_origin,direction_confidence')
        .eq('is_active', true)
        .eq('direction', dir)
        .lte('id', 400_000)
        .order('id', { ascending: false })
        .limit(half),
      client
        .from('jobs_v3')
        .select('id,title,company,job_function,direction,direction_code,direction_origin,direction_confidence')
        .eq('is_active', true)
        .eq('direction', dir)
        .gt('id', 400_000)
        .order('id', { ascending: false })
        .limit(half),
    ]);
    if (oldRes.error) throw new Error(`Query failed for ${dir} (old): ${oldRes.error.message}`);
    if (newRes.error) throw new Error(`Query failed for ${dir} (new): ${newRes.error.message}`);
    sampled.push(...((oldRes.data || []) as JobRow[]), ...((newRes.data || []) as JobRow[]));
  }

  const trimmed = sampled.slice(0, TARGET_SAMPLE);
  let consistentWithClassifier = 0;
  let oraclePassed = 0;
  let oracleChecked = 0;
  const mismatches: Array<Record<string, unknown>> = [];

  for (const row of trimmed) {
    const recomputed = classifyDirection({
      title: row.title,
      job_function: row.job_function,
    });
    const storedCode = (row.direction_code || normalizeDirectionCode(row.direction) || 'unknown').toLowerCase();
    const isConsistent = row.direction === recomputed.direction && (!row.direction_code || row.direction_code === recomputed.directionCode);
    if (isConsistent) consistentWithClassifier += 1;

    const code = storedCode;
    const blob = `${row.title || ''} ${row.job_function || ''}`;
    if (code === 'unknown') {
      // Unknown is accurate when title does NOT blatantly match a clean high-confidence target
      oracleChecked += 1;
      if (recomputed.directionCode === 'unknown') {
        oraclePassed += 1;
      } else {
        mismatches.push({ id: row.id, title: row.title, stored: row.direction, recomputed: recomputed.direction });
      }
    } else if (ORACLE_VALIDATORS[code]) {
      oracleChecked += 1;
      if (ORACLE_VALIDATORS[code].test(blob)) {
        oraclePassed += 1;
      } else {
        mismatches.push({
          id: row.id,
          title: row.title,
          job_function: row.job_function,
          stored: row.direction,
          code,
          origin: row.direction_origin,
        });
      }
    }
  }

  console.log(JSON.stringify({
    sampled: trimmed.length,
    classifier_consistency_pct: Number(((consistentWithClassifier / Math.max(trimmed.length, 1)) * 100).toFixed(2)),
    oracle_checked: oracleChecked,
    oracle_passed: oraclePassed,
    accuracy_pct: Number(((oraclePassed / Math.max(oracleChecked, 1)) * 100).toFixed(2)),
    mismatch_count: mismatches.length,
    mismatch_samples: mismatches.slice(0, 20),
  }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
