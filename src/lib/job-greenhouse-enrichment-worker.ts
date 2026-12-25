import { getSupabaseClient } from '@/storage/database/supabase-client';
import { isDisplayableJobDescription, jobHtmlToPlainText } from '@/lib/job-content';
import {
  MAX_DESCRIPTION_LENGTH,
  MIN_DESCRIPTION_LENGTH,
  descriptionPatch,
  extractGreenhouseDescription,
  greenhouseApiUrl,
  greenhouseJobUrl,
  parseGreenhouseTarget,
} from '@/lib/job-description-enrichment';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { normalizeWorkplace } from '@/lib/job-connectors/utils';
import { jobWriteTable } from '@/lib/job-write-source';
import { buildWorkdayCxsDetailUrls } from '@/lib/safe-external-fetch';

const DEFAULT_BATCH_SIZE = 60;
const MAX_BATCH_SIZE = 200;
const DEFAULT_WORKDAY_BATCH_SIZE = 35;
const MAX_WORKDAY_BATCH_SIZE = 80;
const DEFAULT_ORACLE_BATCH_SIZE = 35;
const MAX_ORACLE_BATCH_SIZE = 80;
const DEFAULT_CONCURRENCY = 6;
const MAX_CONCURRENCY = 12;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface GreenhouseEnrichmentWorkerResult {
  enabled: boolean;
  skipped_reason?: string;
  scanned: number;
  enriched: number;
  not_found: number;
  skipped: number;
  failed: number;
  workday_scanned: number;
  workday_enriched: number;
  oracle_scanned: number;
  oracle_enriched: number;
  duration_ms: number;
}

interface GreenhouseCandidateRow {
  id: number;
  title?: string | null;
  company?: string | null;
  job_url: string | null;
  external_job_id: string | null;
  source_key: string | null;
  description: string | null;
  field_evidence: unknown;
  salary_range?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  workplace_type?: string | null;
  employment_type?: string | null;
  valid_through?: string | null;
  sponsorship?: string | null;
}

const CANDIDATE_SELECT = 'id,title,company,job_url,external_job_id,source_key,description,field_evidence,salary_range,experience_min_years,experience_max_years,experience_text,workplace_type,employment_type,valid_through,sponsorship';

type SupabaseClientLike = Pick<ReturnType<typeof getSupabaseClient>, 'from'>;

export function greenhouseEnrichmentWorkerEnabled(
  env: Record<string, string | undefined> = process.env,
): { enabled: boolean; reason?: string } {
  const flag = (env.JOBS_GH_ENRICH_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no') {
    return { enabled: false, reason: 'disabled_by_env' };
  }
  return { enabled: true };
}

function boundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(Math.floor(num), max));
}

function emptyResult(startedAt: number, extra: Partial<GreenhouseEnrichmentWorkerResult> = {}): GreenhouseEnrichmentWorkerResult {
  return {
    enabled: true,
    scanned: 0,
    enriched: 0,
    not_found: 0,
    skipped: 0,
    failed: 0,
    workday_scanned: 0,
    workday_enriched: 0,
    oracle_scanned: 0,
    oracle_enriched: 0,
    duration_ms: Date.now() - startedAt,
    ...extra,
  };
}

interface StructuredDetailResult {
  text: string;
  workplaceType: 'Remote' | 'Hybrid' | 'On-site' | null;
  employmentType: 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary' | null;
  validThrough: string | null;
}

function canonicalEmployment(raw: unknown): 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary' | null {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return null;
  if (/\b(?:intern|internship|co-?op)\b/.test(s)) return 'Internship';
  if (/\b(?:part[- _]?time|prn)\b/.test(s)) return 'Part-time';
  if (/\b(?:contract(?:or)?|freelance|fixed[- ]?term|contingent)\b/.test(s)) return 'Contract';
  if (/\b(?:temporary|temp|seasonal)\b/.test(s)) return 'Temporary';
  if (/\b(?:full[- _]?time|permanent|regular|salaried)\b/.test(s)) return 'Full-time';
  return null;
}

function safeFutureIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  if (year < 2024 || year > 2100) return null;
  return parsed.toISOString();
}

function extractWorkdayDetail(payload: unknown): StructuredDetailResult | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const info = (payload as Record<string, unknown>).jobPostingInfo;
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null;
  const rec = info as Record<string, unknown>;
  const rawHtml = rec.jobDescription;
  if (typeof rawHtml !== 'string' || !rawHtml.trim()) return null;
  const text = jobHtmlToPlainText(rawHtml).slice(0, MAX_DESCRIPTION_LENGTH);
  if (text.length < MIN_DESCRIPTION_LENGTH) return null;
  if (!isDisplayableJobDescription(text) || detectPollutedDescription(text).polluted) return null;
  const wp = normalizeWorkplace([rec.remoteType, rec.workplaceType]).workplaceType;
  return {
    text,
    workplaceType: wp,
    employmentType: canonicalEmployment(rec.timeType),
    validThrough: safeFutureIsoDate(rec.endDate ?? rec.postingEndDate),
  };
}

export function buildOracleHcmDetailUrl(jobUrl: string): string | null {
  try {
    const parsed = new URL(jobUrl);
    if (!/\.oraclecloud\.com$/i.test(parsed.hostname)) return null;
    const match = /\/sites\/([A-Za-z0-9_-]+)\/job\/(\d+)/i.exec(parsed.pathname);
    if (!match) return null;
    const [, siteNumber, jobId] = match;
    const api = new URL(`${parsed.origin}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails`);
    api.searchParams.set('expand', 'all');
    api.searchParams.set('onlyData', 'true');
    api.searchParams.set('finder', `ById;Id="${jobId}",siteNumber=${siteNumber}`);
    return api.toString();
  } catch {
    return null;
  }
}

function extractOracleHcmDetail(payload: unknown): StructuredDetailResult | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const items = (payload as Record<string, unknown>).items;
  const rec = Array.isArray(items) && items[0] && typeof items[0] === 'object'
    ? (items[0] as Record<string, unknown>)
    : null;
  if (!rec) return null;
  const parts = [rec.ExternalDescriptionStr, rec.ExternalResponsibilitiesStr, rec.ExternalQualificationsStr]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => jobHtmlToPlainText(v));
  const text = [...new Set(parts)].join('\n\n').slice(0, MAX_DESCRIPTION_LENGTH);
  if (text.length < MIN_DESCRIPTION_LENGTH) return null;
  if (!isDisplayableJobDescription(text) || detectPollutedDescription(text).polluted) return null;
  const wp = normalizeWorkplace([rec.WorkplaceType, rec.WorkplaceTypeCode]).workplaceType;
  return {
    text,
    workplaceType: wp,
    employmentType: canonicalEmployment(rec.JobSchedule ?? rec.ContractType ?? rec.WorkerType),
    validThrough: safeFutureIsoDate(rec.ExternalPostedEndDate ?? rec.PostingEndDate),
  };
}

function applyStructuredDetailExtras(
  patch: Record<string, unknown>,
  row: GreenhouseCandidateRow,
  detail: StructuredDetailResult,
  evidenceUrl: string,
  verifiedAt: string,
): void {
  const ev = patch.field_evidence as { fields?: Record<string, unknown> } | undefined;
  const fields = ev?.fields;
  const entry = {
    status: 'verified',
    source: 'official_payload',
    evidence_url: evidenceUrl,
    evidence_kind: 'official_payload',
    verified_at: verifiedAt,
  };
  if (!row.workplace_type && !patch.workplace_type && detail.workplaceType) {
    patch.workplace_type = detail.workplaceType;
    if (fields) fields.workplace_type = entry;
  }
  if (!row.employment_type && detail.employmentType) {
    patch.employment_type = detail.employmentType;
    if (fields) fields.employment_type = entry;
  }
  if (!row.valid_through && detail.validThrough) {
    patch.valid_through = detail.validThrough;
    patch.deadline_source = 'official_payload';
    if (fields) fields.deadline = entry;
  }
}

async function enrichWorkdayEmptyDescriptions(options: {
  client: SupabaseClientLike;
  table: string;
  fetchImpl: typeof fetch;
  batchSize: number;
  concurrency: number;
  timeoutMs: number;
  nowFn: () => string;
}): Promise<{ scanned: number; enriched: number }> {
  const { client, table, fetchImpl, batchSize, concurrency, timeoutMs, nowFn } = options;
  const { data, error } = await client
    .from(table)
    .select(CANDIDATE_SELECT)
    .eq('is_active', true)
    .eq('is_closed', false)
    .is('description', null)
    .or('job_url.ilike.%myworkdayjobs.com%,job_url.ilike.%myworkdaysite.com%')
    .order('id', { ascending: false })
    .limit(batchSize);

  if (error) {
    throw new Error(`workday enrichment select failed: ${error.message}`);
  }

  const rows = (data ?? []) as GreenhouseCandidateRow[];
  if (rows.length === 0) return { scanned: 0, enriched: 0 };

  let enriched = 0;
  const processWorkdayRow = async (row: GreenhouseCandidateRow) => {
    const jobUrl = typeof row.job_url === 'string' ? row.job_url.trim() : '';
    const cxsUrls = jobUrl ? buildWorkdayCxsDetailUrls(jobUrl) : [];
    if (cxsUrls.length === 0) return;

    for (const cxsUrl of cxsUrls) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(cxsUrl, {
          headers: {
            accept: 'application/json',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          signal: controller.signal,
        });
        if (response.status === 429 || response.status === 403) continue;
        if (!response.ok) return;

        const payload = await response.json().catch(() => null);
        const detail = extractWorkdayDetail(payload);
        if (!detail) return;

        const verifiedAt = nowFn();
        const patch = descriptionPatch({
          text: detail.text,
          existingEvidence: row.field_evidence,
          evidenceUrl: jobUrl,
          verifiedAt,
          existingRow: row,
        });
        applyStructuredDetailExtras(patch, row, detail, jobUrl, verifiedAt);
        const { error: writeError } = await client
          .from(table)
          .update(patch)
          .eq('id', row.id)
          .eq('is_active', true)
          .is('description', null);

        if (!writeError) enriched += 1;
        return;
      } catch {
        // Ignore transient network errors on one host and try fallback or skip.
      } finally {
        clearTimeout(timer);
      }
    }
  };

  const wdConcurrency = Math.min(concurrency, 4);
  for (let i = 0; i < rows.length; i += wdConcurrency) {
    await Promise.all(rows.slice(i, i + wdConcurrency).map((row) => processWorkdayRow(row)));
  }

  return { scanned: rows.length, enriched };
}

async function enrichOracleHcmEmptyDescriptions(options: {
  client: SupabaseClientLike;
  table: string;
  fetchImpl: typeof fetch;
  batchSize: number;
  concurrency: number;
  timeoutMs: number;
  nowFn: () => string;
}): Promise<{ scanned: number; enriched: number }> {
  const { client, table, fetchImpl, batchSize, concurrency, timeoutMs, nowFn } = options;
  const { data, error } = await client
    .from(table)
    .select(CANDIDATE_SELECT)
    .eq('is_active', true)
    .eq('is_closed', false)
    .is('description', null)
    .ilike('job_url', '%.oraclecloud.com%')
    .order('id', { ascending: false })
    .limit(batchSize);

  if (error) {
    throw new Error(`oracle hcm enrichment select failed: ${error.message}`);
  }
  const rows = (data ?? []) as GreenhouseCandidateRow[];
  if (rows.length === 0) return { scanned: 0, enriched: 0 };

  let enriched = 0;
  const processOracleRow = async (row: GreenhouseCandidateRow) => {
    const jobUrl = typeof row.job_url === 'string' ? row.job_url.trim() : '';
    const apiUrl = jobUrl ? buildOracleHcmDetailUrl(jobUrl) : null;
    if (!apiUrl) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(apiUrl, {
        headers: { accept: 'application/json', 'user-agent': 'Liorvix-JobEnrich/1.0 (+https://liorvix.com)' },
        signal: controller.signal,
      });
      if (!response.ok) return;
      const payload = await response.json().catch(() => null);
      const detail = extractOracleHcmDetail(payload);
      if (!detail) return;
      const verifiedAt = nowFn();
      const patch = descriptionPatch({
        text: detail.text,
        existingEvidence: row.field_evidence,
        evidenceUrl: jobUrl,
        verifiedAt,
        existingRow: row,
      });
      applyStructuredDetailExtras(patch, row, detail, jobUrl, verifiedAt);
      const { error: writeError } = await client
        .from(table)
        .update(patch)
        .eq('id', row.id)
        .eq('is_active', true)
        .is('description', null);
      if (!writeError) enriched += 1;
    } catch {
      // Best-effort per-row isolation.
    } finally {
      clearTimeout(timer);
    }
  };

  const ocConcurrency = Math.min(concurrency, 3);
  for (let i = 0; i < rows.length; i += ocConcurrency) {
    await Promise.all(rows.slice(i, i + ocConcurrency).map((row) => processOracleRow(row)));
  }
  return { scanned: rows.length, enriched };
}

export async function runGreenhouseDescriptionEnrichmentCycle(options: {
  client?: SupabaseClientLike;
  fetchImpl?: typeof fetch;
  batchSize?: number;
  workdayBatchSize?: number;
  oracleBatchSize?: number;
  concurrency?: number;
  timeoutMs?: number;
  now?: () => string;
  env?: Record<string, string | undefined>;
} = {}): Promise<GreenhouseEnrichmentWorkerResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  const gate = greenhouseEnrichmentWorkerEnabled(env);
  if (!gate.enabled) {
    return emptyResult(startedAt, { enabled: false, skipped_reason: gate.reason });
  }

  const client = options.client ?? getSupabaseClient();
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowFn = options.now ?? (() => new Date().toISOString());
  const batchSize = boundedInt(options.batchSize ?? env.JOBS_GH_ENRICH_BATCH, DEFAULT_BATCH_SIZE, 1, MAX_BATCH_SIZE);
  const workdayBatchSize = boundedInt(
    options.workdayBatchSize ?? env.JOBS_WD_ENRICH_BATCH,
    DEFAULT_WORKDAY_BATCH_SIZE,
    0,
    MAX_WORKDAY_BATCH_SIZE,
  );
  const oracleBatchSize = boundedInt(
    options.oracleBatchSize ?? env.JOBS_ORACLE_ENRICH_BATCH,
    DEFAULT_ORACLE_BATCH_SIZE,
    0,
    MAX_ORACLE_BATCH_SIZE,
  );
  const concurrency = boundedInt(options.concurrency ?? env.JOBS_GH_ENRICH_CONCURRENCY, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY);
  const timeoutMs = boundedInt(options.timeoutMs ?? env.JOBS_GH_ENRICH_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 2_000, 30_000);
  const table = jobWriteTable();

  const { data, error } = await client
    .from(table)
    .select(CANDIDATE_SELECT)
    .eq('is_active', true)
    .eq('is_closed', false)
    .is('description', null)
    .ilike('external_job_id', 'greenhouse:%')
    .order('id', { ascending: false })
    .limit(batchSize);

  if (error) {
    throw new Error(`greenhouse enrichment select failed: ${error.message}`);
  }

  const rows = (data ?? []) as GreenhouseCandidateRow[];
  const stats: GreenhouseEnrichmentWorkerResult = {
    enabled: true,
    scanned: rows.length,
    enriched: 0,
    not_found: 0,
    skipped: 0,
    failed: 0,
    workday_scanned: 0,
    workday_enriched: 0,
    oracle_scanned: 0,
    oracle_enriched: 0,
    duration_ms: 0,
  };

  const processRow = async (row: GreenhouseCandidateRow) => {
    const target = parseGreenhouseTarget({
      job_url: row.job_url,
      external_job_id: row.external_job_id,
      source_key: row.source_key,
    });
    if (!target) {
      stats.skipped += 1;
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(greenhouseApiUrl(target), {
        headers: {
          accept: 'application/json',
          'user-agent': 'Liorvix-JobEnrich/1.0 (+https://liorvix.com)',
        },
        signal: controller.signal,
      });

      if (response.status === 404 || response.status === 410) {
        stats.not_found += 1;
        return;
      }
      if (!response.ok) {
        stats.failed += 1;
        return;
      }

      const payload = await response.json().catch(() => null);
      const parsed = extractGreenhouseDescription(payload);
      if (!parsed) {
        stats.skipped += 1;
        return;
      }

      const patch = descriptionPatch({
        text: parsed.text,
        existingEvidence: row.field_evidence,
        evidenceUrl: greenhouseJobUrl(target),
        verifiedAt: nowFn(),
        existingRow: row,
      });

      const { error: writeError } = await client
        .from(table)
        .update(patch)
        .eq('id', row.id)
        .eq('is_active', true)
        .is('description', null);

      if (writeError) {
        stats.failed += 1;
        return;
      }
      stats.enriched += 1;
    } catch {
      stats.failed += 1;
    } finally {
      clearTimeout(timer);
    }
  };

  for (let i = 0; i < rows.length; i += concurrency) {
    await Promise.all(rows.slice(i, i + concurrency).map((row) => processRow(row)));
  }

  if (workdayBatchSize > 0) {
    try {
      const wd = await enrichWorkdayEmptyDescriptions({
        client,
        table,
        fetchImpl,
        batchSize: workdayBatchSize,
        concurrency,
        timeoutMs,
        nowFn,
      });
      stats.workday_scanned = wd.scanned;
      stats.workday_enriched = wd.enriched;
    } catch {
      // Keep Workday enrichment best-effort so Greenhouse metrics remain intact.
    }
  }

  if (oracleBatchSize > 0) {
    try {
      const oc = await enrichOracleHcmEmptyDescriptions({
        client,
        table,
        fetchImpl,
        batchSize: oracleBatchSize,
        concurrency,
        timeoutMs,
        nowFn,
      });
      stats.oracle_scanned = oc.scanned;
      stats.oracle_enriched = oc.enriched;
    } catch {
      // Keep Oracle HCM enrichment best-effort.
    }
  }

  stats.duration_ms = Date.now() - startedAt;
  return stats;
}
