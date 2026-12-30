import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { detectSponsorship } from '@/lib/utils';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { isDisplayableJobDescription, sanitizeJobContent } from '@/lib/job-content';
import { TARGET_REGION_KEYWORDS, configuredRegionListingFilter, targetRegionPostgrestClauses } from '@/lib/job-region-scope';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { diversifyPageByCompany, qualityRankingEnabled } from '@/lib/company-quality-tier';
import {
  buildDiversityPoolKey,
  DIVERSE_POOL_BLOCK_SIZE,
  DIVERSE_POOL_MAX_OFFSET,
  DIVERSE_POOL_UI_PAGE_SIZE,
  findDominantCompaniesInBlock,
  getDiversifiedPoolCached,
  interleavePagesByCompany,
} from '@/lib/job-page-diversity';
import {
  type CrossLocationGroup,
  foldCrossLocationJobs,
} from '@/lib/job-cross-location-fold';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { fetchStoredCompanyLogos } from '@/lib/company-logo-source';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { cleanJobLocation } from '@/lib/job-location';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import { buildJobCardModel } from '@/lib/job-card';
import { buildJobCardV2 } from '@/lib/job-card-v2';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorship,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import { resolveJobAccessIdentity } from '@/lib/job-access';
import {
  enforceAuthJobRateLimit,
  extractRequestedListingOffset,
  resolveMaxListingOffset,
} from '@/lib/job-anti-scrape';
import {
  enforceGuestJobRateLimit,
  isGuestJobBrowseEnabled,
  resolveGuestListWindow,
} from '@/lib/guest-job-access';
import {
  type FilterEnumParamName,
  POSTED_INTERVAL_MS,
  inspectJobFilterParams,
} from '@/lib/job-filter-params';
import {
  LEGACY_DIRECTION_BY_CODE,
  canonicalDirectionFilterEnabled,
  normalizeDirectionCode,
  type DirectionCode,
} from '@/lib/job-direction';
import {
  classifyJobSpecialty,
  expandDomainsToTracks,
  type SpecialtyTrack,
} from '@/lib/job-specialty';
import { classifyJobFunction } from '@/lib/job-function';
import {
  loadSalaryBenchmarkCatalog,
  lookupSalaryBenchmarkFromCatalog,
} from '@/lib/salary-benchmark';
import { MAX_STATE_FILTERS, inspectStateFilters } from '@/lib/job-state-filter';
import { jobListingReadTable, jobReadTable } from '@/lib/job-read-source';
import { jobWriteTable } from '@/lib/job-write-source';
import { buildJobsListCacheKey, getJobsListCached } from '@/lib/jobs-list-cache';
import { loadJobSearchDirectory } from '@/lib/job-search-directory';
import {
  applyJobSearchPlanToQuery,
  parseJobSearchQuery,
  rankJobSearchRows,
  type ParsedJobSearchPlan,
} from '@/lib/job-smart-search';
import {
  READY_FIRST_FIRST_PAGE_CUSHION,
  demoteIncompleteJobs,
  jobReadinessTier,
  shouldApplyReadyFirstGate,
} from '@/lib/job-listing-gate';
import {
  blockAggregatorsEnabled,
  isBlockedAggregatorSource,
  postgrestNotInBlockedAggregatorsValue,
} from '@/lib/job-aggregator-filter';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Keep only logos seen on the current result pages in memory. Loading the
// entire company_logos table before every cold jobs request added an extra
// round trip without improving the response for most pages.
const localLogosCache: Record<string, string> = {};
type CompanyMetaRow = {
  short_desc: string | null;
  industry: string | null;
  headquarters: string | null;
  employee_range: string | null;
  listed_status: string | null;
  ticker: string | null;
  exchange: string | null;
  employees: number | null;
  website: string | null;
  domain: string | null;
};
const COMPANY_META_CACHE_TTL_MS = 10 * 60 * 1000;
const COMPANY_META_CACHE_MAX = 2_000;
const companyMetaCache = new Map<string, { value: CompanyMetaRow | null; expiresAt: number }>();
type CuratedCompanyRow = {
  company_name: string;
  short_desc: string | null;
  industry: string | null;
  headquarters: string | null;
};
const CURATED_COMPANY_CACHE_TTL_MS = 5 * 60 * 1000;
let curatedCompanyCache: { map: Map<string, CuratedCompanyRow>; expiresAt: number } | null = null;
let curatedCompanyInFlight: Promise<Map<string, CuratedCompanyRow>> | null = null;

async function loadCuratedCompanyOverrides(
  client: ReturnType<typeof getSupabaseClient>,
): Promise<Map<string, CuratedCompanyRow>> {
  const now = Date.now();
  if (curatedCompanyCache && curatedCompanyCache.expiresAt > now) return curatedCompanyCache.map;
  if (curatedCompanyInFlight) return curatedCompanyInFlight;
  curatedCompanyInFlight = (async () => {
    const res = await client
      .from('company_config')
      .select('company_name, short_desc, industry, headquarters')
      .limit(1000);
    const map = new Map<string, CuratedCompanyRow>();
    if (!res.error && Array.isArray(res.data)) {
      for (const row of res.data as CuratedCompanyRow[]) {
        if (row.company_name) map.set(row.company_name, row);
      }
    }
    curatedCompanyCache = { map, expiresAt: Date.now() + CURATED_COMPANY_CACHE_TTL_MS };
    return map;
  })();
  try {
    return await curatedCompanyInFlight;
  } finally {
    curatedCompanyInFlight = null;
  }
}

function setCompanyMetaCached(name: string, value: CompanyMetaRow | null, expiresAt: number): void {
  if (companyMetaCache.size >= COMPANY_META_CACHE_MAX && !companyMetaCache.has(name)) {
    const firstKey = companyMetaCache.keys().next().value;
    if (firstKey !== undefined) companyMetaCache.delete(firstKey);
  }
  companyMetaCache.set(name, { value, expiresAt });
}
// Rolling deploys can briefly serve this code before/after the matching
// migration. Remember when an indexed structure is unusable and retry it after
// a short backoff. A permanent flag would keep the slow fallback forever after
// a single transient PostgREST schema-cache miss during a reload.
let listingViewRetryAt = 0;
let regionListingRetryAt = 0;
let targetRegionRetryAt = 0;
let countryIndexRetryAt = 0;
let cityColumnRetryAt = 0;
let qualityTierRetryAt = 0;
let effectivePostedRetryAt = 0;
let facetArraysRetryAt = 0;
let specialtyColumnsRetryAt = 0;
let s12ColumnsRetryAt = 0;
const STRUCTURE_RETRY_MS = 10 * 60 * 1000;
const SCHEMA_CACHE_RETRY_MS = 60 * 1000;

const GEO_INDEX_COLUMNS = ',country_code,continent';
const SPECIALTY_EXTRA_COLUMNS = ',specialty_domain,specialty_tags,job_function';
const S12_EXTRA_COLUMNS = ',company_id,salary_usd_min,salary_usd_max,est_salary_usd_min,est_salary_usd_max';
const SUMMARY_COLUMNS = 'id,title,company,region,city,country_code,continent,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,experience_text,description,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,source_key,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';
// The card projection without the three heavy columns (JD text, structured
// requirements, field provenance). They are ~0.6 MB for 100 rows and the
// gateway serves each large column slowly, so summary=1 fetches them in a
// second round trip keyed by the page's ids instead (see GET below).
const SUMMARY_COLUMNS_LIGHT = 'id,title,company,region,city,country_code,continent,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,source_key,first_seen_at,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,is_active,is_closed,posted_at,created_at,updated_at';
const DETAIL_COLUMNS = 'id,title,company,region,city,country_code,continent,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,experience_text,description,requirements,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,source_key,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';

function listingColumns(
  summaryOnly: boolean,
  summaryLightProjection: boolean,
  includeCountryColumns: boolean,
  includeCity: boolean,
  includeSpecialtyColumns = false,
  includeS12Columns = false,
): string {
  const base = summaryOnly
    ? (summaryLightProjection ? SUMMARY_COLUMNS_LIGHT : SUMMARY_COLUMNS)
    : DETAIL_COLUMNS;
  const withGeo = includeCountryColumns ? base : base.replace(GEO_INDEX_COLUMNS, '');
  // 0191 added `city` to jobs_v3 but the listing/search views can lag behind a
  // deployment. Drop only that column when the view rejects it; the data is
  // null on a schema that predates it, so cards are unaffected.
  let out = includeCity ? withGeo : withGeo.replace(',city,', ',');
  if (includeSpecialtyColumns) out += SPECIALTY_EXTRA_COLUMNS;
  if (includeS12Columns) out += S12_EXTRA_COLUMNS;
  return out;
}

// 地区映射：将具体地区映射到所属大地区
const regionMapping: Record<string, string> = {
  'North America': '北美',
  // 美国主要城市
  'San Francisco, CA': '美国',
  'Seattle, WA': '美国',
  'New York, NY': '美国',
  'Los Angeles, CA': '美国',
  'Austin, TX': '美国',
  'Boston, MA': '美国',
  'Chicago, IL': '美国',
  'Denver, CO': '美国',
  'Atlanta, GA': '美国',
  'Remote - United States': '美国',
  'United States': '美国',
  // 英国
  'London, UK': '英国',
  'United Kingdom': '英国',
  // 加拿大
  'Toronto, ON': '加拿大',
  'Vancouver, BC': '加拿大',
  'Canada': '加拿大',
  // 澳大利亚
  'Sydney, NSW': '澳大利亚',
  'Melbourne, VIC': '澳大利亚',
  'Australia': '澳大利亚',
  // 香港
  'Hong Kong': '香港',
  // 新加坡
  'Singapore': '新加坡',
};

const regionKeywords: Record<string, string[]> = {
  // 北美是美国、加拿大以及官方直接标注 North America 的合并筛选。
  '北美': TARGET_REGION_KEYWORDS.north_america,
  // Keep these lists broad because the feed contains both country-qualified
  // locations ("New York, NY, United States") and city-only locations.
  '美国': [
    'United States', 'United States of America', 'USA', 'U.S.',
    'New York', 'San Francisco', 'Los Angeles', 'Seattle', 'Chicago', 'Boston',
    'Austin', 'Dallas', 'Houston', 'Atlanta', 'Denver', 'Miami', 'Philadelphia',
    'Washington', 'Jersey City', 'Newark', 'Palo Alto', 'Mountain View', 'Arlington',
    'Raleigh', 'Charlotte', 'Tampa', 'Orlando', 'Columbus', 'Wilmington',
    'Fort Lauderdale', 'Milwaukee', 'Colorado Springs', 'Baton Rouge', 'Fresno',
    'San Antonio', 'Jacksonville', 'San Diego', 'Irvine', 'Princeton', 'St. Louis',
    'Minneapolis', 'Detroit', 'Phoenix', 'Portland', 'Salt Lake City', 'Nashville',
    'Pittsburgh', 'Cleveland', 'Baltimore', 'Remote - United States',
  ],
  '英国': [
    'United Kingdom', 'UK', 'U.K.', 'England', 'Scotland', 'Wales', 'Northern Ireland',
    'London', 'Bournemouth', 'Bristol', 'Manchester', 'Edinburgh', 'Glasgow',
    'Birmingham', 'Leeds', 'Cardiff', 'Belfast', 'Cambridge', 'Oxford', 'Southampton',
    'Reading', 'Guildford', 'Crawley', 'Aberdeen', 'Newcastle', 'Sheffield', 'Liverpool',
  ],
  '加拿大': [
    'Canada', 'Toronto', 'Vancouver', 'Ottawa', 'Montreal', 'Mississauga', 'Quebec',
    'Calgary', 'Edmonton', 'Waterloo', 'Halifax', 'Winnipeg', 'Victoria',
  ],
  '澳大利亚': [
    'Australia', 'Sydney', 'Melbourne', 'Brisbane', 'Perth', 'Adelaide', 'Canberra',
    'Ballarat', 'Gold Coast', 'Newcastle, NSW', 'Hobart', 'Darwin',
  ],
  '香港': ['Hong Kong', 'Kowloon', 'Hong Kong Island'],
  '新加坡': ['Singapore'],
};

// 方向映射：将子方向映射到父方向（SDE 包含所有工程方向）
const directionMapping: Record<string, string> = {
  // SDE 是大类，包含所有软件工程方向
  'SDE': 'SDE',
  'Fullstack': 'SDE',
  'Frontend': 'SDE',
  'Backend': 'SDE',
  'Mobile': 'SDE',

  // 方向映射
  'MLE': 'ML/AI',
  'Research': 'ML/AI',
  'Marketing': 'MKT',
  'Finance': 'Finance',
  'Legal': 'Legal',
  'Design': 'Design',
  'Risk': 'Risk',
  'Quant': 'Quant',
  'PM': 'PM',
  'Data': 'Data',
  'IBD/S&T': 'IBD/S&T',
  'Consulting': 'Consulting',
  'Hardware': 'Hardware',
  'Security': 'Security',
  'unknown': 'unknown',
};
function getRegionCategory(region: string): string {
  return regionMapping[region] || region;
}

// 获取岗位所属的方向大类
function getDirectionCategory(direction: string): string {
  return directionMapping[direction] || direction;
}

function expandMappedValues(values: string[], mapping: Record<string, string>): string[] {
  const expanded = new Set(values);
  for (const [specific, category] of Object.entries(mapping)) {
    if (values.includes(category)) expanded.add(specific);
  }
  return [...expanded];
}

function expandDirectionValues(values: string[]): string[] {
  const normalized = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    normalized.add(trimmed);
    const code = normalizeDirectionCode(trimmed);
    if (code) normalized.add(LEGACY_DIRECTION_BY_CODE[code]);
  }
  return expandMappedValues([...normalized], directionMapping);
}

function resolveDirectionCodes(values: string[]): DirectionCode[] {
  const codes = new Set<DirectionCode>();
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const code = normalizeDirectionCode(part);
      if (code) codes.add(code);
    }
  }
  return [...codes];
}

function escapePostgrestSearchTerm(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/[(),]/g, (character) => `\\${character}`)
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

// Card summaries only need a lead-in line. The old 480-character cut was
// invisible to the card but cost ~1.4 KB per row once the raw JD is long; the
// listing returns 100 rows per page, so the excerpt is capped tightly.
const SUMMARY_DESCRIPTION_MAX = 120;

function compactListDescription(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= SUMMARY_DESCRIPTION_MAX) return normalized;
  // The ellipsis is part of the budget, so the excerpt never exceeds the cap.
  return `${normalized.slice(0, SUMMARY_DESCRIPTION_MAX - 1).trim()}…`;
}

type ListingSort = 'relevance' | 'new' | 'latest' | 'posted' | 'salary';
const LISTING_SORTS = new Set<ListingSort>(['relevance', 'new', 'latest', 'posted', 'salary']);
const FILTER_ENUM_ERROR_CODES: Record<FilterEnumParamName, string> = {
  function: 'INVALID_FUNCTION',
  domain: 'INVALID_DOMAIN',
  track: 'INVALID_TRACK',
  kind: 'INVALID_KIND',
  job_type: 'INVALID_KIND',
  mode: 'INVALID_MODE',
  band: 'INVALID_BAND',
  country: 'INVALID_COUNTRY',
  continent: 'INVALID_CONTINENT',
  sponsor: 'INVALID_SPONSORSHIP',
  sponsorship: 'INVALID_SPONSORSHIP',
  skill: 'INVALID_SKILL',
  perk: 'INVALID_PERK',
  lang: 'INVALID_LANG',
  cohort: 'INVALID_COHORT',
  posted: 'INVALID_POSTED',
  salary: 'INVALID_SALARY',
  salary_min: 'INVALID_SALARY',
  salary_max: 'INVALID_SALARY',
  salary_include_est: 'INVALID_SALARY',
};

/**
 * `summary=1` feeds card grids (100 rows per page), so anything the card cannot
 * render is dead weight. `field_evidence` alone is ~1.8 KB per row and
 * `experience_text` is often a duplicated slice of the JD; the detail endpoint
 * (`/api/jobs/[id]`) still returns both for the drawer.
 */
function withoutSummaryNoise(job: Record<string, unknown>, lite = false): Record<string, unknown> {
  const rest = { ...job };
  delete rest.field_evidence;
  delete rest.experience_text;
  if (lite) {
    // Card grid in lite mode reads card_v2 + a small set of top-level keys
    // (id, company, title, region, country_code, direction, employment_kind,
    // sponsorship, experience_min/max_years, salary_range, valid_through,
    // posted_at, first_seen_at, logo_url, logo_fallback_url). Drop redundant
    // provenance/lifecycle fields to shrink JSON transfer by ~30%.
    delete rest.salary_source;
    delete rest.deadline_source;
    delete rest.location_source;
    delete rest.deadline_time_zone;
    delete rest.employment_type;
    delete rest.employment_category;
    delete rest.workplace_type;
    delete rest.apply_url;
    delete rest.source_url;
    delete rest.source_key;
    delete rest.company_id;
    delete rest.est_salary_usd_min;
    delete rest.est_salary_usd_max;
    delete rest.is_active;
    delete rest.is_closed;
    delete rest.created_at;
    delete rest.updated_at;
  }
  return rest;
}

type JobsListPagination = {
  offset: number;
  limit: number;
  returned: number;
  total: number;
  total_is_estimate: boolean;
  total_is_unknown?: boolean;
  has_more: boolean;
};

/**
 * The listing computation returns a plain payload instead of a `NextResponse`,
 * because the whole GET result is shared through the short TTL cache. A
 * `NextResponse` body stream can only be read once, so the cache must hold the
 * JSON value and each request builds its own response on top of it.
 *
 * `ok: false` is never stored in the cache (see GET below): validation errors
 * and timeouts stay request-local.
 */
type JobsListSuccess = { ok: true; body: { jobs: unknown[]; pagination: JobsListPagination } };
type JobsListFailure = {
  ok: false;
  status: number;
  body: Record<string, unknown>;
  cacheControl: string;
};
type JobsListOutcome = JobsListSuccess | JobsListFailure;

const NO_STORE = 'private, no-store, max-age=0';

function listingFailure(
  body: Record<string, unknown>,
  status = 400,
  cacheControl = NO_STORE,
): JobsListFailure {
  return { ok: false, status, body, cacheControl };
}

function badRequest(message: string, code: string, extra?: Record<string, unknown>): JobsListFailure {
  return listingFailure({ error: message, code, ...extra });
}

type SummaryHeavyFields = {
  description: string | null;
  requirements_structured: unknown;
  field_evidence: unknown;
};

const SUMMARY_SKILL_CHIPS_TIMEOUT_MS = 2_500;

/**
 * Lightweight skill-chip read for `summary=1&lite=1` search/filter paths.
 * Fetches only `id` + `facets.skills` instead of 100 full JD HTML/JSONB blobs,
 * bounded by a 2.5s timeout so search/filter clicks stay responsive.
 */
async function fetchSummarySkillChips(
  client: ReturnType<typeof getSupabaseClient>,
  ids: number[],
): Promise<Map<number, SummaryHeavyFields> | null> {
  if (ids.length === 0) return null;
  const table = jobReadTable();
  const queryPromise = client
    .from(table)
    .select('id,skills:requirements_structured->facets->skills')
    .in('id', ids)
    .then(
      (res) => res,
      (error: unknown) => ({
        data: null,
        error: { message: error instanceof Error ? error.message : String(error) },
      }),
    );
  const timeoutPromise = new Promise<{ data: null; error: { message: string } }>((resolve) => {
    setTimeout(() => resolve({ data: null, error: { message: 'skill_chips_timeout' } }), SUMMARY_SKILL_CHIPS_TIMEOUT_MS);
  });
  const res = await Promise.race([queryPromise, timeoutPromise]);
  if (res.error || !Array.isArray(res.data)) return null;

  const out = new Map<number, SummaryHeavyFields>();
  for (const row of res.data as Array<{ id: number; skills?: unknown }>) {
    out.set(Number(row.id), {
      description: null,
      requirements_structured: Array.isArray(row.skills) ? { facets: { skills: row.skills } } : null,
      field_evidence: null,
    });
  }
  return out;
}

/**
 * Fetch the three heavy card inputs for one page of summary rows.
 *
 * They are fetched by id after the light projection: PostgREST cannot truncate
 * a column server-side, and pulling all of them in one response makes the
 * gateway ship ~0.6 MB sequentially (measured ~35 s locally for 100 rows).
 * Two parallel reads over the same ids cut that to ~10 s, and the values are
 * identical because they come from the same table.
 */
async function fetchSummaryHeavyFields(
  client: ReturnType<typeof getSupabaseClient>,
  ids: number[],
): Promise<Map<number, SummaryHeavyFields> | null> {
  if (ids.length === 0) return null;
  const table = jobReadTable();
  const [descriptions, structured] = await Promise.all([
    client.from(table).select('id,description').in('id', ids),
    client.from(table).select('id,requirements_structured,field_evidence').in('id', ids),
  ]);
  if (descriptions.error || structured.error) {
    // Cards keep working without these fields (no excerpt, no skill chips,
    // sponsorship degrades to unknown); the listing itself must not 500.
    console.warn('Job summary enrichment failed; keeping the light projection', {
      description: descriptions.error?.message,
      structured: structured.error?.message,
    });
    return null;
  }
  const out = new Map<number, SummaryHeavyFields>();
  for (const row of (descriptions.data ?? []) as Array<{ id: number; description: string | null }>) {
    out.set(Number(row.id), {
      description: row.description ?? null,
      requirements_structured: null,
      field_evidence: null,
    });
  }
  for (const row of (structured.data ?? []) as Array<{
    id: number;
    requirements_structured: unknown;
    field_evidence: unknown;
  }>) {
    const current = out.get(Number(row.id)) ?? {
      description: null,
      requirements_structured: null,
      field_evidence: null,
    };
    out.set(Number(row.id), {
      ...current,
      requirements_structured: row.requirements_structured ?? null,
      field_evidence: row.field_evidence ?? null,
    });
  }
  return out;
}

const COMPANY_MASTER_BASE_COLUMNS = 'name,description,industry,size_band,hq_country,profile_status,domain';
// 0183 adds the employer profile columns. Code can reach an environment before
// the migration, so the projection has two shapes.
const COMPANY_MASTER_PROFILE_COLUMNS = `${COMPANY_MASTER_BASE_COLUMNS},listed_status,ticker,exchange,employees,website`;

type CompanyMasterRow = {
  name: string;
  description: string | null;
  industry: string | null;
  size_band: string | null;
  hq_country: string | null;
  profile_status: string | null;
  // Absent on the pre-0183 projection; read as null/unknown downstream.
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  employees?: number | null;
  website?: string | null;
  /** 抓取管线验证过的可注册域；只有它会参与 favicon 兜底。 */
  domain?: string | null;
};

/**
 * Employer master rows for one page of cards, with a pre-0183 fallback.
 *
 * The five profile columns (listed_status/ticker/exchange/employees/website)
 * only exist after migration 0183. PostgREST rejects the *whole* select when one
 * column is unknown (42703 / PGRST204), so a deploy that lands before the
 * migration would drop every company line — one-liner, industry, size — from
 * every card. Retry once with the pre-0183 projection: the cards keep their
 * employer context and only the new profile fields read as unknown/null until
 * the migration lands.
 */
async function fetchCompanyMasters(
  client: ReturnType<typeof getSupabaseClient>,
  names: string[],
): Promise<CompanyMasterRow[]> {
  if (names.length === 0) return [];
  const enriched = await client
    .from('companies')
    .select(COMPANY_MASTER_PROFILE_COLUMNS)
    .in('name', names);
  if (!enriched.error) return (enriched.data ?? []) as unknown as CompanyMasterRow[];

  console.warn('Company profile columns unavailable; retrying with the pre-0183 projection', {
    code: enriched.error.code,
    message: enriched.error.message,
  });
  const legacy = await client
    .from('companies')
    .select(COMPANY_MASTER_BASE_COLUMNS)
    .in('name', names);
  if (legacy.error) {
    // Same outcome as before this change: a missing employer row only leaves
    // the company line bare, it never breaks the listing.
    console.warn('Company master lookup failed; cards keep their job fields only', {
      code: legacy.error.code,
      message: legacy.error.message,
    });
    return [];
  }
  return (legacy.data ?? []) as unknown as CompanyMasterRow[];
}

type ListingQueryOptions = {
  /** Use jobs_search_v1 (canonical vocabulary); set false after a downgrade. */
  canonical: boolean;
  listingView: boolean;
  regionIndex: boolean;
  targetIndex: boolean;
  countryIndex: boolean;
  city: boolean;
  qualityTier: boolean;
  effectivePosted: boolean;
  facetArrays: boolean;
  specialtyColumns: boolean;
  s12Columns: boolean;
  broadSearchFallback?: boolean;
  excludeCompanies?: string[];
  rangeStartOverride?: number;
  rangeEndOverride?: number;
};

function detectMissingStructure(error: { code?: string; message?: string }): 'view' | 'region' | 'target' | 'country' | 'city' | 'qualityTier' | 'effectivePosted' | 'facetArrays' | 'specialty' | 's12Columns' | null {
  const code = error.code || '';
  const message = error.message || '';
  if (
    (code === '42703' || code === 'PGRST204')
    && /\b(salary_usd_min|salary_usd_max|est_salary_usd_min|est_salary_usd_max|eff_salary_usd_min|eff_salary_usd_max|sponsor_supported|sponsor_programs|company_id)\b/i.test(message)
  ) {
    return 's12Columns';
  }
  if ((code === '42703' || code === 'PGRST204') && /\b(specialty_tags|specialty_domain|job_function)\b/i.test(message)) {
    return 'specialty';
  }
  if ((code === '42703' || code === 'PGRST204') && /\b(skill_tags|perk_tags|language_tags|cohort_tags)\b/i.test(message)) {
    return 'facetArrays';
  }
  if ((code === '42703' || code === 'PGRST204') && /\beffective_posted_at\b/i.test(message)) {
    return 'effectivePosted';
  }
  if ((code === '42703' || code === 'PGRST204') && /\bcompany_tier_rank\b/i.test(message)) {
    return 'qualityTier';
  }
  if ((code === '42703' || code === 'PGRST204') && /\bcity\b/i.test(message)) {
    return 'city';
  }
  // 42P01 undefined_table, 42703 undefined_column, PGRST204/205 schema cache.
  if (code === '42P01' || code === 'PGRST205' || /jobs_listing|relation .* does not exist/i.test(message)) {
    return 'view';
  }
  if (code === '42703' || code === 'PGRST204') {
    if (/direction_code/i.test(message)) return 'view';
    if (/region_market|region_group/i.test(message)) return 'region';
    if (/matches_target_region/i.test(message)) return 'target';
    if (/country_code|continent/i.test(message)) return 'country';
  }
  return null;
}

function isStatementTimeout(error: { code?: string; message?: string }): boolean {
  return error.code === '57014' || /statement timeout|canceling statement/i.test(error.message || '');
}

/**
 * Build the listing payload for one normalized query.
 *
 * The caller (`GET`) has already checked access and resolved the cache key, so
 * this function is a pure "compute" step: it either returns a payload that is
 * safe to share across requests (the route adds no per-user fields) or a
 * request-local failure descriptor. It never caches anything itself.
 */
async function computeJobsList(searchParams: URLSearchParams): Promise<JobsListOutcome> {
    const client = getSupabaseClient();

    // 获取多选参数（地区和方向支持多选）
    const regions = searchParams.getAll('region');
    const directions = searchParams.getAll('direction');
    const audience = searchParams.get('audience');
    const canonicalKindEnabled = (process.env.JOBS_CANONICAL_KIND ?? 'true').toLowerCase() !== 'false';
    const inspectedFilters = inspectJobFilterParams(searchParams);
    const invalidEnum = inspectedFilters.invalid.find(
      (item) => !(item.param === 'job_type' && !canonicalKindEnabled),
    );
    if (invalidEnum) {
      const code = FILTER_ENUM_ERROR_CODES[invalidEnum.param];
      return badRequest(
        `${invalidEnum.param} 参数无效：支持 ${invalidEnum.allowed.join('/')}（收到 "${invalidEnum.values.join(', ')}"）`,
        code,
        {
          param: invalidEnum.param,
          invalid_values: invalidEnum.values,
          allowed_values: invalidEnum.allowed,
        },
      );
    }
    const canonical = inspectedFilters.filters;
    const sponsors = canonical.sponsors;
    const sponsorship = sponsors[0] ?? null;
    const status = searchParams.get('status') || 'active';
    // D5: the catalog now holds every region, so the default listing must not
    // hide non-target postings any more. `region_scope=target` stays available
    // as an explicit opt-in (AI match scoping still uses the target index).
    const regionScope = searchParams.get('region_scope') || 'all';
    const countries = canonical.countries;
    const continents = canonical.continents;
    // `state=CA:alberta` — subdivision picks are a text match on `region`, so a
    // malformed value must fail loudly here instead of degrading into "no
    // filter" and returning the whole catalogue.
    const stateInspection = inspectStateFilters(searchParams);
    if (stateInspection.invalid.length > 0) {
      return badRequest(
        `state 参数无效：格式为 <ISO2>:<token>（如 CA:alberta）；token 只允许小写字母、空格、点、撇号、连字符（2–60 字符），最多 ${MAX_STATE_FILTERS} 个`,
        'INVALID_STATE',
        {
          param: 'state',
          invalid_values: stateInspection.invalid,
          allowed_values: ['<ISO2>:<lower-case place token>'],
          max_values: MAX_STATE_FILTERS,
        },
      );
    }
    const stateFilters = stateInspection.states;
    // An explicit country/continent pick is a complete geography statement: it
    // replaces (not combines with) the default target-region narrowing.
    const explicitGeo = countries.length > 0 || continents.length > 0;
    // `q` is the canonical spelling (job-filter-params.ts), `search` is the
    // legacy one. They used to be two different realities: the route only read
    // `search`, so `?q=` was silently ignored and returned the whole catalogue.
    const search = (searchParams.get('q') || searchParams.get('search') || '').trim();
    const summaryOnly = searchParams.get('summary') === '1';
    const liteSummary = summaryOnly && searchParams.get('lite') === '1';
    const exactCompanies = searchParams.getAll('company_exact').map((value) => value.trim()).filter(Boolean);
    const [sponsorIndex, salaryBenchmarkCatalog] = await Promise.all([
      loadCompanySponsorshipIndex(),
      loadSalaryBenchmarkCatalog(client),
    ]);
    const diverseFeed = searchParams.get('diverse') === '1';
    const foldCrossLocation = searchParams.get('fold') === '1' || searchParams.get('fold') === 'true';
    const limit = searchParams.get('limit');
    const offsetParam = searchParams.get('offset');
    const pageParam = searchParams.get('page');
    const requestedLimit = Number.parseInt(limit || '40', 10);
    const pageLimit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 200) : 40;

    // `page` is 1-based (page=1 is the first page, which is what the new
    // workspace sends alongside `offset`). `offset` still wins when present so
    // existing callers keep their semantics. Rejecting garbage is deliberate:
    // silently treating `?page=-3` as page 1 is what "pretend it worked" means.
    let pageNumber: number | null = null;
    if (pageParam !== null && pageParam.trim() !== '') {
      const trimmedPage = pageParam.trim();
      const parsedPage = /^\d+$/.test(trimmedPage) ? Number.parseInt(trimmedPage, 10) : Number.NaN;
      if (!Number.isFinite(parsedPage) || parsedPage < 1) {
        return badRequest('page 参数无效：需为 ≥ 1 的整数（第一页为 page=1）', 'INVALID_PAGE');
      }
      pageNumber = parsedPage;
    }

    // Only orderings the catalogue can serve are accepted. `salary` needs the
    // derived `has_salary` column from jobs_search_v1; the canonical read path
    // below is forced on for it instead of silently sorting by something else.
    const sortRaw = (searchParams.get('sort') || '').trim().toLowerCase();
    if (sortRaw && !LISTING_SORTS.has(sortRaw as ListingSort)) {
      return badRequest(
        `sort 参数无效：支持 ${[...LISTING_SORTS].join(' / ')}（收到 "${sortRaw}"）`,
        'INVALID_SORT',
      );
    }
    const sort: ListingSort = sortRaw ? (sortRaw as ListingSort) : 'relevance';

    const requestedOffset = Number.parseInt(offsetParam ?? '', 10);
    const explicitOffset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : null;
    const offset = explicitOffset ?? (pageNumber !== null ? (pageNumber - 1) * pageLimit : 0);
    const MAX_LISTING_OFFSET = 5_000_000;
    if (!Number.isSafeInteger(offset) || offset > MAX_LISTING_OFFSET) {
      return badRequest('页码超出允许范围，请使用筛选条件缩小结果集', 'INVALID_PAGE');
    }

    // S2: canonical filter vocabulary (0173/0174 + 0181). The browse UI writes
    // `kind`; the legacy `job_type` is folded into the same normalizer and never
    // compared with `job_type` directly, so `?kind=实习` and `?job_type=实习`
    // return the same rows. `JOBS_CANONICAL_KIND=false` is the rollback switch:
    // it restores the old raw-column predicate for a fast revert.
    const canonicalKinds = canonical.kinds;
    // Stage U7-2: `direction_code` reached 97.5% audited accuracy in X2-4B,
    // so `/api/jobs` defaults to canonical indexed `direction_code` filtering.
    // Set `JOBS_CANONICAL_DIRECTION=false` for instant rollback to legacy `direction`.
    const canonicalDirectionEnabled = process.env.JOBS_CANONICAL_DIRECTION === undefined
      ? true
      : canonicalDirectionFilterEnabled();
    const facetArrayFiltersEnabled = (process.env.JOBS_FACET_ARRAY_FILTERS ?? 'true').toLowerCase() !== 'false';
    const rawDirectionCodeParams = searchParams.getAll('direction_code');
    const invalidDirectionCodes: string[] = [];
    for (const raw of rawDirectionCodeParams) {
      for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (!trimmed || trimmed === '全部') continue;
        if (!normalizeDirectionCode(trimmed)) invalidDirectionCodes.push(trimmed);
      }
    }
    if (invalidDirectionCodes.length > 0) {
      return badRequest(
        `direction_code 参数无效（收到 "${invalidDirectionCodes.join(', ')}"）`,
        'INVALID_DIRECTION_CODE',
        { param: 'direction_code', invalid_values: invalidDirectionCodes },
      );
    }
    const requestedDirectionCodes = resolveDirectionCodes(rawDirectionCodeParams);
    const directionCodesForFilter = requestedDirectionCodes.length > 0
      ? requestedDirectionCodes
      : canonicalDirectionEnabled
        ? resolveDirectionCodes(directions)
        : [];
    const effectiveSpecialtyTracks: SpecialtyTrack[] = expandDomainsToTracks(
      canonical.domains,
      canonical.tracks,
    );
    const hasSpecialtyFilters = effectiveSpecialtyTracks.length > 0;
    const hasFacetArrayFilters = canonical.skills.length > 0
      || canonical.perks.length > 0
      || canonical.languages.length > 0
      || canonical.cohorts.length > 0;
    const wantsCanonical = canonicalKinds.length > 0
      || directionCodesForFilter.length > 0
      || canonical.functions.length > 0
      || hasSpecialtyFilters
      || canonical.modes.length > 0
      || canonical.bands.length > 0
      || canonical.hasSalary
      || canonical.salaryMin !== null
      || canonical.salaryMax !== null
      || canonical.salaryIncludeEst
      || canonical.posted !== null
      || sponsors.includes('supported')
      || sponsors.includes('perm')
      || sponsors.includes('cap_exempt')
      || sponsors.includes('everify')
      || (facetArrayFiltersEnabled && hasFacetArrayFilters);

    const company = searchParams.get('company')?.trim() || '';
    const searchPlan: ParsedJobSearchPlan | null = search
      ? parseJobSearchQuery(search, await loadJobSearchDirectory(), {
        hasExactCompanyFilter: exactCompanies.length > 0 || Boolean(company),
      })
      : null;
    const targetScopeRequested = regions.length === 0 && !explicitGeo && regionScope !== 'all';
    const excludeAggregators = blockAggregatorsEnabled() && status !== 'all' && status !== 'closed';
    const applyReadyFirst = !liteSummary && shouldApplyReadyFirstGate({
      status,
      search,
      company,
      exactCompaniesCount: exactCompanies.length,
      sort,
      offset,
    });
    const firstPageCushion = applyReadyFirst && offset === 0 ? READY_FIRST_FIRST_PAGE_CUSHION : 0;
    const aggregatorCushion = excludeAggregators ? 12 : 0;
    const applyQualityDiversity = qualityRankingEnabled()
      && (diverseFeed || sort === 'relevance')
      && !search
      && !company
      && exactCompanies.length === 0
      && offset < DIVERSE_POOL_MAX_OFFSET;
    const useSegmentedDiversityPool = applyQualityDiversity && summaryOnly;
    const qualityDiversityTarget = applyQualityDiversity && !useSegmentedDiversityPool
      ? Math.min(Math.max(pageLimit * 10, 200), 240)
      : 0;
    const needsRelevanceWindow = Boolean(
      searchPlan
      && sort === 'relevance'
      && offset === 0
      && (searchPlan.intent === 'keyword' || (searchPlan.intent === 'compound' && searchPlan.companyNames.length === 0)),
    );
    const searchRankTarget = needsRelevanceWindow ? Math.min(Math.max(pageLimit * 3, 120), 160) : 0;
    const foldTarget = foldCrossLocation ? Math.min(Math.max(pageLimit * 3, 60), 180) : 0;
    const fetchLimit = Math.max(
      searchRankTarget,
      qualityDiversityTarget,
      foldTarget,
      Math.min(pageLimit + Math.max(firstPageCushion, aggregatorCushion), 115),
    );
    const rangeEnd = offset + fetchLimit;
    const regionListingFilter = configuredRegionListingFilter(regions);
    // Summary requests only need the card columns plus the heavy columns fetched
    // by id afterwards.
    const summaryLightProjection = summaryOnly;

    // A planner estimate was 19 % off on the unfiltered catalogue (268,813 shown
    // while the facet panel next to it said 330,449), so the two disagreed.
    // Exact counts cost 15-160 ms as long as an index serves every predicate
    // (jobs_v3_active_display_idx and friends); they only get expensive when a
    // text or ILIKE predicate forces a scan, which is the case the original
    // planned-count comment warned about. So: exact when everything is
    // indexable, planned otherwise.
    const indexableExactCompanySearch = searchPlan?.intent === 'exact_company'
      && searchPlan.companyNames.length > 0
      && !company
      && exactCompanies.length === 0;
    const textFiltered = (Boolean(search) && !indexableExactCompanySearch)
      || Boolean(company)
      || exactCompanies.length > 0;
    // Subdivision picks are ILIKE predicates over `region` in every case, so the
    // count for them stays a planner estimate.
    // Wide sponsorship filters (`supported` expands into a multi-country OR of
    // company IN lists; `exclude_no` is a NOT-EQ predicate across 590k+ rows)
    // also force heavy buffer scans under COUNT(*), so keep their count planned.
    const regionTextScan = stateFilters.length > 0 || (regions.length > 0 && !regionListingFilter);
    const s12ColumnsReady = Date.now() >= s12ColumnsRetryAt;
    const wideSponsorScan =
      sponsors.includes('exclude_no')
      || (!s12ColumnsReady && (
        sponsors.includes('supported')
        || sponsors.includes('perm')
        || sponsors.includes('cap_exempt')
        || sponsors.includes('everify')
      ));
    const wideFacetArrayScan = facetArrayFiltersEnabled && hasFacetArrayFilters && !hasSpecialtyFilters;
    const exactCountSafe = !textFiltered && !regionTextScan && !wideSponsorScan && !wideFacetArrayScan;

    // Keep the public listing usable while a deployment is applying the target
    // region / listing view migration. The indexed path is fast; the fallback
    // uses the older schema and is only triggered when the response proves the
    // structure is missing.
    const buildQuery = (options: ListingQueryOptions) => {
      const useCanonical = options.canonical && (wantsCanonical || sort === 'salary');
      const source = useCanonical
        ? 'jobs_search_v1'
        : options.listingView
          ? jobListingReadTable()
          : jobReadTable();
      const columns: string = listingColumns(
        summaryOnly,
        summaryLightProjection,
        options.countryIndex,
        options.city,
        useCanonical && options.specialtyColumns,
        useCanonical && options.s12Columns,
      );
      let query = client
        .from(source)
        .select(columns, { count: exactCountSafe ? 'exact' : 'planned' });

      const recencyCol = options.effectivePosted && (useCanonical || options.listingView)
        ? 'effective_posted_at'
        : 'posted_at';

      if (diverseFeed || sort === 'relevance') {
        if (options.qualityTier) {
          // Stage U3-2 / U5-1: surface recent S/A-tier global marquee & licensed-sponsor
          // employers ahead of long-tail boards; effective_posted_at keeps dateless official
          // feeds (Google/TikTok/Goldman/UBS) ranked by real discovery recency without faking posted_at.
          query = query
            .order('company_tier_rank', { ascending: false })
            .order(recencyCol, { ascending: false, nullsFirst: false })
            .order('id', { ascending: false });
        } else if (diverseFeed) {
          query = query
            .order('updated_at', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false });
        } else {
          query = query
            .order('created_at', { ascending: false })
            .order('id', { ascending: false });
        }
      } else if (sort === 'posted' || sort === 'new' || sort === 'latest') {
        query = query
          .order(recencyCol, { ascending: false, nullsFirst: false })
          .order('id', { ascending: false });
      } else if (sort === 'salary' && useCanonical) {
        if (options.s12Columns) {
          // Stage S12-2: True normalized annual USD salary descending sort (official only by default,
          // or official + statistical Est. when salary_include_est=1).
          const salSortCol = canonical.salaryIncludeEst ? 'eff_salary_usd_max' : 'salary_usd_max';
          query = query
            .order(salSortCol, { ascending: false, nullsFirst: false })
            .order(recencyCol, { ascending: false, nullsFirst: false })
            .order('id', { ascending: false });
        } else {
          // Rolling-deploy fallback before 0220 lands.
          query = query
            .order('has_salary', { ascending: false, nullsFirst: false })
            .order(recencyCol, { ascending: false, nullsFirst: false })
            .order('id', { ascending: false });
        }
      } else {
        query = query
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
      }

      if (status === 'closed') query = query.eq('is_active', false);
      else if (status !== 'all') {
        query = query.eq('is_active', true);
        // Belt and braces: a row can be marked closed without its is_active
        // flag being flipped by an older write path. Never show it in the
        // default catalog; the detail route still serves it for audit.
        query = query.or('is_closed.is.null,is_closed.eq.false');
      }
      // Stale is a display state, not a lifecycle state. Hide it from the
      // default catalog while keeping the row (and detail page) reachable.
      if (status !== 'all') query = query.in('display_status', ['listed', 'enriched']);
      // Direct-employer purity gate (D8 / Q1-1): keep verified aggregators,
      // staffing agencies, gig spam, and demo boards out of active listings.
      if (excludeAggregators) {
        query = query.not('company', 'in', postgrestNotInBlockedAggregatorsValue());
      }
      if (options.excludeCompanies && options.excludeCompanies.length > 0) {
        const quotedExcl = quotePostgrestInValues(options.excludeCompanies, 60);
        if (quotedExcl.length > 0) {
          query = query.not('company', 'in', `(${quotedExcl.join(',')})`);
        }
      }

      if (audience && audience !== '全部') query = query.eq('audience', audience);
      if (!canonicalKindEnabled) {
        // Rollback path only: the old raw-column predicate, exactly as it was
        // before T1. `job_type` is not read in the canonical path.
        const legacyKind = searchParams.get('job_type');
        if (legacyKind && legacyKind !== '全部') query = query.eq('job_type', legacyKind);
      }
      if (sponsors.length > 0) {
        if (sponsors.includes('supported')) {
          if (useCanonical && options.s12Columns) {
            // Stage S12-2: Full-recall indexed SQL flag covering explicit JD sponsorship + all 7
            // official government sponsor registries (US/GB/NL/CA/IE/AU/NZ) with zero truncation.
            query = query.eq('sponsor_supported', true);
          } else {
            const targetCountries = countries.filter((code) => code !== 'unknown' && code.length === 2);
            const candidateCountries = targetCountries.length > 0
              ? targetCountries
              : ['US', 'GB', 'NL', 'CA', 'AU', 'NZ', 'IE'];
            const scopeCountries = candidateCountries.filter(
              (cc) => (sponsorIndex.qualifiedCompanyNamesByCountry.get(cc)?.length ?? 0) > 0,
            );
            const perCountryCap = scopeCountries.length > 0 ? Math.max(40, Math.floor(160 / scopeCountries.length)) : 80;
            const countryClauses: string[] = [];
            for (const cc of scopeCountries) {
              const names = sponsorIndex.qualifiedCompanyNamesByCountry.get(cc) ?? [];
              const quoted = quotePostgrestInValues(names, perCountryCap);
              if (quoted.length > 0) {
                countryClauses.push(`and(country_code.eq.${cc},company.in.(${quoted.join(',')}))`);
              }
            }
            if (countryClauses.length > 0 && options.countryIndex) {
              query = query
                .or('sponsorship.is.null,sponsorship.neq.no')
                .or(['sponsorship.eq.yes', ...countryClauses].join(','));
            } else {
              query = query.eq('sponsorship', 'yes');
            }
          }
        } else if (sponsors.includes('perm') || sponsors.includes('cap_exempt') || sponsors.includes('everify')) {
          const prog = sponsors.includes('cap_exempt')
            ? 'us_cap_exempt'
            : (sponsors.includes('perm') ? 'us_perm' : 'us_everify');
          if (useCanonical && options.s12Columns) {
            query = query.contains('sponsor_programs', [prog]);
          } else {
            const names = sponsorIndex.qualifiedCompanyNamesByProgram.get(prog) ?? [];
            const quoted = quotePostgrestInValues(names, 180);
            if (quoted.length > 0 && options.countryIndex) {
              query = query
                .eq('country_code', 'US')
                .or('sponsorship.is.null,sponsorship.neq.no')
                .or(`company.in.(${quoted.join(',')})`);
            } else {
              query = query.eq('id', -1);
            }
          }
        } else if (sponsors.includes('explicit')) {
          query = query.eq('sponsorship', 'yes');
        } else if (sponsors.includes('exclude_no')) {
          query = query.or('sponsorship.is.null,sponsorship.neq.no');
        } else if (sponsors.length === 1) {
          query = query.eq('sponsorship', sponsors[0]);
        } else {
          query = query.in('sponsorship', sponsors);
        }
      }

      // Canonical vocabulary: equality on derived columns, which are covered by
      // jobs_v3_active_{kind,mode,band,country_kind}_posted_idx. Measured 0.3 ms
      // for country+kind versus 312 ms for the old ILIKE form.
      if (useCanonical) {
        if (canonical.functions.length > 0) query = query.in('job_function', canonical.functions);
        if (hasSpecialtyFilters) {
          if (options.specialtyColumns) {
            query = query.overlaps('specialty_tags', effectiveSpecialtyTracks);
          } else {
            // Rolling-deploy fallback before migration 0218 lands: map requested
            // specialty tracks to their closest legacy job_function values so
            // queries never fail with 500 or silently return the entire catalog.
            const fallbackFns = new Set<string>();
            for (const track of effectiveSpecialtyTracks) {
              if (track.startsWith('cs_data_') || track === 'cs_ai_ml') fallbackFns.add('data');
              else if (track === 'cs_pm_design') fallbackFns.add('product_design');
              else if (track.startsWith('cs_')) fallbackFns.add('engineering');
              else if (track.startsWith('fin_')) fallbackFns.add('finance');
              else if (track === 'other_marketing') fallbackFns.add('marketing');
              else if (track === 'other_sales') fallbackFns.add('sales');
              else if (track === 'other_legal') fallbackFns.add('legal');
              else if (track === 'other_hr') fallbackFns.add('hr');
              else fallbackFns.add('operations');
            }
            if (fallbackFns.size > 0) query = query.in('job_function', [...fallbackFns]);
          }
        }
        if (canonicalKinds.length > 0) query = query.in('employment_kind', canonicalKinds);
        if (canonical.modes.length > 0) query = query.in('workplace_mode', canonical.modes);
        if (canonical.bands.length > 0) query = query.in('experience_band', canonical.bands);
        if (canonical.hasSalary) query = query.eq('has_salary', true);
        if (canonical.salaryMin !== null || canonical.salaryMax !== null) {
          if (options.s12Columns) {
            // Stage S12-2: Multi-currency USD interval overlap matching (`max >= min AND min <= max`).
            // Official local-currency salaries only by default; optional Est. statistical benchmarks
            // included when `salary_include_est=1`.
            const minCol = canonical.salaryIncludeEst ? 'eff_salary_usd_min' : 'salary_usd_min';
            const maxCol = canonical.salaryIncludeEst ? 'eff_salary_usd_max' : 'salary_usd_max';
            query = query.not(minCol, 'is', null);
            if (canonical.salaryMin !== null) query = query.gte(maxCol, canonical.salaryMin);
            if (canonical.salaryMax !== null) query = query.lte(minCol, canonical.salaryMax);
          } else {
            query = query.not('salary_annual_min', 'is', null);
            if (canonical.salaryMin !== null) query = query.gte('salary_annual_min', canonical.salaryMin);
            if (canonical.salaryMax !== null) query = query.lte('salary_annual_min', canonical.salaryMax);
            const hasHighUnitCountry = countries.some((cc) => cc === 'JP' || cc === 'KR' || cc === 'TW' || cc === 'HK');
            if (!hasHighUnitCountry) {
              query = query.in('salary_currency', ['USD', 'GBP', 'EUR', 'CAD', 'AUD', 'SGD', 'CHF', 'NZD']);
            }
          }
        }
        if (canonical.posted) {
          const since = new Date(Date.now() - POSTED_INTERVAL_MS[canonical.posted]).toISOString();
          query = query.gte(recencyCol, since);
        }
        if (options.facetArrays) {
          if (canonical.skills.length > 0) query = query.overlaps('skill_tags', canonical.skills);
          if (canonical.perks.length > 0) query = query.contains('perk_tags', canonical.perks);
          if (canonical.languages.length > 0) query = query.overlaps('language_tags', canonical.languages);
          if (canonical.cohorts.length > 0) query = query.overlaps('cohort_tags', canonical.cohorts);
        }
      } else if (canonicalKindEnabled && canonicalKinds.length > 0) {
        // Degraded read path (0174 view unavailable during a rolling deploy):
        // never let a kind filter silently degrade into "all jobs".
        query = query.in('job_type', canonicalKinds);
      }
      if (exactCompanies.length > 0) query = query.in('company', exactCompanies);
      if (company) query = query.ilike('company', `%${escapePostgrestSearchTerm(company)}%`);

      if (searchPlan) {
        query = applyJobSearchPlanToQuery(query, searchPlan, {
          hasCityColumn: options.city,
          broadFallback: options.broadSearchFallback,
          hasExplicitCountryFilter: countries.length > 0,
        });
      }

      if (regions.length > 0) {
        if (regionListingFilter && options.regionIndex) {
          query = query.eq(regionListingFilter.column, regionListingFilter.value);
        } else {
          const regionClauses = new Set<string>();
          for (const region of regions) {
            const keywords = regionKeywords[region] || [];
            for (const keyword of keywords) {
              regionClauses.add(`region.ilike.%${escapePostgrestSearchTerm(keyword)}%`);
            }
            if (keywords.length === 0) {
              for (const value of expandMappedValues([region], regionMapping)) {
                regionClauses.add(`region.eq.${escapePostgrestSearchTerm(value)}`);
              }
            }
          }
          if (regionClauses.size > 0) query = query.or([...regionClauses].join(','));
        }
      } else if (!explicitGeo && regionScope !== 'all') {
        query = options.targetIndex
          ? query.eq('matches_target_region', true)
          : query.or(targetRegionPostgrestClauses().join(','));
      }

      // Country / continent facets (D4/D5). They live on jobs_v3 (0161), not on
      // public.jobs, so every read path — archive included since 0163 — has to
      // target the read table for these filters to bind.
      if (options.countryIndex) {
        const isoCountries = countries.filter((code) => code !== 'unknown');
        const includeUnknownCountry = countries.includes('unknown');
        if (includeUnknownCountry && isoCountries.length === 0) {
          query = query.is('country_code', null);
        } else if (includeUnknownCountry && isoCountries.length > 0) {
          query = query.or(`country_code.in.(${isoCountries.join(',')}),country_code.is.null`);
        } else if (isoCountries.length > 0) {
          query = query.in('country_code', isoCountries);
        }
        if (continents.length > 0) query = query.in('continent', continents);
      }

      // Subdivision picks (state/province). The catalog stores free-form
      // location text, so each pick becomes `region ILIKE %token%`; multiple
      // picks are one OR group. An explicit `country` pick stays the
      // authoritative geography (its own AND predicate above); without one, the
      // picks' countries narrow the scan so a token can never match a same-named
      // place in another country.
      if (stateFilters.length > 0) {
        const stateClauses = stateFilters.map(
          (state) => `region.ilike.%${escapePostgrestSearchTerm(state.token)}%`,
        );
        query = query.or(stateClauses.join(','));
        if (options.countryIndex && countries.length === 0) {
          const stateCountries = [...new Set(stateFilters.map((state) => state.country))].sort();
          query = query.in('country_code', stateCountries);
        }
      }

      if (useCanonical && directionCodesForFilter.length > 0) {
        query = query.in('direction_code', directionCodesForFilter);
      } else if (directions.length > 0) {
        query = query.in('direction', expandDirectionValues(directions));
      } else if (directionCodesForFilter.length > 0) {
        query = query.in('direction', expandDirectionValues(directionCodesForFilter));
      }

      const queryOffset = options.rangeStartOverride ?? offset;
      return query.range(queryOffset, options.rangeEndOverride ?? rangeEnd);
    };

    const options: ListingQueryOptions = {
      // `sort=salary` reads a derived column from jobs_search_v1, so it opts
      // into the canonical read path even when no canonical filter is set.
      canonical: wantsCanonical || sort === 'salary',
      listingView: Date.now() >= listingViewRetryAt,
      regionIndex: Date.now() >= regionListingRetryAt,
      targetIndex: Date.now() >= targetRegionRetryAt,
      countryIndex: Date.now() >= countryIndexRetryAt,
      city: Date.now() >= cityColumnRetryAt,
      qualityTier: qualityRankingEnabled() && Date.now() >= qualityTierRetryAt,
      effectivePosted: Date.now() >= effectivePostedRetryAt,
      facetArrays: facetArrayFiltersEnabled && Date.now() >= facetArraysRetryAt,
      specialtyColumns: Date.now() >= specialtyColumnsRetryAt,
      s12Columns: s12ColumnsReady,
    };
    const runQueryWithDowngrade = async (baseOptions: ListingQueryOptions) => {
      const opts: ListingQueryOptions = { ...baseOptions };
      let res = await buildQuery(opts);
      let schemaCacheRetried = false;
      for (let attempt = 0; attempt < 6 && res.error; attempt += 1) {
        const missing = detectMissingStructure(res.error);
        if (!missing) break;
        const isSchemaCache = res.error.code === 'PGRST204' || res.error.code === 'PGRST205';
        if (isSchemaCache && !schemaCacheRetried) {
          schemaCacheRetried = true;
          res = await buildQuery(opts);
          continue;
        }
        const retryAt = Date.now() + (isSchemaCache ? SCHEMA_CACHE_RETRY_MS : STRUCTURE_RETRY_MS);
        if (missing === 's12Columns' && opts.s12Columns) {
          s12ColumnsRetryAt = retryAt;
          opts.s12Columns = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'specialty' && opts.specialtyColumns) {
          specialtyColumnsRetryAt = retryAt;
          opts.specialtyColumns = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'facetArrays' && opts.facetArrays) {
          facetArraysRetryAt = retryAt;
          opts.facetArrays = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'effectivePosted' && opts.effectivePosted) {
          effectivePostedRetryAt = retryAt;
          opts.effectivePosted = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'qualityTier' && opts.qualityTier) {
          qualityTierRetryAt = retryAt;
          opts.qualityTier = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'city' && opts.city) {
          cityColumnRetryAt = retryAt;
          opts.city = false;
          res = await buildQuery(opts);
          continue;
        }
        if (opts.canonical) {
          opts.canonical = false;
          res = await buildQuery(opts);
          continue;
        }
        if (missing === 'view' && opts.listingView) {
          listingViewRetryAt = retryAt;
          opts.listingView = false;
        } else if (missing === 'region' && opts.regionIndex) {
          regionListingRetryAt = retryAt;
          opts.regionIndex = false;
        } else if (missing === 'target' && opts.targetIndex) {
          targetRegionRetryAt = retryAt;
          opts.targetIndex = false;
        } else if (missing === 'country' && opts.countryIndex) {
          countryIndexRetryAt = retryAt;
          opts.countryIndex = false;
        } else {
          break;
        }
        res = await buildQuery(opts);
      }
      if (!res.error) {
        if (opts.listingView) listingViewRetryAt = 0;
        if (opts.regionIndex && regionListingFilter) regionListingRetryAt = 0;
        if (opts.targetIndex && targetScopeRequested) targetRegionRetryAt = 0;
        if (opts.countryIndex && explicitGeo) countryIndexRetryAt = 0;
        if (opts.city) cityColumnRetryAt = 0;
        if (opts.qualityTier) qualityTierRetryAt = 0;
        if (opts.effectivePosted) effectivePostedRetryAt = 0;
        if (opts.facetArrays && hasFacetArrayFilters) facetArraysRetryAt = 0;
        if (opts.specialtyColumns && hasSpecialtyFilters) specialtyColumnsRetryAt = 0;
        if (opts.s12Columns) s12ColumnsRetryAt = 0;
      }
      return { res, opts };
    };

    type ListingRawRow = {
      id?: number | string;
      region: string;
      direction: string;
      company: string;
      source_url?: string | null;
      job_url?: string | null;
      apply_url?: string | null;
      source_key?: string | null;
      [key: string]: unknown;
    };

    type DiversifiedPoolPayload = {
      ok: true;
      rows: ListingRawRow[];
      locationGroups: Map<number, CrossLocationGroup>;
      totalFolded: number;
      count: number | null;
      rawLength: number;
      unfoldedLength: number;
      droppedAggregators: number;
    } | {
      ok: false;
      error: { code?: string; message?: string; details?: unknown };
      count: number | null;
      opts: ListingQueryOptions;
    };

    let filteredJobs: ListingRawRow[] = [];
    let locationGroupByPrimaryId = new Map<number, CrossLocationGroup>();
    let foldedCount = 0;
    let hasMore = false;
    let exactTotal: number | null = null;
    let fallbackCount: number | null = null;
    let returnedJobRowsLen = 0;
    let summaryHeavyPromise: Promise<Map<number, SummaryHeavyFields> | null> | null = null;
    let poolHandled = false;

    if (useSegmentedDiversityPool) {
      const poolBlockIndex = Math.floor(offset / DIVERSE_POOL_BLOCK_SIZE);
      const poolBlockStart = poolBlockIndex * DIVERSE_POOL_BLOCK_SIZE;
      const poolRelOffset = offset - poolBlockStart;
      const poolKey = buildDiversityPoolKey(searchParams, poolBlockIndex);

      const pool = await getDiversifiedPoolCached<DiversifiedPoolPayload>(
        poolKey,
        async () => {
          const { res, opts } = await runQueryWithDowngrade({
            ...options,
            rangeStartOverride: poolBlockStart,
            rangeEndOverride: poolBlockStart + DIVERSE_POOL_BLOCK_SIZE,
          });
          if (res.error) {
            return { ok: false, error: res.error, count: res.count ?? null, opts };
          }
          const rawRows = [...((res.data ?? []) as unknown as ListingRawRow[])];
          const rawLength = rawRows.length;
          // If one or two batch-synced employers flooded the entire 1,000-row
          // slice, pull one supplemental 200-row slice excluding them so every
          // page in this block still surfaces diverse employers.
          const dominant = findDominantCompaniesInBlock(rawRows, 12, 15);
          if (dominant.length > 0) {
            const extraRes = await buildQuery({
              ...opts,
              excludeCompanies: dominant,
              rangeStartOverride: 0,
              rangeEndOverride: 200,
            });
            if (!extraRes.error && Array.isArray(extraRes.data) && extraRes.data.length > 0) {
              const seenIds = new Set<string>(rawRows.map((row) => String(row.id ?? '')));
              for (const row of extraRes.data as unknown as ListingRawRow[]) {
                const idKey = String(row.id ?? '');
                if (idKey && seenIds.has(idKey)) continue;
                if (idKey) seenIds.add(idKey);
                rawRows.push(row);
              }
            }
          }
          const cleanRows = excludeAggregators
            ? rawRows.filter((row) => !isBlockedAggregatorSource({
              company: row.company,
              sourceUrl: row.source_url,
              jobUrl: row.job_url,
              applyUrl: row.apply_url,
              sourceKey: row.source_key,
            }))
            : rawRows;
          const dropped = rawRows.length - cleanRows.length;
          const locMap = new Map<number, CrossLocationGroup>();
          let foldedTotal = 0;
          let preInterleave: ListingRawRow[] = cleanRows;
          if (foldCrossLocation) {
            const folded = foldCrossLocationJobs(cleanRows);
            preInterleave = folded.map((entry) => {
              const pid = Number(entry.primary.id);
              if (entry.locationGroup && Number.isFinite(pid)) locMap.set(pid, entry.locationGroup);
              foldedTotal += entry.collapsedCount;
              return entry.primary;
            });
          }
          const interleaved = interleavePagesByCompany(preInterleave, DIVERSE_POOL_UI_PAGE_SIZE, 2);
          return {
            ok: true,
            rows: interleaved,
            locationGroups: locMap,
            totalFolded: foldedTotal,
            count: res.count ?? null,
            rawLength,
            unfoldedLength: cleanRows.length,
            droppedAggregators: dropped,
          };
        },
        (val) => val.ok,
      );

      if (pool.ok) {
        const blockCoversSlice = poolRelOffset < pool.rows.length
          || pool.rawLength <= DIVERSE_POOL_BLOCK_SIZE;
        if (blockCoversSlice) {
          poolHandled = true;
          filteredJobs = pool.rows.slice(poolRelOffset, poolRelOffset + pageLimit).map((row) => ({ ...row }));
          locationGroupByPrimaryId = pool.locationGroups;
          foldedCount = pool.totalFolded;
          hasMore = poolRelOffset + pageLimit < pool.rows.length
            || pool.rawLength > DIVERSE_POOL_BLOCK_SIZE;
          const shortBlockTotal = pool.rawLength <= DIVERSE_POOL_BLOCK_SIZE && pool.droppedAggregators === 0
            ? poolBlockStart + pool.unfoldedLength
            : null;
          exactTotal = shortBlockTotal ?? (exactCountSafe && typeof pool.count === 'number' ? pool.count : null);
          fallbackCount = pool.count;
          returnedJobRowsLen = filteredJobs.length;
          summaryHeavyPromise = summaryLightProjection && filteredJobs.length > 0
            ? (liteSummary
              ? fetchSummarySkillChips(
                client,
                filteredJobs.map((job) => Number(job.id)).filter((id) => Number.isFinite(id)),
              )
              : fetchSummaryHeavyFields(
                client,
                filteredJobs.map((job) => Number(job.id)).filter((id) => Number.isFinite(id)),
              ))
            : null;
        }
      }
    }

    if (!poolHandled) {
      const { res: initialRes, opts: resolvedOptions } = await runQueryWithDowngrade(options);
      let result = initialRes;

      if (
        !result.error
        && searchPlan
        && searchPlan.allowBroadFallback
        && (result.data?.length ?? 0) === 0
        && (offset === 0 || (result.count ?? 0) === 0)
      ) {
        // If a strict word-boundary or compound search yielded 0 rows (e.g., partial
        // spelling like "micros" or an unlisted city name), retry once with a broader pass.
        const fallbackResult = await buildQuery({ ...resolvedOptions, broadSearchFallback: true });
        if (!fallbackResult.error && (fallbackResult.data?.length ?? 0) > 0) {
          result = fallbackResult;
        }
      }

      // If the canonical view is missing (rollback / rolling deploy), `sort=salary`
      // has no `has_salary` column to sort by. Say so instead of quietly falling
      // back to relevance and calling it success.
      if (!result.error && sort === 'salary' && !resolvedOptions.canonical) {
        return badRequest(
          'sort=salary 暂不可用：分类视图尚未就绪，请改用 sort=posted 或 sort=relevance',
          'SORT_UNAVAILABLE',
        );
      }

      const { data, error, count } = result;

      if (error) {
        console.error('Jobs listing query failed', {
          code: error.code,
          message: error.message,
          filters: { regions, directions, functions: canonical.functions, jobType: searchParams.get('job_type'), sponsorship, status, countries, continents, states: stateFilters.map((state) => `${state.country}:${state.token}`), hasSearch: Boolean(search), offset, canonicalKinds, modes: canonical.modes, bands: canonical.bands },
          canonical: resolvedOptions.canonical,
          indexes: {
            listingView: resolvedOptions.listingView,
            regionIndex: resolvedOptions.regionIndex,
            targetIndex: resolvedOptions.targetIndex,
            countryIndex: resolvedOptions.countryIndex,
          },
        });
        if (error.message.includes('Requested range not satisfiable')) {
          const detailsText = typeof error.details === 'string' ? error.details : '';
          const match = /only\s+(\d+)\s+rows?/i.exec(detailsText);
          const parsedTotal = typeof count === 'number' && Number.isFinite(count)
            ? count
            : match
              ? Number.parseInt(match[1], 10)
              : null;
          return {
            ok: true,
            body: {
              jobs: [],
              pagination: {
                offset,
                limit: pageLimit,
                returned: 0,
                total: parsedTotal ?? 0,
                total_is_estimate: parsedTotal === null,
                has_more: false,
              },
            },
          };
        }
        if (isStatementTimeout(error)) {
          // Surface a retryable condition instead of a generic 500 so the client
          // can offer "try again" rather than an empty result list. Not cached:
          // the next request should hit the database again.
          return listingFailure({ error: '岗位查询超时，请稍后重试', retryable: true }, 503);
        }
        throw new Error(`查询岗位失败: ${error.message}`);
      }

      const rawJobRows = (data ?? []) as unknown as ListingRawRow[];

      // Stage U4-4: when a large batch sync saturates the window with only
      // 5-6 companies, pull up to 2 lightweight supplemental slices excluding the
      // already-capped companies so the page honors cap=2 across >=10 distinct employers.
      if (applyQualityDiversity && !error && rawJobRows.length > 0) {
        const seenIds = new Set<string>(rawJobRows.map((row) => String(row.id ?? '')));
        const countByCompany = new Map<string, number>();
        const distinctDisplayByLower = new Map<string, string>();
        for (const row of rawJobRows) {
          const name = String(row.company ?? '').trim();
          if (!name) continue;
          const key = name.toLowerCase();
          countByCompany.set(key, (countByCompany.get(key) ?? 0) + 1);
          if (!distinctDisplayByLower.has(key)) distinctDisplayByLower.set(key, name);
        }
        const strictSlots = () => {
          let slots = 0;
          for (const cnt of countByCompany.values()) slots += Math.min(cnt, 2);
          return slots;
        };
        for (let round = 0; round < 2 && strictSlots() < pageLimit; round += 1) {
          const saturated: string[] = [];
          for (const [key, cnt] of countByCompany.entries()) {
            if (cnt >= 2) {
              const disp = distinctDisplayByLower.get(key);
              if (disp) saturated.push(disp);
            }
          }
          if (saturated.length === 0) break;
          const extraRes = await buildQuery({
            ...resolvedOptions,
            excludeCompanies: saturated,
            rangeEndOverride: offset + Math.max(pageLimit * 5, 120),
          });
          if (extraRes.error || !extraRes.data || extraRes.data.length === 0) break;
          const extraRows = extraRes.data as unknown as ListingRawRow[];
          let added = 0;
          for (const row of extraRows) {
            const idKey = String(row.id ?? '');
            if (idKey && seenIds.has(idKey)) continue;
            if (idKey) seenIds.add(idKey);
            rawJobRows.push(row);
            added += 1;
            const name = String(row.company ?? '').trim();
            if (name) {
              const key = name.toLowerCase();
              countByCompany.set(key, (countByCompany.get(key) ?? 0) + 1);
              if (!distinctDisplayByLower.has(key)) distinctDisplayByLower.set(key, name);
            }
          }
          if (added === 0) break;
        }
      }
      const jobRows = excludeAggregators
        ? rawJobRows.filter((row) => !isBlockedAggregatorSource({
          company: row.company,
          sourceUrl: row.source_url,
          jobUrl: row.job_url,
          applyUrl: row.apply_url,
          sourceKey: row.source_key,
        }))
        : rawJobRows;
      const droppedAggregators = rawJobRows.length - jobRows.length;
      // Kick off the heavy summary fields now so they overlap the logo and
      // employer-metadata reads below; they are attached just before rendering.
      summaryHeavyPromise = summaryLightProjection
        ? (liteSummary
          ? fetchSummarySkillChips(
            client,
            jobRows.map((job) => Number(job.id)).filter((id) => Number.isFinite(id)),
          )
          : fetchSummaryHeavyFields(
            client,
            jobRows.map((job) => Number(job.id)).filter((id) => Number.isFinite(id)),
          ))
        : null;
      let heavyFieldsCache: Map<number, SummaryHeavyFields> | null = null;
      if (applyReadyFirst && summaryHeavyPromise) {
        heavyFieldsCache = await summaryHeavyPromise;
        if (heavyFieldsCache) {
          for (const job of jobRows) {
            const extra = heavyFieldsCache.get(Number(job.id));
            if (extra) Object.assign(job, extra);
          }
        }
      }
      const rankedRows = searchPlan
        ? rankJobSearchRows(jobRows, searchPlan, sort)
        : jobRows;
      const orderedBase = applyReadyFirst && (!summaryLightProjection || Boolean(heavyFieldsCache))
        ? demoteIncompleteJobs(rankedRows)
        : rankedRows;
      const orderedRows = applyQualityDiversity
        ? diversifyPageByCompany(orderedBase, 2)
        : orderedBase;
      let finalOrderedRows = orderedRows;
      if (foldCrossLocation) {
        const folded = foldCrossLocationJobs(orderedRows);
        finalOrderedRows = folded.map((entry) => {
          const pid = Number(entry.primary.id);
          if (entry.locationGroup && Number.isFinite(pid)) {
            locationGroupByPrimaryId.set(pid, entry.locationGroup);
          }
          foldedCount += entry.collapsedCount;
          return entry.primary;
        });
      }
      hasMore = finalOrderedRows.length > pageLimit
        || rawJobRows.length > fetchLimit;
      filteredJobs = finalOrderedRows.slice(0, pageLimit);

      // A short page proves the exact total without a COUNT(*) over the whole
      // index. Otherwise an indexable query already carries the exact count from
      // PostgREST; only the scan-prone queries keep the planner estimate.
      const shortPageTotal = rawJobRows.length <= fetchLimit && droppedAggregators === 0
        ? offset + jobRows.length
        : null;
      exactTotal = shortPageTotal ?? (exactCountSafe && typeof count === 'number' ? count : null);
      fallbackCount = count ?? null;
      returnedJobRowsLen = jobRows.length;
    }

    // 为每个岗位添加分类信息和 logo，以及企业画像（带 10 分钟内存缓存并并行查询）
    const companies = [...new Set(filteredJobs.map((job) => String((job as { company?: unknown }).company || '')).filter(Boolean))];
    const missingLogos = companies.filter((company) => !localLogosCache[company]);
    const nowMs = Date.now();
    const companyMeta = new Map<string, CompanyMetaRow>();
    const missingMetaCompanies: string[] = [];
    for (const name of companies) {
      const cached = companyMetaCache.get(name);
      if (cached && cached.expiresAt > nowMs) {
        if (cached.value) companyMeta.set(name, cached.value);
      } else {
        missingMetaCompanies.push(name);
      }
    }

    const [storedLogos, fetchedMasters, curatedMap] = await Promise.all([
      missingLogos.length > 0
        ? fetchStoredCompanyLogos(client, missingLogos)
        : Promise.resolve(new Map<string, string>()),
      missingMetaCompanies.length > 0
        ? fetchCompanyMasters(client, missingMetaCompanies)
        : Promise.resolve([] as CompanyMasterRow[]),
      missingMetaCompanies.length > 0
        ? loadCuratedCompanyOverrides(client)
        : Promise.resolve(null as Map<string, CuratedCompanyRow> | null),
    ]);

    for (const [companyName, logoUrl] of storedLogos) {
      if (!localLogosCache[companyName]) localLogosCache[companyName] = logoUrl;
    }

    if (missingMetaCompanies.length > 0) {
      const expiresAt = Date.now() + COMPANY_META_CACHE_TTL_MS;
      const freshByName = new Map<string, CompanyMetaRow>();
      for (const row of fetchedMasters) {
        if (!row.name) continue;
        freshByName.set(row.name, {
          short_desc: row.description?.trim() || null,
          industry: row.industry?.trim() || null,
          headquarters: row.hq_country?.trim() || null,
          employee_range: row.size_band?.trim() || null,
          listed_status: row.listed_status ?? null,
          ticker: row.ticker ?? null,
          exchange: row.exchange ?? null,
          employees: typeof row.employees === 'number' ? row.employees : null,
          website: row.website ?? null,
          domain: row.domain ?? null,
        });
      }
      for (const name of missingMetaCompanies) {
        const current = freshByName.get(name);
        const override = curatedMap?.get(name);
        const merged: CompanyMetaRow | null = override
          ? {
              short_desc: override.short_desc?.trim() || current?.short_desc || null,
              industry: override.industry?.trim() || current?.industry || null,
              headquarters: override.headquarters?.trim() || current?.headquarters || null,
              employee_range: current?.employee_range ?? null,
              listed_status: current?.listed_status ?? null,
              ticker: current?.ticker ?? null,
              exchange: current?.exchange ?? null,
              employees: current?.employees ?? null,
              website: current?.website ?? null,
              domain: current?.domain ?? null,
            }
          : (current ?? null);
        setCompanyMetaCached(name, merged, expiresAt);
        if (merged) companyMeta.set(name, merged);
      }
    }

    if ((!applyReadyFirst || poolHandled) && summaryHeavyPromise) {
      const heavyFields = await summaryHeavyPromise;
      if (heavyFields) {
        for (const job of filteredJobs) {
          const extra = heavyFields.get(Number(job.id));
          if (extra) Object.assign(job, extra);
        }
      }
    }

    const jobsWithLogo = filteredJobs.map((job) => {
      const sanitizedJob = sanitizeJobContent(job);
      if (!isDisplayableJobDescription(sanitizedJob.description)) sanitizedJob.description = null;
      // Historical collection rows did not record provenance. Keep them
      // searchable for continuity, but do not present their salary, deadline
      // or location as candidate-facing facts until a verified source arrives.
      const visibleSalary = isVerifiedField(sanitizedJob.salary_range, typeof sanitizedJob.salary_source === 'string' ? sanitizedJob.salary_source : null);
      const deadlineSourceType: string | null = sanitizedJob.field_evidence && typeof sanitizedJob.field_evidence === 'object' && !Array.isArray(sanitizedJob.field_evidence)
        && typeof (sanitizedJob.field_evidence as Record<string, unknown>).source_type === 'string'
        ? (sanitizedJob.field_evidence as Record<string, unknown>).source_type as string
        : null;
      const visibleDeadline = isVerifiedField(sanitizedJob.valid_through, typeof sanitizedJob.deadline_source === 'string' ? sanitizedJob.deadline_source : null)
        && isDisplayableJobDeadline(sanitizedJob.valid_through, typeof sanitizedJob.deadline_source === 'string' ? sanitizedJob.deadline_source : null, deadlineSourceType);
      const cleanedRegion = cleanJobLocation(typeof sanitizedJob.region === 'string' ? sanitizedJob.region : null);
      const visibleLocation = Boolean(cleanedRegion) && isVerifiedField(
        cleanedRegion,
        typeof sanitizedJob.location_source === 'string' ? sanitizedJob.location_source : null,
      );
      // The card is the site's primary surface now, so the server computes exactly
      // what it renders. The raw requirements blob is stripped below: the browser
      // only receives the three skill chips it needs.
      const cardSource = sanitizedJob as unknown as {
        id: number;
        title: string | null;
        company: string | null;
        sponsorship: string | null;
        job_type: string | null;
        employment_type: string | null;
        employment_category: string | null;
        experience_min_years: number | null;
        experience_max_years: number | null;
        salary_range: string | null;
        posted_at: string | null;
        first_seen_at: string | null;
        created_at: string | null;
        job_url: string | null;
        apply_url: string | null;
        source_url: string | null;
        requirements_structured: { facets?: { skills?: unknown } } | null;
        field_evidence: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
      };
      const card = buildJobCardModel({
        id: cardSource.id,
        title: cardSource.title,
        company: cardSource.company,
        region: visibleLocation ? cleanedRegion : null,
        sponsorship: cardSource.sponsorship,
        employment_type: cardSource.employment_type,
        employment_category: cardSource.employment_category,
        experience_min_years: cardSource.experience_min_years,
        experience_max_years: cardSource.experience_max_years,
        salary_range: visibleSalary ? cardSource.salary_range : null,
        posted_at: cardSource.posted_at,
        first_seen_at: cardSource.first_seen_at,
        created_at: cardSource.created_at,
        job_url: cardSource.job_url,
        apply_url: cardSource.apply_url,
        source_url: cardSource.source_url,
        requirements_structured: cardSource.requirements_structured,
        field_evidence: cardSource.field_evidence,
      });
      const { requirements_structured: _rawStructured, ...jobWithoutRawStructure } = sanitizedJob;
      const jobForResponse = summaryOnly
        ? withoutSummaryNoise(jobWithoutRawStructure, liteSummary)
        : jobWithoutRawStructure;
      const meta = companyMeta.get(String(job.company ?? ''));
      const logos = resolveDisplayLogoUrls(
        job.company,
        typeof job.job_url === 'string' ? job.job_url : null,
        localLogosCache[job.company] || null,
        // 只让"抓取管线验证过的域名/官网"参与 favicon 兜底：不再用公司名拼 .com
        meta?.domain ?? null,
        meta?.website ?? null,
      );
      const companyCountry = typeof sanitizedJob.country_code === 'string' ? sanitizedJob.country_code : null;
      const companySponsorRecord = lookupCompanySponsorship(
        sponsorIndex,
        typeof (job as { company_id?: unknown }).company_id === 'number' ? (job as { company_id?: number }).company_id : null,
        typeof job.company === 'string' ? job.company : null,
        companyCountry,
      );
      const cardV2 = buildJobCardV2({
        id: cardSource.id,
        title: cardSource.title,
        company: cardSource.company,
        region: visibleLocation ? cleanedRegion : null,
        city: visibleLocation && typeof (sanitizedJob as { city?: unknown }).city === 'string'
          ? (sanitizedJob as { city?: string }).city
          : null,
        country_code: companyCountry,
        sponsorship: cardSource.sponsorship,
        company_sponsorship_history: toCompanySponsorshipHistory(companySponsorRecord),
        employment_kind: (sanitizedJob as { employment_kind?: string | null }).employment_kind ?? null,
        job_type: cardSource.job_type,
        employment_type: cardSource.employment_type,
        employment_category: cardSource.employment_category,
        experience_min_years: cardSource.experience_min_years,
        experience_max_years: cardSource.experience_max_years,
        salary_range: visibleSalary ? cardSource.salary_range : null,
        posted_at: cardSource.posted_at,
        first_seen_at: cardSource.first_seen_at,
        created_at: cardSource.created_at,
        job_url: cardSource.job_url,
        apply_url: cardSource.apply_url,
        source_url: cardSource.source_url,
        requirements_structured: cardSource.requirements_structured,
        field_evidence: cardSource.field_evidence,
        workplace_type: (sanitizedJob as { workplace_type?: string | null }).workplace_type ?? null,
        is_active: sanitizedJob.is_active !== false,
        company_meta: {
          name: String(job.company ?? ''),
          short_desc: meta?.short_desc ?? null,
          industry: meta?.industry ?? null,
          headquarters: meta?.headquarters ?? null,
          employee_range: meta?.employee_range ?? null,
          // 0183 employer profile. Missing/未迁移 rows keep the documented
          // defaults (unknown / null) so an old caller never sees a hole.
          listed_status: meta?.listed_status ?? null,
          ticker: meta?.ticker ?? null,
          exchange: meta?.exchange ?? null,
          employees: meta?.employees ?? null,
          website: meta?.website ?? null,
          logo_url: logos.logo_url,
          logo_fallback_url: logos.logo_fallback_url,
        },
      });
      // U8-5: when the list card hides a salary (e.g. non-local foreign currency
      // reference from a multi-region JD, or rejected stipend/truncation), omit
      // `salary_range` on the list projection too so the frontend never falls back
      // to displaying raw foreign-currency text on the list card. Detail endpoint
      // (`/api/jobs/[id]`) retains `salary_range` with an explicit reference badge.
      const listSalaryRange = visibleSalary && cardV2.salary ? sanitizedJob.salary_range : null;
      // Stage S10-1: When a posting publishes no official salary, attach a clearly
      // separated peer statistical estimate (P25–P75) from our own catalogue so
      // list cards can show an explicitly-labelled "Est." range without ever
      // fabricating or mutating official `salary_range` / `card_v2.salary`.
      let listSalaryBenchmark = null;
      if (!listSalaryRange && salaryBenchmarkCatalog.byKey.size > 0) {
        const rawTracks = (sanitizedJob as { specialty_tags?: unknown }).specialty_tags;
        const specialtyTracks = Array.isArray(rawTracks) && rawTracks.length > 0
          ? rawTracks.filter((t): t is string => typeof t === 'string')
          : classifyJobSpecialty({ title: cardSource.title }).tracks;
        const rawFn = (sanitizedJob as { job_function?: unknown }).job_function;
        const resolvedFn = typeof rawFn === 'string' && rawFn.trim() && rawFn !== 'unknown'
          ? rawFn
          : classifyJobFunction(cardSource.title).jobFunction;
        listSalaryBenchmark = lookupSalaryBenchmarkFromCatalog(
          salaryBenchmarkCatalog,
          {
            company: cardSource.company,
            direction: typeof job.direction === 'string' ? job.direction : null,
            job_function: resolvedFn,
            specialty_tags: specialtyTracks,
            country_code: companyCountry,
            experience_min_years: cardSource.experience_min_years,
            employment_kind: cardV2.employment ?? null,
            title: cardSource.title,
          },
          { requireCountryMatch: true },
        );
      }
      return {
        ...jobForResponse,
        // The legacy card model is superseded by card_v2 (the workspace reads
        // card_v2 first). Keep it for non-summary callers, but a summary grid
        // does not need two copies of the same card.
        ...(summaryOnly ? {} : { card }),
        card_v2: cardV2,
        // T1: the canonical employment kind on the row itself, resolved by the
        // same resolver as the card chip so a client never re-derives it from
        // `job_type`. `unknown` is kept here because it is a real `?kind=`
        // filter value; the card chip hides it since it has nothing to say.
        employment_kind: cardV2.employment ?? 'unknown',
        salary_range: listSalaryRange,
        ...(listSalaryBenchmark ? { salary_benchmark: listSalaryBenchmark } : {}),
        valid_through: visibleDeadline ? sanitizedJob.valid_through : null,
        region: visibleLocation ? cleanedRegion : null,
        region_verified: visibleLocation,
        ...(summaryOnly && !liteSummary ? { description: compactListDescription(sanitizedJob.description) } : {}),
        ...(liteSummary ? {} : { region_category: visibleLocation ? getRegionCategory(cleanedRegion) : null }),
        direction_category: getDirectionCategory(job.direction),
        ...(!liteSummary ? { needs_detail: jobReadinessTier(cardSource) === 0 } : {}),
        ...(locationGroupByPrimaryId.has(Number(job.id))
          ? { location_group: locationGroupByPrimaryId.get(Number(job.id)) }
          : {}),
        ...logos,
      };
    });

    return {
      ok: true,
      body: {
        jobs: jobsWithLogo,
        pagination: {
          offset,
          limit: pageLimit,
          returned: jobsWithLogo.length,
          ...(foldCrossLocation ? { folded_count: foldedCount } : {}),
          total: Math.max(exactTotal ?? fallbackCount ?? 0, offset + returnedJobRowsLen),
          total_is_estimate: exactTotal === null,
          // The planner has no statistics for the derived market column, so its
          // estimate for a market filter is unreliable (it falls back to the
          // default 0.5% selectivity). Tell the client to show only the page
          // number instead of a misleading count.
          // A subdivision pick is an ILIKE over `region`, which has no usable
          // statistics either (measured: estimate 1 while the page returned 2).
          total_is_unknown: exactTotal === null && (regionListingFilter !== null || stateFilters.length > 0),
          has_more: hasMore,
        },
      },
    };
}

/**
 * GET /api/jobs — public job listing.
 *
 * Access is checked per request (the cached payload must never leak to an
 * anonymous caller), then the normalized query is served from a
 * stale-while-revalidate cache. The payload carries no per-user fields, so hits
 * are shared across users; failures are not cached. See
 * `@/lib/jobs-list-cache` for the key normalization, single-flight, background
 * refresh and eviction rules.
 *
 * The response says which phase served it:
 *   - `X-Jobs-Cache: hit` — fresh entry, no database work;
 *   - `X-Jobs-Cache: stale` — previous payload returned immediately while one
 *     refresh runs in the background, with `X-Jobs-Cache-Age: <seconds>`;
 *   - `X-Jobs-Cache: miss` — blocked on a computation (cold key or the stale
 *     window was exhausted).
 * Only public catalogue data is stored; the access check above still runs on
 * every request, and nothing user-specific is ever cached.
 */
function quotePostgrestInValues(names: ReadonlyArray<string>, maxCount: number): string[] {
  const out: string[] = [];
  for (const name of names) {
    if (out.length >= maxCount) break;
    const trimmed = name.trim();
    if (!trimmed || /["()\r\n]/.test(trimmed)) continue;
    out.push(`"${trimmed}"`);
  }
  return out;
}

export async function GET(request: NextRequest) {
  try {
    // 决策 D2 + Stage P3-2：管理员全量放行；已登录普通用户施加宽松防拖库频控与 2,000 偏移上限；
    // 未登录访客仅放行前 20 条真实岗位（按 IP 限流），第 21 条起返回 401 AUTH_REQUIRED 引导登录。
    const access = await resolveJobAccessIdentity(request);
    let isGuestPreview = false;
    let effectiveParams = request.nextUrl.searchParams;
    if (access.kind === 'denied') {
      if (!isGuestJobBrowseEnabled()) return access.response;
      const guestWindow = resolveGuestListWindow(request.nextUrl.searchParams);
      if (!guestWindow.allowed) return access.response;
      const limited = await enforceGuestJobRateLimit(request, 'list');
      if (limited) return limited;
      isGuestPreview = true;
      effectiveParams = guestWindow.clampedParams;
    } else if (access.kind === 'user') {
      const maxUserOffset = resolveMaxListingOffset('user');
      const requestedOffset = extractRequestedListingOffset(request.nextUrl.searchParams);
      if (requestedOffset !== null && requestedOffset > maxUserOffset) {
        return NextResponse.json(
          {
            error: `单次筛选最多浏览前 ${maxUserOffset.toLocaleString('en-US')} 条岗位，请使用国家、专精或关键词条件缩小范围`,
            code: 'INVALID_PAGE',
            max_offset: maxUserOffset,
            max_browsable: maxUserOffset,
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        );
      }
      const limited = await enforceAuthJobRateLimit(access.userId, 'list');
      if (limited) return limited;
    }

    const searchParams = effectiveParams;
    const cacheKey = buildJobsListCacheKey(searchParams);
    const startedAt = Date.now();
    // A background refresh may outlive this request, so it gets its own copy of
    // the query parameters instead of reading the request's object afterwards.
    const loadListing = () => computeJobsList(new URLSearchParams(searchParams));
    const lookup = await getJobsListCached(cacheKey, loadListing, (outcome) => outcome.ok);
    const outcome = lookup.value;
    // One line per recomputed listing (a cold key, or one stale window per
    // key): this is the number to watch when the first screen is slow again,
    // and it proves a burst of requests produced a single query.
    // Request-local failures are excluded: they were not stored.
    if (outcome.ok && lookup.status === 'miss' && !lookup.coalesced) {
      console.info('[jobs-list] recomputed listing', {
        ms: Date.now() - startedAt,
        key: cacheKey.slice(0, 240),
      });
    }
    // A stale serve returns instantly; log one line when it also starts the
    // background refresh, so a slow first screen can be told apart from a
    // request that never reached the database.
    if (lookup.status === 'stale' && lookup.revalidating) {
      console.info('[jobs-list] served stale listing, refreshing in background', {
        ms: Date.now() - startedAt,
        ageSeconds: Math.floor((lookup.ageMs ?? 0) / 1000),
        key: cacheKey.slice(0, 240),
      });
    }

    if (!outcome.ok) {
      return NextResponse.json(outcome.body, {
        status: outcome.status,
        headers: { 'Cache-Control': outcome.cacheControl },
      });
    }

    const maxBrowsableForIdentity = isGuestPreview
      ? 20
      : access.kind === 'user'
        ? resolveMaxListingOffset('user')
        : resolveMaxListingOffset('admin');
    const maxOffsetForIdentity = isGuestPreview ? 0 : maxBrowsableForIdentity;

    const responseBody = outcome.body && typeof outcome.body === 'object' && 'pagination' in outcome.body
      ? {
          ...outcome.body,
          pagination: {
            ...(outcome.body as { pagination: Record<string, unknown> }).pagination,
            ...(isGuestPreview ? { has_more: false } : {}),
            max_offset: maxOffsetForIdentity,
            max_browsable: maxBrowsableForIdentity,
          },
        }
      : outcome.body;

    return NextResponse.json(responseBody, {
      headers: {
        // Catalogue data is not user-specific, but the endpoint still requires
        // auth: `private` keeps intermediaries from serving one user's cached
        // copy to an anonymous visitor, while `max-age=5` lets the browser
        // reuse it for a moment.
        'Cache-Control': 'private, max-age=5',
        'X-Jobs-Cache': lookup.status,
        ...(isGuestPreview ? { 'X-Guest-Preview': '1' } : {}),
        // How old the served payload is. Only meaningful (and only sent) for a
        // stale serve: it is what tells "refresh is running, data is N s old".
        ...(lookup.status === 'stale'
          ? { 'X-Jobs-Cache-Age': String(Math.max(0, Math.floor((lookup.ageMs ?? 0) / 1000))) }
          : {}),
        // This request joined another request's in-flight load instead of
        // querying the database again.
        ...(lookup.coalesced ? { 'X-Jobs-Cache-Coalesced': '1' } : {}),
      },
    });
  } catch (error) {
    console.error('Error fetching jobs:', error);
    return NextResponse.json(
      { error: '获取岗位列表失败' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsWrite);
    if (permissionError) return permissionError;
    const client = getSupabaseClient();
    const body = await request.json();

    const requiredFields = ['title', 'company', 'region', 'direction', 'audience'] as const;
    if (requiredFields.some((field) => typeof body[field] !== 'string' || !body[field].trim())) {
      return NextResponse.json({ error: '岗位名称、公司、地区、方向、受众均为必填项' }, { status: 400 });
    }

    const { data: duplicate } = await client
      .from(jobReadTable())
      .select('id, title, company')
      .ilike('title', body.title.trim())
      .ilike('company', body.company.trim())
      .limit(1)
      .maybeSingle();
    if (duplicate) {
      return NextResponse.json({ error: '岗位已存在', duplicate }, { status: 409 });
    }

    // 自动检测 sponsorship
    const description = body.description || '';
    const requirements = body.requirements || '';
    const fullText = description + ' ' + requirements;
    const sponsorship = detectSponsorship(fullText);

    const normalizedBody = Object.fromEntries(
      Object.entries(body).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]),
    );
    const { data, error } = await client
      .from(jobWriteTable())
      .insert({ ...normalizedBody, sponsorship })
      .select()
      .single();

    if (error) {
      throw new Error(`创建岗位失败: ${error.message}`);
    }

    await recordAdminAuditEvent({
      request,
      action: 'job.create',
      resourceType: 'job',
      resourceId: data.id,
      afterData: data,
    });

    return NextResponse.json({ job: data });
  } catch (error) {
    console.error('Error creating job:', error);
    await recordAdminAuditFailure({ request, action: 'job.create', resourceType: 'job', error });
    return NextResponse.json(
      { error: '创建岗位失败' },
      { status: 500 }
    );
  }
}
