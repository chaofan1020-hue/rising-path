/**
 * Refresh `requirements_structured.facets.skills` with the zero-AI JD extractor.
 *
 * Why: the historical `v3-rules-2026-12-01` parser built skills with plain
 * substring matching (`"excel" in description`), so "excellence" -> excel,
 * "scalable" -> scala, "trust" -> rust, "go for" -> go. Those false positives
 * are stored in production and shown on job cards. This script re-derives the
 * skills for every active job from the official description with the curated,
 * word-boundary extractor (`src/lib/job-text-extractor.ts`) and only touches
 * `requirements_structured` / `field_evidence`.
 *
 * Safety:
 *   - dry-run by default; `--apply` is required to write
 *   - refuses to write against loopback unless `--allow-loopback` is explicit
 *     (the production host reaches its own PostgREST on 127.0.0.1:3000)
 *   - never touches description, is_active, is_closed, or updated_at
 *   - preserves every other key in `requirements_structured` (sections, facets,
 *     llm payloads) and skips rows that carry an `llm` extraction
 *   - keyset pagination by id: resumable via `--from-id`
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-skills-refresh.ts --limit=500
 *   pnpm exec tsx scripts/backfill-skills-refresh.ts --ids=694485,694315
 *   pnpm exec tsx scripts/backfill-skills-refresh.ts --limit=500 --apply
 *   pnpm exec tsx scripts/backfill-skills-refresh.ts --apply --concurrency=4
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectPollutedDescription } from '../src/lib/job-description-quality';
import { extractSkillsFromDescription } from '../src/lib/job-text-extractor';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const SKILLS_RULES = 'jd-rules-2026-12-30-s12-3';
const MAX_SKILLS = 16;

/**
 * Tokens the historical parser stored for healthcare / logistics / trade jobs
 * that the curated technical vocabulary does not cover. They are only salvaged
 * when the old row had them *and* the word still appears in the description, so
 * the refresh never turns a nurse's "CPR" or a warehouse "forklift" into an
 * empty skill list while it deletes the substring false positives.
 */
const TRUSTED_LEGACY_SKILLS: Array<{ token: string; label: string; pattern: RegExp }> = [
  { token: 'cpr', label: 'CPR', pattern: /\bCPR\b/ },
  { token: 'bls', label: 'BLS', pattern: /\bBLS\b/ },
  { token: 'acls', label: 'ACLS', pattern: /\bACLS\b/ },
  { token: 'clinical', label: 'Clinical', pattern: /\bclinical\b/i },
  { token: 'forklift', label: 'Forklift', pattern: /\bforklift\b/i },
  { token: 'cdl', label: 'CDL', pattern: /\bCDL\b/ },
  { token: 'nosql', label: 'NoSQL', pattern: /\bNoSQL\b/i },
];

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^["']|["']$/g, '')];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const clean = arg.replace(/^--/, '');
    const eq = clean.indexOf('=');
    if (eq === -1) return [clean, 'true'];
    return [clean.slice(0, eq), clean.slice(eq + 1)];
  }),
);

const apply = args.get('apply') === 'true';
const allowLoopback = args.get('allow-loopback') === 'true';
const includePolluted = args.get('include-polluted') === 'true';
const skipCaseOnly = args.get('skip-case-only') === 'true';
const limitRaw = Number(args.get('limit') ?? 0);
const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : Infinity;
const batch = Math.min(Math.max(1, Number(args.get('batch') ?? 200)), 500);
const concurrency = Math.min(Math.max(1, Number(args.get('concurrency') ?? 4)), 16);
const sleepMs = Math.max(0, Number(args.get('sleep-ms') ?? 0));
const company = args.get('company') ?? null;
const idsArg = (args.get('ids') ?? '')
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value > 0);
const idsFile = args.get('ids-file') ?? null;
const fromId = Number(args.get('from-id') ?? 2_147_483_647);
const toId = Number(args.get('to-id') ?? 0);

const env = { ...loadEnv(), ...process.env };
const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}

const host = new URL(url).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
// Public deployments mount PostgREST under /rest/v1 (nginx); the container's own
// port serves it at the root, so the production host can pass --rest-prefix=.
const restPrefix = args.has('rest-prefix') ? (args.get('rest-prefix') ?? '') : '/rest/v1';
const restBase = `${new URL(url).origin}${restPrefix.replace(/\/$/, '')}/jobs_v3`;

console.log(`target      ${new URL(url).origin} (${host})`);
console.log(`mode        ${apply ? 'APPLY' : 'dry-run'}`);
console.log(
  `scope       ${Number.isFinite(limit) ? `limit ${limit}` : 'all active rows'}, batch ${batch}, concurrency ${concurrency}` +
    `${company ? `, company ${company}` : ''}${idsArg.length ? `, ids ${idsArg.join(',')}` : ''}`,
);

if (apply && isLoopback && !allowLoopback) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at localhost/loopback.\n' +
      'On the production host that is the real PostgREST; pass --allow-loopback explicitly.',
  );
  process.exit(2);
}

const headers: Record<string, string> = {
  apikey: key,
  authorization: `Bearer ${key}`,
  'content-type': 'application/json',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(urlString: string, init: RequestInit, label: string): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = await fetch(urlString, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(90_000) });
      if (res.ok) return res;
      // 409/416 are not retryable; 429/5xx/timeouts are.
      if (res.status !== 429 && res.status < 500) {
        throw new Error(`${label}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
      }
      lastError = new Error(`${label}: HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(400 * 2 ** attempt);
  }
  throw lastError instanceof Error ? lastError : new Error(`${label}: request failed`);
}

interface JobRow {
  id: number;
  company: string | null;
  title: string | null;
  job_url: string | null;
  description: string | null;
  requirements_structured: Record<string, unknown> | null;
  field_evidence: Record<string, unknown> | null;
}

const SELECT =
  'id,company,title,job_url,description,requirements_structured,field_evidence';

function buildSelectParams(batchSize: number, beforeId: number): string {
  const params = new URLSearchParams({
    select: SELECT,
    is_active: 'eq.true',
    is_closed: 'eq.false',
    description: 'neq.',
    id: `lt.${beforeId}`,
    order: 'id.desc',
    limit: String(batchSize),
  });
  if (company) params.set('company', `eq.${company}`);
  return params.toString();
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

interface Candidate {
  row: JobRow;
  nextSkills: string[];
  oldSkills: string[];
  patch: Record<string, unknown>;
  cleared: boolean;
  caseOnly: boolean;
}

const stats = {
  scanned: 0,
  exact_same: 0,
  case_only: 0,
  changed: 0,
  cleared: 0,
  filled: 0,
  skipped_llm: 0,
  skipped_polluted: 0,
  skills_removed: 0,
  skills_added: 0,
  legacy_salvaged: 0,
  written: 0,
  write_conflict: 0,
  write_failed: 0,
};

const samples: Array<Record<string, unknown>> = [];
let lastId: number | null = null;

function toLowerSet(list: unknown[]): Set<string> {
  return new Set(list.map((value) => String(value).toLowerCase()));
}

function evaluate(row: JobRow, now: string): Candidate | null {
  const structured = row.requirements_structured;
  if (structured && typeof structured === 'object' && structured.llm && typeof structured.llm === 'object') {
    stats.skipped_llm += 1;
    return null;
  }
  const description = text(row.description);
  if (!description) return null;
  if (!includePolluted && detectPollutedDescription(description).polluted) {
    stats.skipped_polluted += 1;
    return null;
  }

  const facetsIn = structured && typeof structured === 'object' && structured.facets && typeof structured.facets === 'object'
    ? { ...(structured.facets as Record<string, unknown>) }
    : {};
  const oldSkills = Array.isArray(facetsIn.skills) ? (facetsIn.skills as unknown[]) : [];
  const nextSkills = extractSkillsFromDescription(description, MAX_SKILLS, {
    title: row.title,
    company: row.company,
  });

  const oldExact = oldSkills.map((value) => String(value));

  const oldSet = toLowerSet(oldExact);
  const nextSet = toLowerSet(nextSkills);
  let salvaged = 0;
  for (const legacy of TRUSTED_LEGACY_SKILLS) {
    if (nextSkills.length >= MAX_SKILLS) break;
    if (nextSet.has(legacy.token)) continue;
    if (!oldSet.has(legacy.token)) continue;
    if (!legacy.pattern.test(description)) continue;
    nextSkills.push(legacy.label);
    nextSet.add(legacy.token);
    salvaged += 1;
  }
  if (salvaged > 0) stats.legacy_salvaged += salvaged;

  // Compare after the salvage step: a row whose stored array already equals
  // extraction + salvage is done, otherwise every run would rewrite it.
  if (oldExact.length === nextSkills.length && oldExact.every((value, index) => value === nextSkills[index])) {
    stats.exact_same += 1;
    return null;
  }
  const sameSet = oldSet.size === nextSet.size && [...oldSet].every((value) => nextSet.has(value));
  if (sameSet && skipCaseOnly) {
    stats.case_only += 1;
    return null;
  }

  const structuredOut: Record<string, unknown> = structured && typeof structured === 'object'
    ? { ...structured }
    : { sections: {}, item_count: 0, section_count: 0 };
  const facetsOut = { ...facetsIn };
  facetsOut.skills = nextSkills;
  facetsOut.skills_source = SKILLS_RULES;
  structuredOut.facets = facetsOut;

  const patch: Record<string, unknown> = { requirements_structured: structuredOut };

  const evidence: Record<string, unknown> = row.field_evidence && typeof row.field_evidence === 'object' && !Array.isArray(row.field_evidence)
    ? { ...row.field_evidence }
    : { version: 1 };
  const fields = evidence.fields && typeof evidence.fields === 'object' && !Array.isArray(evidence.fields)
    ? { ...(evidence.fields as Record<string, unknown>) }
    : {};
  if (nextSkills.length > 0) {
    fields.skills = {
      status: 'verified',
      source: 'official_description',
      evidence_url: row.job_url || null,
      evidence_kind: 'official_detail_page',
      verified_at: now,
      rules: SKILLS_RULES,
    };
  } else if (fields.skills) {
    delete fields.skills;
  }
  evidence.fields = fields;
  patch.field_evidence = evidence;

  const cleared = oldSkills.length > 0 && nextSkills.length === 0;
  const caseOnly = sameSet;

  stats.changed += 1;
  if (cleared) stats.cleared += 1;
  if (oldSkills.length === 0 && nextSkills.length > 0) stats.filled += 1;
  const removed = [...oldSet].filter((value) => !nextSet.has(value));
  const added = [...nextSet].filter((value) => !oldSet.has(value));
  stats.skills_removed += removed.length;
  stats.skills_added += added.length;

  if (samples.length < 15 && (removed.length > 0 || added.length > 0)) {
    samples.push({
      id: row.id,
      company: row.company,
      title: row.title,
      old: oldExact,
      next: nextSkills,
      removed,
      added,
    });
  }

  return { row, nextSkills, oldSkills: oldExact, patch, cleared, caseOnly };
}

async function writeOne(candidate: Candidate): Promise<void> {
  try {
    const res = await request(`${restBase}?id=eq.${candidate.row.id}&is_active=eq.true`, {
      method: 'PATCH',
      headers: { prefer: 'return=minimal,count=exact' },
      body: JSON.stringify(candidate.patch),
    }, `patch ${candidate.row.id}`);
    const range = res.headers.get('content-range') ?? '';
    const count = Number(range.split('/')[1] ?? 0);
    if (count > 0) stats.written += 1;
    else stats.write_conflict += 1;
  } catch (error) {
    stats.write_failed += 1;
    console.error(`\nwrite failed ${candidate.row.id}: ${error instanceof Error ? error.message : error}`);
  }
}

async function writeAll(candidates: Candidate[]): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (index < candidates.length) {
      const current = candidates[index];
      index += 1;
      await writeOne(current);
    }
  });
  await Promise.all(workers);
}

async function processRows(rows: JobRow[], now: string): Promise<void> {
  const candidates: Candidate[] = [];
  for (const row of rows) {
    stats.scanned += 1;
    lastId = row.id;
    const candidate = evaluate(row, now);
    if (candidate) candidates.push(candidate);
  }
  if (apply && candidates.length > 0) await writeAll(candidates);
  else if (!apply) {
    // dry-run: candidates already counted in evaluate()
  }
}

function progress(): void {
  const written = apply ? stats.written : stats.changed;
  console.log(
    `scanned ${stats.scanned} | changed ${stats.changed} | written ${written} | cleared ${stats.cleared}` +
      ` | conflict ${stats.write_conflict} | failed ${stats.write_failed} | last-id ${lastId}`,
  );
}

async function main() {
  const now = new Date().toISOString();
  const started = Date.now();

  if (idsArg.length > 0) {
    const params = new URLSearchParams({
      select: SELECT,
      id: `in.(${idsArg.join(',')})`,
    });
    const res = await request(`${restBase}?${params.toString()}`, { method: 'GET' }, 'select ids');
    const rows = (await res.json()) as JobRow[];
    await processRows(rows, now);
    progress();
  } else if (idsFile) {
    const ids = [
      ...new Set(
        fs
          .readFileSync(idsFile, 'utf8')
          .replace(/[^0-9]+/g, ' ')
          .trim()
          .split(/\s+/)
          .map(Number)
          .filter((value) => Number.isFinite(value) && value > 0),
      ),
    ];
    console.log(`ids-file    ${ids.length} ids from ${idsFile}`);
    for (let offset = 0; offset < ids.length; offset += batch) {
      const chunk = ids.slice(offset, offset + batch);
      const params = new URLSearchParams({
        select: SELECT,
        id: `in.(${chunk.join(',')})`,
      });
      const res = await request(`${restBase}?${params.toString()}`, { method: 'GET' }, 'select id chunk');
      const rows = (await res.json()) as JobRow[];
      await processRows(rows, now);
      progress();
      if (sleepMs > 0) await sleep(sleepMs);
    }
  } else {
    let cursor = fromId;
    while (stats.scanned < limit) {
      const remaining = limit === Infinity ? batch : Math.min(batch, limit - stats.scanned);
      const res = await request(`${restBase}?${buildSelectParams(remaining, cursor)}`, { method: 'GET' }, 'select page');
      const rows = (await res.json()) as JobRow[];
      if (rows.length === 0) break;
      const before = stats.scanned;
      await processRows(rows, now);
      cursor = rows[rows.length - 1].id;
      if (cursor <= toId) break;
      if (stats.scanned > before) progress();
      if (rows.length < remaining) break;
      if (sleepMs > 0) await sleep(sleepMs);
    }
  }

  const elapsedMs = Date.now() - started;
  const summary = {
    ...stats,
    elapsed_seconds: Math.round(elapsedMs / 1000),
    rows_per_second: stats.scanned > 0 ? Number((stats.scanned / (elapsedMs / 1000)).toFixed(1)) : 0,
    last_id: lastId,
    mode: apply ? 'APPLY' : 'dry-run',
  };
  console.log(JSON.stringify({ stats: summary, samples }, null, 2));
  if (!apply) console.log('\nDry-run only. Re-run with --apply against the target DB to write.');
}

main().catch((error) => {
  console.error(error);
  progress();
  process.exit(1);
});
