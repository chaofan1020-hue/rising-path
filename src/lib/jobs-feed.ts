import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildJobSyncFailure,
  enqueueJobSyncFailures,
  syncJobRecords,
  type JobSyncFailureInput,
  type JobSyncRecord,
} from '@/lib/job-sync';
import { cleanPlainJobText, jobHtmlToPlainText, sanitizeJobContent } from '@/lib/job-content';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { normalizeWorkplace, parseExperience } from '@/lib/job-connectors/utils';
import {
  isTargetMarketAllowed,
  isTargetRegion,
  regionFilterDisabled,
  regionFilterMode,
} from '@/lib/job-region-scope';
import { resolveJobDeadline } from '@/lib/job-deadline';
import { fieldEvidence as buildFieldEvidence } from '@/lib/job-field-provenance';
import { hasOfficialCompanyHost, isCompanyFieldEvidenceTrusted } from '@/lib/job-company-field-rules';
import {
  isDefinitivelyClosed,
  observeJobLinkHealth,
} from '@/lib/job-link-health';
import { enrichGreenhouseOffices } from '@/lib/greenhouse-location-enrichment';
import { enrichAshbyLocations } from '@/lib/ashby-location-enrichment';
import { jobWriteTable } from '@/lib/job-write-source';
import { classifyDirection, deriveDirectionFieldsEnabled } from '@/lib/job-direction';
import { normalizeCompanyName } from '@/lib/job-company-name';
import {
  extractEmploymentTypeFromText,
  extractSalaryFromDescription,
  extractWorkplaceFromDescription,
} from '@/lib/job-text-extractor';
import { parseSalaryRangeDetailed } from '@/lib/salary-parse';
import {
  inferCountryCodeFromLocation,
  isCurrencyCompatibleWithCountry,
} from '@/lib/salary-currency';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import { inferEmploymentKindFromText, shouldDemoteFalseNewGrad } from '@/lib/job-employment-kind';
import { blockAggregatorsEnabled, isBlockedAggregatorSource } from '@/lib/job-aggregator-filter';
import { NATIVE_STRUCTURER_VERSION, structureJobNative } from '@/lib/job-native-structurer';
import {
  extractCityFromLocation,
  extractDescriptionHeaderLocation,
  extractWorkdayUrlLocation,
  isBulkOrPlaceholderLocation,
  isDeadJobRedirectUrl,
  isTalentPoolPlaceholderTitle,
} from '@/lib/job-location';

const DEFAULT_FEED_URL = 'https://hfscareer.com/collector-api/integrations/v1/jobs';
export const JOBS_FEED_SOURCE = 'collector_feed';
export const JOBS_FEED_V2_CLIENT_ENABLED = process.env.JOBS_FEED_V2_ENABLED !== 'false';

/**
 * The v2 feed mixes the ATS lane (rows with a `source_key`) with the legacy
 * official-source lane (rows without one). The ATS sync deliberately drops the
 * legacy rows, because a full ATS pass should not pay for records it does not
 * own. `JOBS_FEED_ALLOW_LEGACY=true` opts into ingesting that lane as well; the
 * legacy rows carry no `source_key`, land in `lane = 'legacy'`, and keep the
 * `source_tier` default, so the same payload builder handles both.
 */
export function legacyFeedEnabled(): boolean {
  return process.env.JOBS_FEED_ALLOW_LEGACY === 'true';
}

/** True while the feed must stay ATS-only (legacy lane opt-in not granted). */
function atsOnlyFeed(): boolean {
  return JOBS_FEED_V2_CLIENT_ENABLED && !legacyFeedEnabled();
}
const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGES_PER_RUN = 1000;

export interface JobsFeedItem {
  id: string;
  external_job_id?: string | null;
  source_key?: string | null;
  apply_url?: string | null;
  source_updated_at?: string | null;
  snapshot_id?: string | null;
  source_tier?: string | null;
  is_list_only?: boolean | null;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
  company_name?: string | null;
  title?: string | null;
  description?: string | null;
  source_url?: string | null;
  source_system?: string | null;
  source_type?: string | null;
  location?: unknown;
  country?: unknown;
  city?: string | null;
  city_source?: string | null;
  offices?: unknown;
  official_location?: unknown;
  department?: string | null;
  job_function?: string | null;
  level?: string | null;
  required_skills?: unknown[] | null;
  preferred_skills?: unknown[] | null;
  visa_sponsorship?: boolean | null;
  date_posted?: string | null;
  valid_through?: string | null;
  application_deadline?: string | null;
  compensation?: string | null;
  salary_range?: string | null;
  deadline?: string | null;
  application_close_date?: string | null;
  application_closing_date?: string | null;
  closing_date?: string | null;
  close_date?: string | null;
  end_date?: string | null;
  expires_at?: string | null;
  expiration_date?: string | null;
  employment_type?: string | null;
  experience?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  workplace_type?: string | null;
  responsibilities?: string | null;
  qualifications?: string | null;
  application_process?: string | null;
  status?: string | null;
  sync_action?: 'upsert' | 'close';
  closed_at?: string | null;
  missing_fields?: string[];
  data_completeness?: string | null;
  source_evidence?: Record<string, unknown>;
  lifecycle?: unknown[];
  raw_payload?: Record<string, unknown> | null;
}

interface FeedPage {
  items?: JobsFeedItem[];
  next_cursor?: string | null;
  has_more?: boolean;
  contract_version?: string;
  generated_at?: string | null;
}

export function isValidFeedPage(value: unknown): value is FeedPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const page = value as FeedPage;
  if (!Array.isArray(page.items)) return false;
  return page.has_more !== true || typeof page.next_cursor === 'string';
}

export interface JobsFeedSyncResult {
  pages: number;
  received: number;
  upserted: number;
  closed: number;
  skipped: number;
  failed: number;
  row_failures: number;
  fatal_failures: number;
  write_batches: number;
  write_batch_failures: number;
  write_fallback_rows: number;
  write_duration_ms: number;
  next_cursor: string | null;
  has_more: boolean;
  upstream_watermark_at: string | null;
  open_seen: number;
  skipped_by_reason: Record<string, number>;
  /**
   * Only populated when `JOBS_FEED_REGION_FILTER=count`. Maps the observed
   * country fragment of every record the ingestion gate would have discarded
   * to the number of records seen, so one reconcile pass can size the
   * full-sync delta before the filter is switched off.
   */
  region_filtered_by_country?: Record<string, number>;
  region_filter_mode?: string;
  company_observations: Record<string, {
    received: number;
    upserted: number;
    closed: number;
    skipped: number;
    row_failures: number;
    fatal_failures: number;
  }>;
}

function getFeedConfig() {
  const apiKey = process.env.JOBS_FEED_API_KEY || process.env.INTEGRATION_API_KEY;
  if (!apiKey) {
    throw new Error('未配置 JOBS_FEED_API_KEY（或 INTEGRATION_API_KEY）');
  }

  const pageSize = Number.parseInt(process.env.JOBS_FEED_PAGE_SIZE || '', 10);
  return sanitizeJobContent({
    url: process.env.JOBS_FEED_URL || DEFAULT_FEED_URL,
    apiKey,
    pageSize: Number.isFinite(pageSize) ? Math.min(Math.max(pageSize, 1), 500) : DEFAULT_PAGE_SIZE,
  });
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function feedTimestamp(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function feedTier(value: unknown): string | null {
  const tier = text(value).toUpperCase();
  return ['S', 'A', 'B', 'C'].includes(tier) ? tier : null;
}

const POSTED_MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};
const POSTED_MONTH_PATTERN = Object.keys(POSTED_MONTHS).join('|');
const POSTED_FUTURE_SLACK_MS = 2 * 24 * 60 * 60 * 1000;
const POSTED_MAX_AGE_MS = 15 * 365 * 24 * 60 * 60 * 1000;

function postedDateOnlyIso(year: number, month: number, day: number): string | null {
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString();
}

function isPlausiblePostedAt(date: Date, now: number): string | null {
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) return null;
  const year = date.getUTCFullYear();
  if (year < 2010 || year > 2100) return null;
  if (timestamp > now + POSTED_FUTURE_SLACK_MS) return null;
  if (timestamp < now - POSTED_MAX_AGE_MS) return null;
  return date.toISOString();
}

function parseUnixPostedAt(value: number, now: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  let millis = value;
  if (value >= 1e16) millis = Math.floor(value / 1_000);
  else if (value < 1e11) millis = value * 1_000;
  return isPlausiblePostedAt(new Date(millis), now);
}

function normalizePostedDateString(raw: string): string {
  return raw
    .replace(/^(\d{4})-(\d{1,2})-(\d{1,2})/, (_, year: string, month: string, day: string) => `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`)
    .replace(/(\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-])(\d{2})(\d{2})$/, '$1$2$3:$4')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse an official listing/posted date into an absolute ISO timestamp.
 * Accepts ISO dates, month-name dates ("August 17, 2026"), unix seconds or
 * milliseconds, ATS relative labels ("Posted Today"), and unambiguous numeric
 * dates. Future values that look like deadlines, and dates older than 15 years,
 * are rejected so collector first-seen time is never used as a substitute.
 */
export function parseFeedPostedAt(value: unknown, now = Date.now()): string | null {
  if (typeof value === 'number') return parseUnixPostedAt(value, now);
  const raw = text(value).replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric >= 1e9) return parseUnixPostedAt(numeric, now);
  }

  const normalized = normalizePostedDateString(raw);
  if (/^\d{4}-\d{2}-\d{2}/.test(normalized)) {
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : isPlausiblePostedAt(parsed, now);
  }

  const ymd = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(normalized);
  if (ymd) {
    const iso = postedDateOnlyIso(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
  }

  const chinese = /^(\d{4})年(\d{1,2})月(\d{1,2})日?$/.exec(normalized);
  if (chinese) {
    const iso = postedDateOnlyIso(Number(chinese[1]), Number(chinese[2]), Number(chinese[3]));
    return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
  }

  const relative = normalized.toLowerCase().replace(/^posted\s+/i, '');
  if (/(^|\s)today(\s|$)/.test(relative)) return isPlausiblePostedAt(new Date(now), now);
  if (/(^|\s)yesterday(\s|$)/.test(relative)) return isPlausiblePostedAt(new Date(now - 24 * 60 * 60 * 1000), now);
  const daysMatch = relative.match(/(\d+)\s*\+?\s*days?\s+ago/);
  if (daysMatch) {
    const days = Math.min(Math.max(Number(daysMatch[1]), 1), 3650);
    return isPlausiblePostedAt(new Date(now - days * 24 * 60 * 60 * 1000), now);
  }
  const monthsMatch = relative.match(/(?:more than|over)\s+(\d+)\s+months?\s+ago/);
  if (monthsMatch) {
    const months = Math.min(Math.max(Number(monthsMatch[1]), 1), 120);
    return isPlausiblePostedAt(new Date(now - months * 30 * 24 * 60 * 60 * 1000), now);
  }
  if (/(?:more than|over)\s+(?:a|1)\s+month\s+ago/.test(relative)) {
    return isPlausiblePostedAt(new Date(now - 30 * 24 * 60 * 60 * 1000), now);
  }
  const wholeMonths = relative.match(/(\d+)\s+months?\s+ago/);
  if (wholeMonths) {
    const months = Math.min(Math.max(Number(wholeMonths[1]), 1), 120);
    return isPlausiblePostedAt(new Date(now - months * 30 * 24 * 60 * 60 * 1000), now);
  }
  if (/^(?:mon|tue|wed|thu|fri|sat|sun),/i.test(normalized)) {
    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : isPlausiblePostedAt(parsed, now);
  }

  const monthFirst = new RegExp(
    `^(${POSTED_MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,)?\\s+(20\\d{2})$`,
    'i',
  ).exec(normalized);
  if (monthFirst) {
    const iso = postedDateOnlyIso(
      Number(monthFirst[3]),
      POSTED_MONTHS[monthFirst[1].toLowerCase()],
      Number(monthFirst[2]),
    );
    return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
  }
  const dayFirst = new RegExp(
    `^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${POSTED_MONTH_PATTERN})(?:,)?\\s+(20\\d{2})$`,
    'i',
  ).exec(normalized);
  if (dayFirst) {
    const iso = postedDateOnlyIso(
      Number(dayFirst[3]),
      POSTED_MONTHS[dayFirst[2].toLowerCase()],
      Number(dayFirst[1]),
    );
    return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
  }

  const numericDate = /^(\d{1,2})[/.](\d{1,2})[/.](20\d{2})$/.exec(normalized);
  if (numericDate) {
    const left = Number(numericDate[1]);
    const right = Number(numericDate[2]);
    const year = Number(numericDate[3]);
    if (left > 12 && right >= 1 && right <= 12) {
      const iso = postedDateOnlyIso(year, right, left);
      return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
    }
    if (right > 12 && left >= 1 && left <= 12) {
      const iso = postedDateOnlyIso(year, left, right);
      return iso ? isPlausiblePostedAt(new Date(iso), now) : null;
    }
  }

  return null;
}

export function normalizeFeedLocation(value: unknown, depth = 0): string {
  if (depth > 2 || value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (Array.isArray(value)) return value.map((item) => normalizeFeedLocation(item, depth + 1)).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return [
      record.city,
      record.city_name,
      record.state,
      record.state_code,
      record.region,
      record.country,
      record.country_code,
      record.name,
      record.label,
      record.location,
      record.address,
    ].map((item) => normalizeFeedLocation(item, depth + 1)).filter(Boolean).join(', ');
  }
  return '';
}

function list(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(text).filter(Boolean);
}

function sourceForField(item: JobsFeedItem, field: string): string | null {
  const evidence = item.source_evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null;
  const sources = (evidence as Record<string, unknown>).structured_field_sources;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return null;
  const source = (sources as Record<string, unknown>)[field];
  return typeof source === 'string' ? source.trim() || null : null;
}

function normalizeSalary(
  item: JobsFeedItem,
  company: string,
  sourceUrl: string,
  countryCode?: string | null,
): { value: string | null; source: string | null } {
  const source = sourceForField(item, 'salary_range') || sourceForField(item, 'compensation');
  const value = text(item.salary_range) || text(item.compensation);
  if (!value || !isCompanyFieldEvidenceTrusted(company, sourceUrl, source)) return { value: null, source: null };
  const normalized = jobHtmlToPlainText(value).replace(/\s+/g, ' ').trim();
  const hasCurrency = /(?:US\$|CA\$|AU\$|NZ\$|HK\$|NT\$|S\$|C\$|A\$|\$|€|£|¥|\b(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|TWD|HKD|SGD|CNY|RMB|JPY|KRW)\b)/i.test(normalized);
  const hasPayAmount = /\d{1,3}(?:[,.]\d{3})*(?:\.\d{1,2})?\s*(?:k|m)?\b/i.test(normalized);
  const hasPayPeriod = /(?:per\s*(?:hour|year|annum|month|week|day)|\/\s*(?:hr|hour|year|yr|month|mo|week|wk|day)|hourly|monthly|annual(?:ly)?|yearly|base\s*pay|salary)/i.test(normalized);
  if (!normalized || normalized.length > 160 || /^(?:0|0\.0+|n\/?a|none|not disclosed)$/i.test(normalized)
    || !hasCurrency || !hasPayAmount || (!hasPayPeriod && !/\s(?:-|to|–|—)\s/i.test(normalized))) {
    return { value: null, source: null };
  }
  // Reject stipends/allowances ("€1,000 annually", "USD 2,000 per year") and
  // truncated ranges ("0.70 to $28.00 per hour", "9 to $115,680") at ingest.
  const { parsed } = parseSalaryRangeDetailed(normalized, { inferHourly: true, countryCode });
  if (!parsed || !parsed.currency) return { value: null, source: null };
  return { value: normalized, source };
}

function joinLocationParts(values: unknown[]): string {
  const parts: string[] = [];
  for (const value of values) {
    const candidate = normalizeFeedLocation(value).replace(/\s+/g, ' ').trim();
    if (!candidate) continue;
    const normalized = candidate.toLocaleLowerCase();
    if (parts.some((part) => part.toLocaleLowerCase().includes(normalized))) continue;
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      if (normalized.includes(parts[index].toLocaleLowerCase())) parts.splice(index, 1);
    }
    parts.push(candidate);
  }
  return parts.join(', ');
}

function chunks<T>(values: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) output.push(values.slice(index, index + size));
  return output;
}

function companyObservation(
  result: JobsFeedSyncResult,
  companyName: string,
): JobsFeedSyncResult['company_observations'][string] | null {
  const company = companyName.trim();
  if (!company) return null;
  const current = result.company_observations[company];
  if (current) return current;
  const created = { received: 0, upserted: 0, closed: 0, skipped: 0, row_failures: 0, fatal_failures: 0 };
  result.company_observations[company] = created;
  return created;
}

type CloseMatchField = 'external_job_id' | 'source_url' | 'job_url';

/**
 * A close event may only close rows in its own lane:
 *   - an ATS event (`source_key` present) matches only that exact source lane;
 *   - a legacy event (`source_key` null) matches only rows that also have no
 *     source_key.
 * The old code skipped legacy close events entirely, so Workday-style rows kept
 * `is_active = true` long after the collector emitted `status=closed` (2026-12-07:
 * ASML and other legacy rows were still listed while upstream said closed).
 */
function applyCloseLane(
  query: ReturnType<ReturnType<SupabaseClient['from']>['update']>,
  sourceKey: string,
) {
  return sourceKey ? query.eq('source_key', sourceKey) : query.is('source_key', null);
}

async function closeJobsByField(
  client: SupabaseClient,
  company: string,
  sourceKey: string,
  values: string[],
  field: CloseMatchField,
  closePayload: Record<string, unknown>,
  operation: string,
): Promise<{ closedIds: number[]; failures: JobSyncFailureInput[] }> {
  const closedIds: number[] = [];
  const failures: JobSyncFailureInput[] = [];
  for (const batch of chunks([...new Set(values)], 100)) {
    const baseQuery = client
      .from(jobWriteTable())
      .update(closePayload)
      .eq('source_system', JOBS_FEED_SOURCE)
      .eq('company', company)
      .eq('is_active', true)
      .in(field, batch);
    const { data, error } = await applyCloseLane(baseQuery, sourceKey).select('id');
    if (!error) {
      for (const job of (data || []) as Array<{ id: number }>) closedIds.push(job.id);
      continue;
    }

    // A bad value or row must not make the complete close-event batch block
    // the feed cursor. Retry each identity independently and quarantine only
    // the rows that still fail.
    for (const value of batch) {
      try {
        const baseSingle = client
          .from(jobWriteTable())
          .update(closePayload)
          .eq('source_system', JOBS_FEED_SOURCE)
          .eq('company', company)
          .eq('is_active', true)
          .eq(field, value);
        const single = await applyCloseLane(baseSingle, sourceKey).select('id');
        if (single.error) {
          failures.push(buildJobSyncFailure({
            source_system: JOBS_FEED_SOURCE,
            company,
            external_job_id: field === 'external_job_id' ? value : null,
            source_url: field === 'external_job_id' ? null : value,
          }, operation, single.error));
        } else {
          for (const job of (single.data || []) as Array<{ id: number }>) closedIds.push(job.id);
        }
      } catch (error) {
        failures.push(buildJobSyncFailure({
          source_system: JOBS_FEED_SOURCE,
          company,
          external_job_id: field === 'external_job_id' ? value : null,
          source_url: field === 'external_job_id' ? null : value,
        }, operation, error));
      }
    }
  }
  return { closedIds, failures };
}

function inferDirection(item: JobsFeedItem): ReturnType<typeof classifyDirection> {
  return classifyDirection({
    title: text(item.title),
    department: text(item.department),
    job_function: text(item.job_function),
  });
}

function canonicalEmploymentType(raw: string): 'Full-time' | 'Part-time' | 'Internship' | 'Contract' | 'Temporary' | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  if (/\b(?:intern|internship|co-?op)\b/.test(value)) return 'Internship';
  if (/\b(?:part[- _]?time|prn)\b/.test(value)) return 'Part-time';
  if (/\b(?:contract(?:or)?|freelance|fixed[- ]?term|contingent)\b/.test(value)) return 'Contract';
  if (/\b(?:temporary|temp|seasonal)\b/.test(value)) return 'Temporary';
  if (/\b(?:full[- _]?time|permanent|regular|salaried|staff)\b/.test(value)) return 'Full-time';
  return null;
}

function inferJobType(
  item: JobsFeedItem,
  experienceMinYears: number | null = null,
  trustedEmploymentType: string | null = null,
): '实习' | '校招' | '社招' | '兼职' | '合同' | '未知' {
  // Stage S12-4: Only consume `item.employment_type` when its provenance was trusted
  // (blocking untrusted upstream Contract/Part-time defaults that caused 77.8% fake `合同`).
  const employmentText = text(trustedEmploymentType).toLowerCase();
  const titleText = text(item.title).toLowerCase();
  const levelText = text(item.level).toLowerCase();
  const value = `${titleText} ${employmentText} ${levelText}`;
  // Do not match the "intern" substring in international/internal.
  if (
    /\b(?:intern|internship|co-?op|werkstudent(?:in)?|praktikum|praktikant(?:in)?|stagiaire|alternance|working\s+student|apprentice(?:ship)?)\b|\bsummer\s+(?:analyst|associate|intern)\b|インターン|인턴|实习/.test(value)
    || /(?:^|[\s(\-\/])stage(?:\s+(?:de\s+fin|h\/f|f\/h|m\/f|\d)|\s*[-–—:])/.test(titleText)
  ) return '实习';
  // Stage S11-1 / S12-4: Never match bare "graduate" or bare "campus";
  // include "New College Grad(uate)"; demote experienced/senior & retail/blue-collar entry-level roles to `社招`.
  const newGradSignal =
    /\b(?:new\s+(?:college\s+)?grad(?:uate)?|university\s+grad(?:uate)?|graduate\s+(?:program(?:me)?|scheme|engineer|analyst|developer|trainee|associate|software|data|scientist|consultant|role|track|cohort)|entry[- ]?level|campus\s+(?:hire|recruiting|program(?:me)?)|early\s+career|full[- ]?time\s+analyst(?:\s+program)?)\b|新卒|신입|校招/.test(value);
  if (newGradSignal) {
    if (shouldDemoteFalseNewGrad({ title: text(item.title), experienceMinYears })) {
      return '社招';
    }
    return '校招';
  }
  if (/\b(?:part[- _]?time|prn|teilzeit|deeltijd|temps\s+partiel)\b/.test(`${employmentText} ${titleText}`)) return '兼职';
  if (
    /\b(?:contract(?:or)?|temporary|fixed[- ]?term|ftc|1099|freelance|contingent|seasonal|cdd|zeitarbeit|befristet)\b/.test(employmentText)
    || /(?:\(\s*contract(?:or)?\s*\)|[-–—]\s*contract(?:or)?\s*$|\b(?:ftc|1099|cdd)\b)/.test(titleText)
  ) {
    return '合同';
  }
  if (/\b(?:experienced|professional|senior|manager|director|full[- _]?time|permanent|regular|vice\s+president|vp|associate|vollzeit|voltijd|cdi|tiempo\s+completo)\b/.test(value)) return '社招';
  return '未知';
}

function extractExperience(item: JobsFeedItem): { min: number | null; max: number | null; text: string | null } {
  // Stage S12-4: Enforce realistic <= 20 years bound & min <= max on upstream numeric fields.
  const storageSafeNumber = (value: unknown): number | null => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const rounded = Number(value.toFixed(1));
    return rounded <= 20 ? rounded : null;
  };
  const min = storageSafeNumber(item.experience_min_years);
  const max = storageSafeNumber(item.experience_max_years);
  if ((min != null || max != null) && !(min != null && max != null && min > max)) {
    return {
      min,
      max,
      text: text(item.experience_text) || text(item.experience) || null,
    };
  }
  return parseExperience([
    item.title,
    item.experience,
    item.experience_text,
    item.level,
    item.description,
    item.qualifications,
    item.required_skills,
  ], item.level);
}

export function normalizeFeedItem(item: JobsFeedItem): JobSyncRecord | null {
  const title = cleanPlainJobText(text(item.title)) || text(item.title);
  const sourceKey = text(item.source_key);
  const company = normalizeCompanyName(text(item.company_name), sourceKey);
  const sourceUrl = text(item.source_url);
  if (!title || !company || !sourceUrl) return null;
  if (atsOnlyFeed() && !sourceKey) return null;
  if (isDeadJobRedirectUrl(sourceUrl) || isTalentPoolPlaceholderTitle(title)) return null;
  if (
    blockAggregatorsEnabled()
    && isBlockedAggregatorSource({
      company,
      sourceKey,
      sourceUrl,
      applyUrl: text(item.apply_url),
    })
  ) {
    return null;
  }

  // Normalize rich text before writing it to the shared jobs table. The feed
  // frequently returns HTML (and sometimes encoded HTML), so keeping the raw
  // payload here would reintroduce markup every time an existing job is synced.
  // Also reject scraped website chrome / cookie / nav shells at ingest so
  // polluted upstream text never enters jobs_v3 or drives fake field extraction.
  const rawPlainDescription = jobHtmlToPlainText(item.description);
  const description = rawPlainDescription && !detectPollutedDescription(rawPlainDescription).polluted
    ? rawPlainDescription
    : '';
  const required = list(item.required_skills);
  const preferred = list(item.preferred_skills);
  // Prefer the actual listing location, enrich it with official office data,
  // strip leaked HTML tags/entities, and rescue Workday "N Locations" rows
  // deterministically from the official URL slug or JD header.
  const rawLocationJoined = joinLocationParts([
    item.location,
    item.official_location,
    item.offices,
  ]);
  const rawCountry = normalizeFeedLocation(item.country);
  const effectiveUrl = text(item.apply_url) || sourceUrl;
  const rescuedLocation = isBulkOrPlaceholderLocation(rawLocationJoined) && !rawCountry
    ? (extractWorkdayUrlLocation(effectiveUrl)
      || extractDescriptionHeaderLocation(description))
    : null;
  let rawLocation = rescuedLocation || rawLocationJoined;
  if (
    rawLocation
    && !rawCountry
    && /myworkday(?:jobs|site)\.com\/[^?#]*\/(?:lateral|campus)-us\//i.test(effectiveUrl)
    && !/\b(?:united states|usa|us)\b/i.test(rawLocation)
  ) {
    rawLocation = `${rawLocation}, United States`;
  }
  const location = cleanPlainJobText(joinLocationParts([rawLocation, rawCountry])) || 'unknown';
  if (regionFilterMode() === 'market') {
    if (!isTargetMarketAllowed({ location, country: rawCountry, jobUrl: text(item.apply_url) || sourceUrl, description, title })) {
      return null;
    }
  } else if (!regionFilterDisabled() && !isTargetRegion(rawLocation, rawCountry)) return null;
  // Re-run `jobHtmlToPlainText` AFTER joining array fragments so split multi-line
  // HTML tags (e.g. Deloitte `required_skills` splitting `<p style="...\n...">`
  // across array elements) are completely stripped before persistence or structuring.
  const requirements = required.length > 0
    ? jobHtmlToPlainText(required.map((value) => jobHtmlToPlainText(value)).filter(Boolean).join('\n'))
    : '';
  const niceToHave = preferred.length > 0
    ? jobHtmlToPlainText(preferred.map((value) => jobHtmlToPlainText(value)).filter(Boolean).join('\n'))
    : '';
  const rawHealth = observeJobLinkHealth(item.source_evidence);
  const closeSignal = hasFeedCloseSignal(item)
    || rawHealth.availabilityStatus === 'closed'
    || rawHealth.linkHealth === 'closed';
  const health = closeSignal
    ? {
      availabilityStatus: 'unknown' as const,
      linkHealth: 'unknown' as const,
      httpStatus: null,
      error: '上游标记岗位关闭，等待官网链接核验',
      checkedAt: null,
    }
    : rawHealth;
  const closed = isClosedItem(item);
  const existingDeadlineSources = item.source_evidence
    && typeof item.source_evidence === 'object'
    && !Array.isArray(item.source_evidence)
    && item.source_evidence.structured_field_sources
    && typeof item.source_evidence.structured_field_sources === 'object'
    && !Array.isArray(item.source_evidence.structured_field_sources)
    ? item.source_evidence.structured_field_sources as Record<string, unknown>
    : {};
  const resolvedDeadline = resolveJobDeadline({
    ...item,
    source_evidence: {
      ...(item.source_evidence && typeof item.source_evidence === 'object' && !Array.isArray(item.source_evidence)
        ? item.source_evidence
        : {}),
      structured_field_sources: {
        ...existingDeadlineSources,
        ...(hasOfficialCompanyHost(company, sourceUrl) && text(item.description) && !sourceForField(item, 'description')
          ? { description: 'official_description' }
          : {}),
      },
    },
  });
  // Feed payload dates can come from hidden ATS metadata or list snapshots.
  // A labelled deadline in the official description is candidate-safe. A
  // structured value is also safe, but only when the connector identifies
  // the payload as an official ATS response. This keeps generic feed
  // timestamps and legacy metadata out of the public catalog.
  const officialAtsPayloadDeadline = resolvedDeadline?.fieldSource === 'official_payload'
    && text(item.source_evidence?.source_type).toLowerCase() === 'official_ats';
  const deadline = resolvedDeadline
    && (resolvedDeadline.fieldSource === 'official_description' || officialAtsPayloadDeadline)
    && isCompanyFieldEvidenceTrusted(company, sourceUrl, resolvedDeadline.fieldSource)
    ? resolvedDeadline
    : null;
  const feedSourceType = text(item.source_evidence?.source_type || item.source_type).toLowerCase();
  const officialFeedPayload = /(?:official[_ -]?(?:ats|careers)|oracle[_ -]?hcm|greenhouse|lever|ashby|teamtailor|recruitee|breezy|personio|workable|pinpoint|rippling|herp|workday|smartrecruiters|icims|taleo|successfactors|avature|talentbrew|tiktok|mckinsey|amazon|apple|google|shopify|eightfold|phenom|jibe)/i.test(feedSourceType);
  const descSource = sourceForField(item, 'description');
  const officialDescriptionTrusted = Boolean(description) && (
    officialFeedPayload
    || hasOfficialCompanyHost(company, sourceUrl)
    || isCompanyFieldEvidenceTrusted(company, sourceUrl, descSource)
  );

  const inferredCountryCode = inferCountryCodeFromLocation(location, rawCountry);
  let salary = normalizeSalary(item, company, sourceUrl, inferredCountryCode);
  const canUseDescriptionForSalary = officialDescriptionTrusted
    || (Boolean(description) && salary.source === 'official_description');
  if (canUseDescriptionForSalary) {
    if (!salary.value) {
      const extractedSalary = extractSalaryFromDescription(description, {
        countryCode: inferredCountryCode,
        region: location,
      });
      if (extractedSalary) {
        salary = { value: extractedSalary.rawText, source: 'official_description' };
      }
    } else if (inferredCountryCode) {
      // Multi-country rescue: when an upstream payload/description picked a
      // foreign office's pay band (e.g. Google Ireland EUR on a US posting or
      // Flatiron UK GBP on a San Francisco posting), check if the official JD
      // explicitly states a band in the job's own local currency.
      const currentParsed = parseSalaryRangeDetailed(salary.value, {
        inferHourly: true,
        countryCode: inferredCountryCode,
      }).parsed;
      const needsPlaceholderFloorRescue = Boolean(currentParsed && currentParsed.min == null && currentParsed.max != null);
      const needsLocalCurrencyRescue = Boolean(
        currentParsed?.currency && !isCurrencyCompatibleWithCountry(currentParsed.currency, inferredCountryCode),
      );
      if (needsLocalCurrencyRescue || needsPlaceholderFloorRescue) {
        const extractedSalary = extractSalaryFromDescription(description, {
          countryCode: inferredCountryCode,
          region: location,
        });
        if (
          extractedSalary?.parsed.currency
          && isCurrencyCompatibleWithCountry(extractedSalary.parsed.currency, inferredCountryCode)
          && (!needsPlaceholderFloorRescue || extractedSalary.parsed.min != null)
        ) {
          salary = { value: extractedSalary.rawText, source: 'official_description' };
        }
      }
    }
  }
  let employmentSource = sourceForField(item, 'employment_type');
  const employmentCategorySource = sourceForField(item, 'employment_category') || employmentSource;
  let employmentType = isCompanyFieldEvidenceTrusted(company, sourceUrl, employmentSource)
    ? canonicalEmploymentType(text(item.employment_type))
    : null;
  if (!employmentType && officialDescriptionTrusted) {
    const extractedEmployment = extractEmploymentTypeFromText(description, title);
    if (extractedEmployment) {
      employmentType = extractedEmployment;
      employmentSource = 'official_description';
    }
  }
  const experience = extractExperience(item);
  const rawEmploymentCategory = inferJobType(item, experience.min, employmentType);
  const resolvedEmploymentCategory =
    rawEmploymentCategory !== '未知'
      ? rawEmploymentCategory
      : (inferEmploymentKindFromText(title, description) ?? '未知');
  const employmentCategory =
    resolvedEmploymentCategory === '校招'
      && shouldDemoteFalseNewGrad({ title, experienceMinYears: experience.min })
      ? '社招'
      : resolvedEmploymentCategory;
  const rawLocationSource = sourceForField(item, 'official_location')
    || sourceForField(item, 'location')
    || sourceForField(item, 'offices')
    || sourceForField(item, 'country');
  // Talent Gateway list payloads used by Morgan Stanley expose a canonical
  // location but omit the individual source tag. Restrict this fallback to
  // the configured official ATS host; no generic third-party list is trusted.
  const locationSource = isCompanyFieldEvidenceTrusted(company, sourceUrl, rawLocationSource)
    ? rawLocationSource
    : officialFeedPayload && (rawLocation || rawCountry)
      ? 'official_payload'
    : hasOfficialCompanyHost(company, sourceUrl) && (rawLocation || rawCountry)
      ? 'official_payload'
      : null;
  // Stage S12-4: Explicit workplace marker in title or official region beats dirty upstream workplace_type.
  const explicitTitleOrRegionWorkplace = extractWorkplaceFromDescription('', title, rawLocation);
  const inferredWorkplace = normalizeWorkplace([item.workplace_type, item.location, item.official_location]);
  let workplaceSource = explicitTitleOrRegionWorkplace
    ? 'official_payload'
    : sourceForField(item, 'workplace_type')
      || (inferredWorkplace.workplaceType && locationSource === 'official_payload' ? 'official_payload' : null);
  let workplaceType: 'Remote' | 'Hybrid' | 'On-site' | null = explicitTitleOrRegionWorkplace
    ?? (isCompanyFieldEvidenceTrusted(company, sourceUrl, workplaceSource)
      ? (normalizeWorkplace([item.workplace_type]).workplaceType ?? inferredWorkplace.workplaceType)
      : null);
  if (!workplaceType && officialDescriptionTrusted) {
    const extractedWorkplace = extractWorkplaceFromDescription(description, title, rawLocation);
    if (extractedWorkplace) {
      workplaceType = extractedWorkplace;
      workplaceSource = 'official_description';
    }
  }
  const now = new Date().toISOString();
  // `source_tier` is NOT NULL on both job tables. ATS rows always carry a tier
  // from the feed; legacy official-source rows do not, so they fall back to the
  // same 'B' the legacy lane already uses instead of sending an explicit null.
  const tier = feedTier(item.source_tier);
  const sourceTier = tier ?? (text(item.source_key) ? null : 'B');
  const v2Fields = JOBS_FEED_V2_CLIENT_ENABLED
    ? {
      source_key: text(item.source_key) || null,
      apply_url: text(item.apply_url) || null,
      source_updated_at: feedTimestamp(item.source_updated_at),
      first_seen_at: feedTimestamp(item.first_seen_at) || now,
      last_seen_at: feedTimestamp(item.last_seen_at) || now,
      snapshot_id: text(item.snapshot_id) || null,
      source_tier: sourceTier,
      is_list_only: item.is_list_only === true,
      display_status: 'listed',
    }
    : {};
  // Stage S12-4: Never blindly trust untrusted upstream `visa_sponsorship: false`
  // (which caused ~21.6k false `no` suppressing official H-1B/UK sponsor records).
  const rawSponsorshipSource = sourceForField(item, 'sponsorship') || sourceForField(item, 'visa_sponsorship');
  const trustedUpstreamSponsorship =
    (item.visa_sponsorship === true || item.visa_sponsorship === false)
    && isCompanyFieldEvidenceTrusted(company, sourceUrl, rawSponsorshipSource);
  const parsedSponsorship = trustedUpstreamSponsorship
    ? (item.visa_sponsorship === true
      ? { state: 'yes' as const, reason: 'explicit_yes' as const, quote: null }
      : { state: 'no' as const, reason: 'explicit_no' as const, quote: null })
    : parseSponsorshipFromText(description, { countryCode: inferredCountryCode });
  const sponsorshipSource = trustedUpstreamSponsorship
    ? 'official_payload'
    : parsedSponsorship.state !== 'unknown'
      ? 'official_description'
      : null;

  const fieldEvidence = {
    version: 1,
    source_type: typeof item.source_evidence?.source_type === 'string' ? item.source_evidence.source_type : null,
    source_url: sourceUrl,
    fields: {
      deadline: buildFieldEvidence(deadline?.fieldSource || null, sourceUrl, now),
      salary: buildFieldEvidence(salary.source, sourceUrl, now),
      location: buildFieldEvidence(locationSource, sourceUrl, now),
      employment_type: buildFieldEvidence(employmentSource, sourceUrl, now),
      workplace_type: buildFieldEvidence(workplaceSource, sourceUrl, now),
      employment_category: buildFieldEvidence(employmentCategorySource, sourceUrl, now),
      experience: buildFieldEvidence(sourceForField(item, 'experience') || sourceForField(item, 'qualifications'), sourceUrl, now),
      sponsorship: {
        ...buildFieldEvidence(sponsorshipSource, sourceUrl, now),
        ...(parsedSponsorship.state !== 'unknown' ? { reason: parsedSponsorship.reason } : {}),
        ...(parsedSponsorship.quote ? { quote: parsedSponsorship.quote } : {}),
      },
    },
  };

  const resolvedDirection = inferDirection(item);
  const directionFields = deriveDirectionFieldsEnabled()
    ? {
      direction_code: resolvedDirection.directionCode,
      direction_origin: resolvedDirection.directionOrigin,
      direction_confidence: resolvedDirection.directionConfidence,
    }
    : {};

  const nativeStructured = structureJobNative({
    title,
    company,
    description: description || null,
    requirements: requirements || null,
    nice_to_have: niceToHave || null,
  });
  const structuredFields = nativeStructured
    ? {
      requirements_structured: nativeStructured as unknown as Record<string, unknown>,
      requirements_structured_at: now,
      requirements_parser_version: NATIVE_STRUCTURER_VERSION,
    }
    : {};

  return {
    ...v2Fields,
    ...directionFields,
    ...structuredFields,
    title: title.substring(0, 255),
    company: company.substring(0, 255),
    region: location.substring(0, 100),
    // Structured city, parsed upstream from the ATS location (migration 0191).
    // `region` stays the display string: filters, country_code and SEO all read
    // it, so the city is stored next to it rather than replacing it.
    city: (cleanPlainJobText(text(item.city)).replace(/[<>/]+$/g, '').trim() || extractCityFromLocation(location) || '').substring(0, 80) || null,
    city_source: (cleanPlainJobText(text(item.city)).replace(/[<>/]+$/g, '').trim()
      ? text(item.city_source)
      : extractCityFromLocation(location)
        ? 'region_parsed'
        : ''
    ).substring(0, 20) || null,
    direction: resolvedDirection.direction,
    audience: '留学生',
    job_type: employmentCategory.substring(0, 50),
    employment_category: employmentCategory.substring(0, 20),
    experience_min_years: experience.min,
    experience_max_years: experience.max,
    experience_text: experience.text?.substring(0, 500) || null,
    // Evidence is audit metadata, never candidate-facing job content. Keep a
    // missing description empty instead of leaking the JSON payload (or using
    // the title as a misleading placeholder).
    description: description ? description.substring(0, 50000) : null,
    // The feed has no separate overview field. Persisting the same body in
    // both columns doubles storage for every job; the detail view falls back
    // to description when no curated overview is available.
    overview: null,
    responsibilities: null,
    requirements: requirements.substring(0, 50000) || null,
    nice_to_have: niceToHave.substring(0, 50000) || null,
    salary_range: salary.value,
    employment_type: employmentType,
    workplace_type: workplaceType,
    deadline_source: deadline?.fieldSource || null,
    salary_source: salary.source,
    location_source: locationSource,
    field_evidence: fieldEvidence,
    job_url: sourceUrl.substring(0, 2048),
    source_url: sourceUrl.substring(0, 2048),
    sponsorship: parsedSponsorship.state,
    is_active: !closed,
    is_closed: closed,
    source_system: JOBS_FEED_SOURCE,
    external_job_id: text(item.external_job_id) || text(item.id) || null,
    valid_through: deadline?.value || null,
    posted_at: parseFeedPostedAt(item.date_posted),
    feed_has_date_posted: Boolean(text(item.date_posted)),
    missing_from_feed_at: null,
    missing_feed_checks: 0,
    availability_status: health.availabilityStatus,
    link_health: health.linkHealth,
    last_link_error: health.error,
    last_link_http_status: health.httpStatus,
    availability_checked_at: health.checkedAt,
  };
}

export function normalizeSkipReason(item: JobsFeedItem): string | null {
  if (!text(item.title)) return 'missing_title';
  if (!text(item.company_name)) return 'missing_company';
  if (!text(item.source_url)) return 'missing_source_url';
  if (isDeadJobRedirectUrl(text(item.source_url))) return 'dead_redirect_url';
  if (isTalentPoolPlaceholderTitle(text(item.title))) return 'talent_pool_placeholder';
  // Rows without a source_key belong to the legacy lane. The ATS-only client
  // drops them so a full pass never spends its cursor on another lane's
  // records; `JOBS_FEED_ALLOW_LEGACY=true` opts that lane back in.
  if (atsOnlyFeed() && !text(item.source_key)) return 'not_ats_source';
  if (
    blockAggregatorsEnabled()
    && isBlockedAggregatorSource({
      company: normalizeCompanyName(text(item.company_name), text(item.source_key)),
      sourceKey: text(item.source_key),
      sourceUrl: text(item.source_url),
      applyUrl: text(item.apply_url),
    })
  ) {
    return 'blocked_aggregator';
  }
  const skipRawLoc = [
    normalizeFeedLocation(item.location),
    normalizeFeedLocation(item.offices),
    normalizeFeedLocation(item.official_location),
  ].filter(Boolean).join(', ');
  const skipRawCountry = normalizeFeedLocation(item.country);
  if (regionFilterMode() === 'market') {
    if (!isTargetMarketAllowed({
      location: skipRawLoc,
      country: skipRawCountry,
      jobUrl: text(item.apply_url) || text(item.source_url),
      description: text(item.description),
      title: text(item.title),
    })) return 'outside_target_region';
  } else if (!regionFilterDisabled() && !isTargetRegion(
    skipRawLoc,
    skipRawCountry,
  )) return 'outside_target_region';
  return null;
}

/**
 * Buckets the country fragment of a record the region gate discarded. The
 * feed's `country` field is often a city or a bare state code rather than a
 * country, so normalization prefers the country field and falls back to the
 * last location segment; the histogram is diagnostic, not authoritative.
 */
export function regionFilteredCountryKey(item: JobsFeedItem): string {
  const country = normalizeFeedLocation(item.country);
  if (country) return country.toLowerCase();
  const location = normalizeFeedLocation(item.location)
    || normalizeFeedLocation(item.offices)
    || normalizeFeedLocation(item.official_location);
  if (!location) return '(empty)';
  const parts = location.split(',').map((part) => part.trim()).filter(Boolean);
  return (parts[parts.length - 1] || location).toLowerCase();
}

function recordRegionFilteredCountry(result: JobsFeedSyncResult, item: JobsFeedItem): void {
  if (regionFilterMode() !== 'count') return;
  const bucket = result.region_filtered_by_country || (result.region_filtered_by_country = {});
  const key = regionFilteredCountryKey(item);
  // The feed exposes ~10k distinct `country` values; cap the histogram so a
  // single logged page cannot balloon the journal while staying diagnostic.
  if (!(key in bucket) && Object.keys(bucket).length >= 400) {
    bucket['(other)'] = (bucket['(other)'] || 0) + 1;
    return;
  }
  bucket[key] = (bucket[key] || 0) + 1;
}

function incrementSkipReason(result: JobsFeedSyncResult, reason: string): void {
  result.skipped += 1;
  result.skipped_by_reason[reason] = (result.skipped_by_reason[reason] || 0) + 1;
}

export function hasFeedCloseSignal(item: JobsFeedItem): boolean {
  const status = text(item.status).toLowerCase();
  return item.sync_action === 'close'
    || status === 'closed'
    || status === 'close'
    || Boolean(text(item.closed_at));
}

export function isClosedItem(item: JobsFeedItem, now = Date.now()): boolean {
  const health = observeJobLinkHealth(item.source_evidence);
  // The collector is the authoritative source for the job lifecycle. A close
  // event must remove the matching catalog record even when the ATS has a
  // stale or generic page cached behind the old application URL.
  if (hasFeedCloseSignal(item)) return true;
  if (isDeadJobRedirectUrl(text(item.source_url))) return true;
  // A 404 remains inconclusive until the local health worker observes it
  // twice. An explicit 410 is definitive immediately.
  if (health.httpStatus === 410) return true;
  if (isDefinitivelyClosed(health) && health.httpStatus === 410) return true;
  // The upstream lifecycle is authoritative. A stale application deadline is
  // not proof that a role was removed; many portals keep open roles listed
  // after the deadline field has passed.
  return false;
}

async function fetchPage(cursor?: string, since?: string, includeClosed = true, companyId?: string): Promise<FeedPage> {
  const config = getFeedConfig();
  const params = new URLSearchParams({ include_closed: String(includeClosed) });
  // The downstream source is ATS-only in v2. Keeping the filter server-side
  // reduces the feed from ~540k rows to ~128k and prevents legacy rows from
  // occupying pages, while `JOBS_FEED_SCOPE=all` is the explicit rollback.
  const scope = (process.env.JOBS_FEED_SCOPE || (JOBS_FEED_V2_CLIENT_ENABLED ? 'ats' : 'all')).toLowerCase();
  if (scope === 'ats') params.set('scope', 'ats');
  if (cursor) params.set('cursor', cursor);
  if (since) params.set('since', since);
  if (companyId) params.set('company_id', companyId);

  let lastError: unknown;
  // Use the configured page size for normal operation. Smaller pages remain
  // available for transient gateway failures or an unexpectedly oversized
  // response, but they are no longer the primary synchronization path.
  const limits = [...new Set([
    config.pageSize,
    100,
    25,
    10,
    1,
  ].filter((limit) => limit <= config.pageSize))];
  // Keep the persisted cursor as the source of truth. Falling back to an
  // unscoped first page after a cursor error silently replays the feed.
  const cursors: Array<string | undefined> = [cursor];
  for (const candidateCursor of cursors) {
    if (candidateCursor) params.set('cursor', candidateCursor);
    else params.delete('cursor');
    for (const limit of limits) {
      params.set('limit', String(limit));
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60_000);
        try {
          const response = await fetch(`${config.url}?${params.toString()}`, {
            headers: {
              Accept: 'application/json',
              'X-Integration-Key': config.apiKey,
            },
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!response.ok) {
            lastError = new Error(`招聘数据源返回 HTTP ${response.status}`);
            // Move to a smaller page immediately on a server failure. This
            // avoids retrying a deterministic payload-size or gateway limit
            // while retaining the persisted cursor as the source of truth.
            if (response.status >= 500) break;
            throw lastError;
          }
          const page = await response.json() as unknown;
          if (!isValidFeedPage(page)) {
            lastError = new Error('招聘数据源返回的岗位列表不是数组');
            break;
          }
          if (cursor && page.has_more === true && page.next_cursor) {
            if (page.next_cursor === cursor) {
              lastError = new Error('招聘数据源游标没有前进');
              break;
            }
          }
          return page;
        } catch (error) {
          lastError = error;
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
        } finally {
          clearTimeout(timeout);
        }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('招聘数据源请求失败');
}

function sameUrl(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  try {
    const normalize = (value: string) => {
      const url = new URL(value);
      url.hash = '';
      url.pathname = url.pathname.replace(/\/+$/u, '') || '/';
      return url.toString();
    };
    return normalize(left) === normalize(right);
  } catch {
    return left.trim() === right.trim();
  }
}

/**
 * Re-fetch one failed collector record without touching the shared cursor.
 * The exact identity must be present in the response; a broad first-page
 * fallback is deliberately rejected because it could replay the wrong job.
 */
export async function fetchJobForSyncRetry(identity: {
  externalJobId?: string | null;
  sourceUrl?: string | null;
  company?: string | null;
}): Promise<JobsFeedItem | null> {
  const config = getFeedConfig();
  const candidates = [
    ['external_job_id', text(identity.externalJobId)],
    ['source_url', text(identity.sourceUrl)],
  ] as const;
  let lastError: Error | null = null;
  for (const [field, value] of candidates) {
    if (!value) continue;
    const params = new URLSearchParams({ include_closed: 'true', limit: '10', [field]: value });
    if (identity.company) params.set('company_name', identity.company);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      try {
        const response = await fetch(`${config.url}?${params.toString()}`, {
          headers: { Accept: 'application/json', 'X-Integration-Key': config.apiKey },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          lastError = new Error(`重试读取岗位失败: HTTP ${response.status}`);
        } else {
          const payload = await response.json() as unknown;
          if (!isValidFeedPage(payload)) {
            lastError = new Error('重试读取岗位返回了无效页面结构');
          } else {
            const match = payload.items?.find((item) => {
              const externalId = text(item.external_job_id) || text(item.id);
              const idMatch = field === 'external_job_id' && externalId === value;
              const urlMatch = field === 'source_url' && sameUrl(text(item.source_url), value);
              const companyMatch = !identity.company || text(item.company_name).toLocaleLowerCase() === identity.company.toLocaleLowerCase();
              return (idMatch || urlMatch) && companyMatch;
            });
            if (match) return match;
            break;
          }
        }
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      } finally {
        clearTimeout(timeout);
      }
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
  }
  if (lastError) throw lastError;
  return null;
}

export async function syncJobsFeed(
  client: SupabaseClient,
  options: {
    cursor?: string;
    since?: string;
    maxPages?: number;
    verifiedAt?: string;
    includeClosed?: boolean;
    companyId?: string;
  } = {},
): Promise<JobsFeedSyncResult> {
  const maxPages = Math.min(Math.max(options.maxPages ?? MAX_PAGES_PER_RUN, 1), MAX_PAGES_PER_RUN);
  let cursor = options.cursor;
  let hasMore = true;
  const result: JobsFeedSyncResult = {
    pages: 0,
    received: 0,
    upserted: 0,
    closed: 0,
    skipped: 0,
    failed: 0,
    row_failures: 0,
    fatal_failures: 0,
    write_batches: 0,
    write_batch_failures: 0,
    write_fallback_rows: 0,
    write_duration_ms: 0,
    next_cursor: cursor || null,
    has_more: false,
    upstream_watermark_at: null,
    open_seen: 0,
    skipped_by_reason: {},
    company_observations: {},
    region_filter_mode: regionFilterMode(),
  };

  while (hasMore && result.pages < maxPages) {
    const requestedCursor = cursor;
    const page = await fetchPage(cursor, cursor ? undefined : options.since, options.includeClosed ?? true, options.companyId);
    const rawItems = Array.isArray(page.items) ? page.items : [];
    const greenhouseEnriched = await enrichGreenhouseOffices(rawItems);
    const items = await enrichAshbyLocations(greenhouseEnriched);
    result.pages += 1;
    result.received += items.length;
    const pageGeneratedAt = feedTimestamp(page.generated_at);
    if (pageGeneratedAt && (!result.upstream_watermark_at || pageGeneratedAt > result.upstream_watermark_at)) {
      result.upstream_watermark_at = pageGeneratedAt;
    }

    for (const item of items) {
      const observed = companyObservation(result, text(item.company_name));
      if (observed) observed.received += 1;
    }

    const openItems: JobSyncRecord[] = [];
    type CloseGroup = {
      company: string;
      sourceKey: string;
      externalIds: string[];
      sourceUrls: string[];
    };
    const closeGroups = new Map<string, CloseGroup>();
    for (const item of items) {
      if (isClosedItem(item)) {
        // The collector is authoritative for both lanes. A legacy close event
        // may close legacy rows only; an ATS close event may close rows with
        // the same source_key only. Cross-lane closures remain impossible.
        const observed = companyObservation(result, text(item.company_name));
        const sourceUrl = text(item.source_url);
        const externalJobId = text(item.external_job_id) || text(item.id);
        const company = text(item.company_name);
        const sourceKey = text(item.source_key);
        if (!sourceUrl && !externalJobId) {
          incrementSkipReason(result, 'closed_without_identity');
          if (observed) observed.skipped += 1;
          continue;
        }
        if (!company) {
          incrementSkipReason(result, 'closed_without_company');
          if (observed) observed.skipped += 1;
          continue;
        }
        const key = `${company}\u0000${sourceKey}`;
        const group = closeGroups.get(key) || { company, sourceKey, externalIds: [], sourceUrls: [] };
        if (sourceUrl) group.sourceUrls.push(sourceUrl);
        if (externalJobId) group.externalIds.push(externalJobId);
        closeGroups.set(key, group);
        continue;
      }
      const normalized = normalizeFeedItem(item);
      if (normalized) openItems.push(normalized);
      else {
        const skipReason = normalizeSkipReason(item) || 'invalid_record';
        incrementSkipReason(result, skipReason);
        if (skipReason === 'outside_target_region') recordRegionFilteredCountry(result, item);
        const observed = companyObservation(result, text(item.company_name));
        if (observed) observed.skipped += 1;
      }
    }

    const verifiedAt = options.verifiedAt || new Date().toISOString();
    const closePayload = {
      is_active: false,
      is_closed: true,
      source_system: JOBS_FEED_SOURCE,
      updated_at: new Date().toISOString(),
    };
    const closedJobIds = new Set<number>();
    const closeFailures: JobSyncFailureInput[] = [];
    // A close event may only close rows in its own lane. Without the lane
    // predicate, a close for (company, external_id) can hit a row from the
    // other lane that shares the same company and ID.
    for (const group of closeGroups.values()) {
      if (group.externalIds.length > 0) {
        const outcome = await closeJobsByField(client, group.company, group.sourceKey, group.externalIds, 'external_job_id', closePayload, 'close');
        for (const id of outcome.closedIds) closedJobIds.add(id);
        closeFailures.push(...outcome.failures);
      }
      // Older records can predate external IDs. Preserve both URL fallbacks so
      // close events can still find a job after the feed changed its URL field.
      if (group.sourceUrls.length > 0) {
        const outcome = await closeJobsByField(client, group.company, group.sourceKey, group.sourceUrls, 'source_url', closePayload, 'close');
        for (const id of outcome.closedIds) closedJobIds.add(id);
        closeFailures.push(...outcome.failures);
      }
      if (group.sourceUrls.length > 0) {
        const outcome = await closeJobsByField(client, group.company, group.sourceKey, group.sourceUrls, 'job_url', closePayload, 'close');
        for (const id of outcome.closedIds) closedJobIds.add(id);
        closeFailures.push(...outcome.failures);
      }
    }
    result.closed += closedJobIds.size;
    for (const group of closeGroups.values()) {
      const observed = companyObservation(result, group.company);
      if (observed) observed.closed += group.externalIds.length;
    }
    if (closedJobIds.size > 0) {
      const { error: syncStateError } = await client
        .from('job_sync_records')
        .update({
          last_verified_at: verifiedAt,
          missing_from_feed_at: null,
          missing_feed_checks: 0,
          availability_status: 'closed',
          link_health: 'closed',
          last_link_error: null,
          last_link_http_status: null,
          availability_checked_at: verifiedAt,
          updated_at: new Date().toISOString(),
        })
        .in('job_id', [...closedJobIds]);
      if (syncStateError) {
        // The lifecycle update above is authoritative and already committed.
        // Retry only the auxiliary sync metadata row by row.
        for (const jobId of closedJobIds) {
          try {
            const { error } = await client
              .from('job_sync_records')
              .update({
                last_verified_at: verifiedAt,
                missing_from_feed_at: null,
                missing_feed_checks: 0,
                availability_status: 'closed',
                link_health: 'closed',
                last_link_error: null,
                last_link_http_status: null,
                availability_checked_at: verifiedAt,
                updated_at: new Date().toISOString(),
              })
              .eq('job_id', jobId);
            if (!error) continue;
            closeFailures.push(buildJobSyncFailure({
              source_system: JOBS_FEED_SOURCE,
              job_id: jobId,
            }, 'close_sync_record', error));
          } catch (error) {
            closeFailures.push(buildJobSyncFailure({
              source_system: JOBS_FEED_SOURCE,
              job_id: jobId,
            }, 'close_sync_record', error));
          }
        }
      }
    }

    result.failed += closeFailures.length;
    result.row_failures += closeFailures.length;
    for (const failure of closeFailures) {
      const observed = companyObservation(result, failure.company || '');
      if (observed) observed.row_failures += 1;
    }
    await enqueueJobSyncFailures(client, closeFailures);

    if (openItems.length > 0) {
      const synced = await syncJobRecords(client, openItems, 'sync', { verifiedAt });
      result.upserted += synced.created + synced.updated + synced.unchanged;
      result.open_seen += openItems.length;
      result.failed += synced.failed;
      result.row_failures += synced.recoverable_failures;
      result.write_batches += synced.write_batches;
      result.write_batch_failures += synced.write_batch_failures;
      result.write_fallback_rows += synced.write_fallback_rows;
      result.write_duration_ms += synced.write_duration_ms;
      result.skipped += synced.skipped + synced.invalidJobs.length;
      if (synced.skipped > 0) result.skipped_by_reason.invalid_sync_record = (result.skipped_by_reason.invalid_sync_record || 0) + synced.skipped;
      if (synced.invalidJobs.length > 0) result.skipped_by_reason.invalid_sync_record = (result.skipped_by_reason.invalid_sync_record || 0) + synced.invalidJobs.length;
      if (synced.invalidJobs.length > 0) {
        console.error('[JobsFeed] rejected records:', JSON.stringify(synced.invalidJobs.slice(0, 10)));
      }
      for (const item of openItems) {
        const observed = companyObservation(result, item.company);
        if (observed) observed.upserted += 1;
      }
    }

    const nextCursor = page.next_cursor || undefined;
    if (requestedCursor && nextCursor && nextCursor === requestedCursor) {
      throw new Error('上游游标没有前进，已停止以避免重复同步');
    }
    cursor = nextCursor;
    hasMore = page.has_more === true && Boolean(cursor);
    result.next_cursor = cursor || null;
  }

  result.has_more = hasMore;
  return result;
}
