/**
 * Grounded LLM JD extraction (layer 1, step 3). Dry-run by default.
 *
 * Selects active jobs whose `requirements_structured.llm` is missing or stale,
 * sends one unique body to `qwen-flash`, verifies every quote against that body
 * and previews/writes an additive `requirements_structured.llm` patch. The
 * description, lifecycle columns and parser output are never written.
 *
 * `--promote` (off by default) additionally lifts verified values into the
 * fields the UI reads: empty `sections` / `facets.skills`, plus the
 * `workplace_type` / `experience_min_years` columns when they are NULL. It never
 * overwrites an existing value and never touches sponsorship, salary, deadline
 * or lifecycle columns. Rows whose llm block is already current are promoted
 * without another model call.
 *
 *   tsx scripts/jd-grounded-extraction.ts --limit=15 --order=newest
 *   tsx scripts/jd-grounded-extraction.ts --limit=200 --apply --concurrency=2
 *   tsx scripts/jd-grounded-extraction.ts --limit=30 --promote --order=newest
 *   tsx scripts/jd-grounded-extraction.ts --limit=30 --promote --apply --order=newest
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import {
  EXTRACTION_PROMPT,
  LLM_EXTRACTION_VERSION,
  LLM_META_KEYS,
  LLM_SECTION_KEYS,
  buildStructuredPatch,
  hashJdText,
  normalizeJdText,
  parseExtractionPayload,
  verifyEvidence,
  type LlmMeta,
  type LlmStructuredPayload,
  type LlmStructuredRequirements,
  type VerifiedExtraction,
} from '../src/lib/job-llm-extraction';
import {
  isLlmCurrent,
  isPromotableWrite,
  llmPayloadToVerified,
  planPromotions,
  summarizeSkips,
  type PlanPromotionsResult,
} from '../src/lib/job-llm-promotion';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INPUT_YUAN_PER_MTOK = 0.15;
const OUTPUT_YUAN_PER_MTOK = 1.5;
const MAX_OUTPUT_TOKENS = 4000;

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, value] = arg.replace(/^--/, '').split('=');
    return [key, value ?? 'true'];
  }),
);
const env = { ...loadEnv(), ...process.env };
const numberArg = (key: string, fallback: number): number => Number(args.get(key) ?? fallback);
const apply = args.get('apply') === 'true';
const promote = args.get('promote') === 'true';
const limit = Math.max(1, Math.min(numberArg('limit', 25), 5000));
const batchArg = args.get('batch');
const pageSize = Math.max(1, Math.min(batchArg && batchArg !== 'true' ? Number(batchArg) : 200, 500));
const concurrency = Math.max(1, Math.min(numberArg('concurrency', 2), 8));
const model = args.get('model') ?? 'qwen-flash';
const company = args.get('company') || null;
const newestFirst = args.get('order') !== 'oldest';
const maxInputChars = Math.max(2000, numberArg('max-input-chars', 12000));
const requestTimeoutMs = Math.max(5000, numberArg('timeout', 60000));
const retries = Math.max(0, numberArg('retries', 2));
const scanMax = Math.max(limit, numberArg('scan-max', 5000));

const target = (args.get('target') || env.UPSTREAM_SUPABASE_URL || env.SUPABASE_URL || '').replace(/\/$/, '');
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!target || !serviceKey) {
  console.error('UPSTREAM_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}
if (!env.DASHSCOPE_API_KEY) {
  console.error('DASHSCOPE_API_KEY missing');
  process.exit(1);
}
const host = new URL(target).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
const apiBase = (env.ALIBABA_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '');

console.log(`target      ${target} (${host})`);
console.log(`mode        ${apply ? 'APPLY' : 'dry-run'}${promote ? ' + promote' : ''}`);
console.log(`model       ${model} @ ${apiBase}`);
console.log(
  `limit       ${limit}, batch ${pageSize}, concurrency ${concurrency}, order ${newestFirst ? 'newest' : 'oldest'}` +
    `${company ? `, company ${company}` : ''}, max chars ${maxInputChars}`,
);
if (apply && isLoopback) {
  console.error('\nRefusing to write: the target is the local read-only proxy. Set UPSTREAM_SUPABASE_URL.');
  process.exit(2);
}

const client = createClient(target, serviceKey, { auth: { persistSession: false } });

interface JobRow {
  id: number;
  company: string | null;
  title: string | null;
  job_url: string | null;
  description: string | null;
  requirements_structured: LlmStructuredRequirements | null;
  field_evidence: unknown;
  workplace_type: string | null;
  experience_min_years: number | string | null;
}
interface PreviewRow {
  id: number;
  company: string | null;
  hash: string;
  result: VerifiedExtraction;
  reused: boolean;
  plan: PlanPromotionsResult | null;
}
interface FieldStat { accepted: number; rejected_no_evidence: number }

const FIELD_PATHS = ['summary', ...LLM_SECTION_KEYS.map((key) => `sections.${key}`), 'skills',
  ...LLM_META_KEYS.map((key) => `meta.${key}`)];
const fieldStats: Record<string, FieldStat> = Object.fromEntries(
  FIELD_PATHS.map((field) => [field, { accepted: 0, rejected_no_evidence: 0 }]),
);
const stats = {
  scanned: 0, selected: 0, extracted: 0, calls: 0, cache_hits: 0, parse_failures: 0,
  http_errors: 0, retries: 0, skipped_current: 0, skipped_short: 0, written: 0,
  write_failed: 0, prompt_tokens: 0, completion_tokens: 0,
  reused_llm: 0, promoted_rows: 0, promoted_fields: 0, skipped_nothing: 0,
  section_fields: 0, skill_fields: 0, workplace_fields: 0, years_fields: 0,
};
const ranAt = new Date().toISOString();
const preview: PreviewRow[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sourceFor(row: JobRow): string | null {
  const text = normalizeJdText(row.description ?? '');
  if (text.length < 40) return null;
  return text.length > maxInputChars ? text.slice(0, maxInputChars) : text;
}

function bumpField(fieldPath: string, kind: keyof FieldStat): void {
  const entry = fieldStats[fieldPath.replace(/\[\d+\]$/, '')];
  if (entry) entry[kind] += 1;
}

async function callModel(source: string): Promise<
  { text: string; promptTokens: number; completionTokens: number } | null
> {
  let jsonFormat = true;
  let attempts = 0;
  let lastError = '';
  while (attempts <= retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: EXTRACTION_PROMPT },
          { role: 'user', content: `<jd>\n${source}\n</jd>` },
        ],
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
      };
      if (jsonFormat) body.response_format = { type: 'json_object' };
      const response = await fetch(`${apiBase}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DASHSCOPE_API_KEY}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.status === 400 && jsonFormat) {
        const text = await response.text();
        if (/response_format|json_object/i.test(text)) {
          jsonFormat = false;
          continue;
        }
        stats.http_errors += 1;
        console.error(`model 400: ${text.slice(0, 200)}`);
        return null;
      }
      if (response.status === 429 || response.status >= 500) {
        attempts += 1;
        stats.retries += 1;
        const retryAfter = Number(response.headers.get('retry-after') ?? 0);
        await sleep(Math.min(30_000, Math.max(
          retryAfter > 0 ? retryAfter * 1000 : 0,
          1000 * 2 ** attempts + Math.random() * 400,
        )));
        continue;
      }
      if (!response.ok) {
        stats.http_errors += 1;
        console.error(`model HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
        return null;
      }
      const payload = (await response.json()) as {
        choices?: { message?: { content?: unknown } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = payload.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        stats.http_errors += 1;
        lastError = 'empty completion';
        return null;
      }
      return {
        text: content,
        promptTokens: payload.usage?.prompt_tokens ?? 0,
        completionTokens: payload.usage?.completion_tokens ?? 0,
      };
    } catch (error) {
      clearTimeout(timer);
      attempts += 1;
      stats.retries += 1;
      lastError = error instanceof Error ? error.message : String(error);
      await sleep(Math.min(8000, 500 * 2 ** attempts));
    }
  }
  stats.http_errors += 1;
  console.error(`model request failed: ${lastError || 'retries exhausted'}`);
  return null;
}

const cache = new Map<string, VerifiedExtraction | null>();
const inflight = new Map<string, Promise<VerifiedExtraction | null>>();

async function extractionFor(hash: string, source: string): Promise<VerifiedExtraction | null> {
  if (cache.has(hash)) {
    stats.cache_hits += 1;
    return cache.get(hash) ?? null;
  }
  const pending = inflight.get(hash);
  if (pending) {
    stats.cache_hits += 1;
    return pending;
  }
  const task = (async (): Promise<VerifiedExtraction | null> => {
    stats.calls += 1;
    const response = await callModel(source);
    if (!response) return null;
    stats.prompt_tokens += response.promptTokens;
    stats.completion_tokens += response.completionTokens;
    const parsed = parseExtractionPayload(response.text);
    if (!parsed) {
      stats.parse_failures += 1;
      return null;
    }
    return verifyEvidence(parsed, source);
  })().then((result) => {
    cache.set(hash, result);
    return result;
  }).finally(() => {
    inflight.delete(hash);
  });
  inflight.set(hash, task);
  return task;
}

function recordFields(result: VerifiedExtraction): void {
  for (const fieldPath of Object.keys(result.evidence)) bumpField(fieldPath, 'accepted');
  for (const fieldPath of result.rejected) bumpField(fieldPath, 'rejected_no_evidence');
}

function metaSummary(meta: LlmMeta): string {
  const years = meta.min_years_exp === null ? '-' : `${meta.min_years_exp}y`;
  return [
    meta.workplace_mode ?? '-', meta.experience_band ?? '-', years,
    meta.salary_quote ? 'salary' : '-', meta.start_term ? 'start' : '-', meta.visa_statement ?? '-',
  ].join('|');
}

/** Promotion plan for one row; pure, so the dry-run and the write agree. */
function planFor(row: JobRow, structured: LlmStructuredRequirements, llm: LlmStructuredPayload) {
  return planPromotions({
    structured,
    llm,
    columns: { workplace_type: row.workplace_type, experience_min_years: row.experience_min_years },
    fieldEvidence: row.field_evidence,
  });
}

/** True when the stored llm block can be promoted without a new model call. */
function canReuse(row: JobRow, source: string): boolean {
  return promote && isLlmCurrent(row.requirements_structured, LLM_EXTRACTION_VERSION, hashJdText(source));
}

function recordPromotion(plan: PlanPromotionsResult): void {
  if (plan.promoted.length > 0) {
    stats.promoted_rows += 1;
    stats.promoted_fields += plan.promoted.length;
  }
  for (const field of plan.promoted) {
    if (field.startsWith('sections.')) stats.section_fields += 1;
    else if (field === 'facets.skills') stats.skill_fields += 1;
    else if (field === 'workplace_type') stats.workplace_fields += 1;
    else if (field === 'experience_min_years') stats.years_fields += 1;
  }
}

function formatSkip(plan: PlanPromotionsResult | null): string {
  if (!plan) return 'skipped=[]';
  return `skipped=[${plan.skipped.map((item) => JSON.stringify(item)).join(',')}]`;
}

async function processRow(row: JobRow): Promise<void> {
  const source = sourceFor(row);
  if (!source) {
    stats.skipped_short += 1;
    return;
  }
  const hash = hashJdText(source);
  const reuse = canReuse(row, source);
  let result: VerifiedExtraction;
  if (reuse) {
    const stored = row.requirements_structured?.llm;
    if (!stored) {
      stats.skipped_current += 1;
      return;
    }
    stats.reused_llm += 1;
    result = llmPayloadToVerified(stored);
  } else {
    const extracted = await extractionFor(hash, source);
    if (!extracted) {
      console.error(`no extraction for id=${row.id} ${row.company ?? '-'}`);
      return;
    }
    stats.extracted += 1;
    recordFields(extracted);
    result = extracted;
  }

  const patch = reuse ? null : buildStructuredPatch(row.requirements_structured, result, {
    version: LLM_EXTRACTION_VERSION, inputHash: hash, at: ranAt,
  });
  const base: LlmStructuredRequirements = patch ?? row.requirements_structured ?? {};
  const llm = reuse ? (row.requirements_structured?.llm ?? null) : (patch?.llm ?? null);
  const plan = promote && llm ? planFor(row, base, llm) : null;

  preview.push({ id: row.id, company: row.company, hash, result, reused: reuse, plan });
  if (plan) recordPromotion(plan);
  const suffix = promote
    ? ` · promoted=[${(plan?.promoted ?? []).join(',')}] · ${formatSkip(plan)}` +
      `${reuse ? ' · reused_llm' : ''}`
    : '';
  console.log(
    `[${reuse ? '-' : stats.extracted}/${stats.selected}] id=${row.id} ${row.company ?? '-'}` +
      ` · fields ${Object.keys(result.evidence).length} · rejected ${result.rejected.length}${suffix}`,
  );
  if (!apply) return;

  const writes: Record<string, unknown> = {};
  const structuredOut = plan?.structuredPatch ?? patch;
  if (structuredOut) writes.requirements_structured = structuredOut;
  if (plan?.columnPatch) Object.assign(writes, plan.columnPatch);
  if (plan?.evidencePatch) writes.field_evidence = plan.evidencePatch;

  if (Object.keys(writes).length === 0) {
    // Already extracted and already promoted: nothing to write, nothing to undo.
    stats.skipped_current += 1;
    return;
  }
  if (!isPromotableWrite(writes)) {
    stats.write_failed += 1;
    console.error(`write guard tripped for ${row.id}: ${Object.keys(writes).join(',')}`);
    return;
  }
  const { error } = await client.from('jobs_v3')
    .update(writes)
    .eq('id', row.id)
    .eq('is_active', true);
  if (error) {
    stats.write_failed += 1;
    console.error(`write failed ${row.id}: ${error.message}`);
    return;
  }
  stats.written += 1;
}

async function main(): Promise<void> {
  const selected: JobRow[] = [];
  let cursor = newestFirst ? 2_147_483_647 : 0;
  while (selected.length < limit && stats.scanned < scanMax) {
    let query = client.from('jobs_v3')
      .select('id,company,title,job_url,description,requirements_structured,field_evidence,workplace_type,experience_min_years')
      .eq('is_active', true)
      .eq('is_closed', false)
      .not('description', 'is', null)
      .neq('description', '')
      .order('id', { ascending: !newestFirst })
      .limit(pageSize);
    query = newestFirst ? query.lt('id', cursor) : query.gt('id', cursor);
    if (company) query = query.eq('company', company);
    const { data, error } = await query;
    if (error) throw new Error(`select failed: ${error.message}`);
    const rows = (data ?? []) as JobRow[];
    if (rows.length === 0) break;
    stats.scanned += rows.length;
    cursor = rows[rows.length - 1].id;
    for (const row of rows) {
      if (selected.length >= limit) break;
      const source = sourceFor(row);
      if (!source) {
        stats.skipped_short += 1;
        continue;
      }
      const previous = row.requirements_structured?.llm;
      if (previous?.version === LLM_EXTRACTION_VERSION && previous.input_hash === hashJdText(source)) {
        if (!promote || !row.requirements_structured) {
          stats.skipped_current += 1;
          continue;
        }
        // Already extracted: promotion can still have work to do, and reusing
        // the stored block keeps this pass free.
        const pendingPlan = planFor(row, row.requirements_structured, previous);
        if (pendingPlan.structuredPatch || pendingPlan.columnPatch) {
          selected.push(row);
        } else {
          stats.skipped_current += 1;
        }
        continue;
      }
      selected.push(row);
    }
    if (rows.length < pageSize) break;
  }

  stats.selected = selected.length;
  console.log(`\nscanned ${stats.scanned}, selected ${selected.length} for extraction\n`);
  for (let index = 0; index < selected.length; index += concurrency) {
    await Promise.all(selected.slice(index, index + concurrency).map((row) => processRow(row)));
  }

  const costYuan = (stats.prompt_tokens / 1_000_000) * INPUT_YUAN_PER_MTOK
    + (stats.completion_tokens / 1_000_000) * OUTPUT_YUAN_PER_MTOK;
  console.log('\n=== statistics ===');
  console.log(JSON.stringify(stats, null, 2));
  console.log(`tokens      prompt ${stats.prompt_tokens}, completion ${stats.completion_tokens}, ` +
    `total ${stats.prompt_tokens + stats.completion_tokens}`);
  console.log(`cost        ¥${costYuan.toFixed(4)} for ${stats.calls} unique bodies`);
  console.log(`per 1k JDs  ${stats.calls > 0 ? `¥${((costYuan / stats.calls) * 1000).toFixed(2)}` : 'n/a'}` +
    ` (input ¥${INPUT_YUAN_PER_MTOK}/M, output ¥${OUTPUT_YUAN_PER_MTOK}/M)`);

  console.log('\n=== per-field evidence ===');
  console.log('field'.padEnd(30) + 'accepted'.padStart(10) + 'rejected_no_evidence'.padStart(23));
  for (const fieldPath of FIELD_PATHS) {
    const entry = fieldStats[fieldPath];
    console.log(fieldPath.padEnd(30) + String(entry.accepted).padStart(10)
      + String(entry.rejected_no_evidence).padStart(23));
  }

  for (const item of preview.slice(0, 5)) {
    const patch = buildStructuredPatch(null, item.result, {
      version: LLM_EXTRACTION_VERSION, inputHash: item.hash, at: ranAt,
    });
    console.log(`\n=== llm payload id=${item.id} ${item.company ?? '-'} ===`);
    console.log(JSON.stringify(patch?.llm ?? null, null, 2));
  }

  console.log('\n=== 30-row summary ===');
  console.log('id'.padEnd(9) + 'company'.padEnd(26) + 'resp'.padStart(5) + 'req'.padStart(5)
    + 'pref'.padStart(5) + 'phys'.padStart(5) + 'skill'.padStart(6));
  for (const item of preview.slice(0, 30)) {
    const sections = item.result.sections;
    console.log(String(item.id).padEnd(9) + (item.company ?? '-').slice(0, 24).padEnd(26)
      + String(sections.responsibilities?.length ?? 0).padStart(5)
      + String(sections.requirements?.length ?? 0).padStart(5)
      + String(sections.preferred?.length ?? 0).padStart(5)
      + String(sections.physical?.length ?? 0).padStart(5)
      + String(item.result.skills.length).padStart(6) + `  ${metaSummary(item.result.meta)}`);
  }
  if (promote) {
    const plans = preview
      .map((item) => item.plan)
      .filter((plan): plan is PlanPromotionsResult => plan !== null);
    const withWork = preview.filter(
      (item): item is PreviewRow & { plan: PlanPromotionsResult } =>
        Boolean(item.plan && item.plan.promoted.length > 0),
    );
    console.log('\n=== promotion ===');
    console.log(`rows with work    ${withWork.length}/${plans.length}`);
    console.log(`fields            sections ${stats.section_fields}, facets.skills ${stats.skill_fields},`
      + ` workplace_type ${stats.workplace_fields}, experience_min_years ${stats.years_fields}`);
    console.log('skipped (field:reason)');
    const skipCounts = summarizeSkips(plans);
    for (const [key, count] of Object.entries(skipCounts).sort((a, b) => b[1] - a[1])) {
      console.log('  ' + key.padEnd(42) + String(count).padStart(5));
    }
    console.log('\n=== promoted fields (first 20) ===');
    console.log('id'.padEnd(9) + 'company'.padEnd(24) + 'promoted');
    for (const item of withWork.slice(0, 20)) {
      console.log(String(item.id).padEnd(9) + (item.company ?? '-').slice(0, 22).padEnd(24)
        + item.plan.promoted.join(','));
    }
    const quotes = withWork
      .filter((item) => Boolean(item.plan.evidencePatch))
      .slice(0, 3);
    for (const item of quotes) {
      const fields = (item.plan.evidencePatch?.fields ?? {}) as Record<string, { quote?: string }>;
      for (const [field, entry] of Object.entries(fields)) {
        console.log(`evidence id=${item.id} ${field}: ${(entry.quote ?? '').slice(0, 120)}`);
      }
    }
  }

  if (!apply) {
    console.log('\nDry-run only. Re-run with --apply to write requirements_structured.llm'
      + `${promote ? ' + promoted fields' : ''}.`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
