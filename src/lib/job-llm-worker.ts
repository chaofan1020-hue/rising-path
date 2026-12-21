/**
 * Bounded automatic `jd-llm-v2` extraction + promotion worker (J2-2b).
 *
 * Runs as a best-effort step inside the unified background cycle so newly
 * ingested active jobs with descriptions are automatically cleaned, summarized,
 * and promoted into structured sections, skills, and missing workplace/year columns
 * without requiring manual one-off scripts.
 */

import { getSupabaseClient } from '@/storage/database/supabase-client';
import {
  EXTRACTION_V2_PROMPT,
  LLM_EXTRACTION_V2_VERSION,
  buildStructuredPatch,
  hashJdText,
  normalizeJdText,
  parseExtractionPayload,
  verifyEvidence,
  type LlmStructuredRequirements,
  type VerifiedExtraction,
} from './job-llm-extraction';
import {
  countStructuredSections,
  isLlmCurrent,
  isPromotableWrite,
  planPromotions,
} from './job-llm-promotion';
import { mergeConcurrentEvidence, mergeConcurrentSections } from './job-llm-write-merge';
import { detectPollutedDescription } from './job-description-quality';

const DEFAULT_BATCH_SIZE = 8;
const MAX_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 4;
const MIN_BODY_CHARS = 40;
const MAX_INPUT_CHARS = 12_000;
const REQUEST_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 4_000;

export interface JobLlmWorkerResult {
  enabled: boolean;
  skipped_reason?: string;
  scanned: number;
  selected: number;
  extracted: number;
  promoted: number;
  written: number;
  failed: number;
  duration_ms: number;
}

interface CandidateRow {
  id: number;
  description: string | null;
  requirements_structured: LlmStructuredRequirements | null;
  field_evidence: unknown;
  workplace_type: string | null;
  experience_min_years: number | string | null;
}

type SupabaseClientLike = Pick<ReturnType<typeof getSupabaseClient>, 'from'>;

export function llmEnrichmentWorkerEnabled(
  env: Record<string, string | undefined> = process.env,
): { enabled: boolean; reason?: string } {
  const flag = (env.JOBS_LLM_ENRICH_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no') {
    return { enabled: false, reason: 'disabled_by_env' };
  }
  // D10 / Q1-2: LLM structuring is explicitly opt-in (default OFF) so the
  // system relies on zero-cost deterministic extractors unless opted in.
  const explicitlyEnabled = flag === '1' || flag === 'true' || flag === 'on' || flag === 'yes';
  if (!explicitlyEnabled) {
    return { enabled: false, reason: 'disabled_by_default' };
  }
  if (!env.DASHSCOPE_API_KEY?.trim()) {
    return { enabled: false, reason: 'missing_dashscope_key' };
  }
  return { enabled: true };
}

function emptyResult(startedAt: number, extra: Partial<JobLlmWorkerResult> = {}): JobLlmWorkerResult {
  return {
    enabled: true,
    scanned: 0,
    selected: 0,
    extracted: 0,
    promoted: 0,
    written: 0,
    failed: 0,
    duration_ms: Date.now() - startedAt,
    ...extra,
  };
}

function boundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(Math.floor(num), max));
}

async function callDashscopeV2(
  source: string,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
): Promise<VerifiedExtraction | null> {
  const apiBase = (env.ALIBABA_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '');
  const model = (env.JOBS_LLM_ENRICH_MODEL || 'qwen-flash').trim();
  const apiKey = env.DASHSCOPE_API_KEY?.trim() || '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: EXTRACTION_V2_PROMPT },
          { role: 'user', content: `<jd>\n${source}\n</jd>` },
        ],
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) return null;
    const parsed = parseExtractionPayload(content);
    if (!parsed) return null;
    return verifyEvidence(parsed, source);
  } finally {
    clearTimeout(timer);
  }
}

export async function runJobLlmEnrichmentCycle(options: {
  client?: SupabaseClientLike;
  batchSize?: number;
  concurrency?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  dryRun?: boolean;
} = {}): Promise<JobLlmWorkerResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  const gate = llmEnrichmentWorkerEnabled(env);
  if (!gate.enabled) {
    return emptyResult(startedAt, { enabled: false, skipped_reason: gate.reason });
  }

  const client = options.client ?? getSupabaseClient();
  const fetchImpl = options.fetchImpl ?? fetch;
  const batchSize = boundedInt(
    options.batchSize ?? env.JOBS_LLM_ENRICH_BATCH,
    DEFAULT_BATCH_SIZE,
    1,
    MAX_BATCH_SIZE,
  );
  const concurrency = boundedInt(
    options.concurrency ?? env.JOBS_LLM_ENRICH_CONCURRENCY,
    DEFAULT_CONCURRENCY,
    1,
    MAX_CONCURRENCY,
  );
  const scanLimit = Math.min(batchSize * 12, 120);

  const { data, error } = await client
    .from('jobs_v3')
    .select('id,description,requirements_structured,field_evidence,workplace_type,experience_min_years')
    .eq('is_active', true)
    .eq('is_closed', false)
    .not('description', 'is', null)
    .neq('description', '')
    .order('id', { ascending: false })
    .limit(scanLimit);

  if (error) {
    throw new Error(`llm worker select failed: ${error.message}`);
  }

  const rows = (data ?? []) as CandidateRow[];
  const selected: Array<{ row: CandidateRow; source: string; hash: string }> = [];
  for (const row of rows) {
    if (selected.length >= batchSize) break;
    if (detectPollutedDescription(row.description).polluted) continue;
    const normalized = normalizeJdText(row.description ?? '');
    if (normalized.length < MIN_BODY_CHARS) continue;
    const source = normalized.length > MAX_INPUT_CHARS ? normalized.slice(0, MAX_INPUT_CHARS) : normalized;
    const hash = hashJdText(source);
    if (isLlmCurrent(row.requirements_structured, LLM_EXTRACTION_V2_VERSION, hash)) continue;
    selected.push({ row, source, hash });
  }

  const stats: JobLlmWorkerResult = {
    enabled: true,
    scanned: rows.length,
    selected: selected.length,
    extracted: 0,
    promoted: 0,
    written: 0,
    failed: 0,
    duration_ms: 0,
  };

  if (selected.length === 0) {
    stats.duration_ms = Date.now() - startedAt;
    return stats;
  }

  const ranAt = new Date().toISOString();
  const cache = new Map<string, Promise<VerifiedExtraction | null>>();

  const getExtraction = (hash: string, source: string) => {
    let pending = cache.get(hash);
    if (!pending) {
      pending = callDashscopeV2(source, env, fetchImpl);
      cache.set(hash, pending);
    }
    return pending;
  };

  const processItem = async (item: { row: CandidateRow; source: string; hash: string }) => {
    try {
      const verified = await getExtraction(item.hash, item.source);
      if (!verified) {
        stats.failed += 1;
        return;
      }
      stats.extracted += 1;

      const patch = buildStructuredPatch(item.row.requirements_structured, { ...verified, mode: 'v2' }, {
        version: LLM_EXTRACTION_V2_VERSION,
        inputHash: item.hash,
        at: ranAt,
      });
      const base = patch ?? item.row.requirements_structured ?? {};
      const llm = patch?.llm ?? item.row.requirements_structured?.llm ?? null;
      if (!llm) return;

      const plan = planPromotions({
        structured: base,
        llm,
        columns: {
          workplace_type: item.row.workplace_type,
          experience_min_years: item.row.experience_min_years,
        },
        fieldEvidence: item.row.field_evidence,
        replaceSections: true,
        now: ranAt,
      });
      if (plan.promoted.length > 0) stats.promoted += 1;
      if (options.dryRun) return;

      const structuredOut = plan.structuredPatch ?? patch;
      const writes: Record<string, unknown> = {};
      if (structuredOut) {
        const { data: freshRow } = await client
          .from('jobs_v3')
          .select('requirements_structured,field_evidence')
          .eq('id', item.row.id)
          .maybeSingle();
        const fresh = freshRow as {
          requirements_structured?: LlmStructuredRequirements | null;
          field_evidence?: unknown;
        } | null;
        const touched = new Set(plan.promoted.filter((field) => field.startsWith('sections.')));
        const merged = mergeConcurrentSections(
          structuredOut.sections,
          fresh?.requirements_structured?.sections,
          touched,
        );
        if (merged.changed) {
          structuredOut.sections = merged.sections;
          const counts = countStructuredSections(merged.sections);
          structuredOut.item_count = counts.item_count;
          structuredOut.section_count = counts.section_count;
        }
        if (plan.evidencePatch) {
          writes.field_evidence = mergeConcurrentEvidence(plan.evidencePatch, fresh?.field_evidence, ranAt);
        }
        writes.requirements_structured = structuredOut;
      }
      if (plan.columnPatch) Object.assign(writes, plan.columnPatch);
      if (Object.keys(writes).length === 0) return;
      if (!isPromotableWrite(writes)) {
        stats.failed += 1;
        return;
      }

      const { error: writeError } = await client
        .from('jobs_v3')
        .update(writes)
        .eq('id', item.row.id)
        .eq('is_active', true);
      if (writeError) {
        stats.failed += 1;
        return;
      }
      stats.written += 1;
    } catch {
      stats.failed += 1;
    }
  };

  for (let i = 0; i < selected.length; i += concurrency) {
    await Promise.all(selected.slice(i, i + concurrency).map((item) => processItem(item)));
  }

  stats.duration_ms = Date.now() - startedAt;
  return stats;
}
