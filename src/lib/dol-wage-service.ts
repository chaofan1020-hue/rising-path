/**
 * Official US DOL Prevailing Wage (Level I-IV) & Certified H-1B LCA Actual Wage Service (Stage U7-3A).
 *
 * Reads verified federal data from `public.dol_wage_benchmarks` (populated from
 * US DOL OFLC Wage Year 2026-2027 `ALC_Export.csv` and DOL OFLC LCA FY2025-FY2026
 * Certified H-1B/H-1B1/E-3 disclosures).
 *
 * Design guarantees:
 * - Zero LLM calls, zero fabricated figures, strictly US (`country_code === 'US'`) & USD only.
 * - Market-level rows (`track_state` / `track_us`, ~1,200 rows) are cached in memory for 30 min
 *   so non-employer fallbacks incur 0 DB round-trips.
 * - Employer-specific LCA wage rows (`employer_track_state` / `employer_track_us`) use an indexed
 *   lookup with 15-min LRU caching and gracefully degrade to market-level DOL Level I-IV.
 * - Missing-table safe (`42P01` / `PGRST205` returns null).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type DolWageScope = 'employer_track_state' | 'employer_track_us' | 'track_state' | 'track_us';
export type DolWageLevelTier = 'Level I' | 'Level II' | 'Level III' | 'Level IV';
export type PublishedVsDolLevel = 'below_l1' | 'meets_l1' | 'meets_l2' | 'meets_l3' | 'meets_l4';

export interface DolWageBenchmarkRow {
  scope_type: DolWageScope;
  company_id: number | null;
  track_key: string;
  soc_code: string;
  soc_title: string;
  state_code: string;
  pw_level_1: number | null;
  pw_level_2: number | null;
  pw_level_3: number | null;
  pw_level_4: number | null;
  lca_actual_p25: number | null;
  lca_actual_p50: number | null;
  lca_actual_p75: number | null;
  lca_sample_size: number;
  dominant_wage_level: DolWageLevelTier | null;
  wage_year: string;
  lca_fiscal_years: string[];
  source_name: string;
  source_url: string;
}

export interface DolWageIntelligence {
  scope: DolWageScope;
  trackKey: string;
  socCode: string;
  socTitle: string;
  stateCode: string;
  currency: 'USD';
  wageYear: string;
  pwLevel1: number | null;
  pwLevel2: number | null;
  pwLevel3: number | null;
  pwLevel4: number | null;
  lcaActualP25: number | null;
  lcaActualP50: number | null;
  lcaActualP75: number | null;
  lcaSampleSize: number;
  dominantWageLevel: DolWageLevelTier | null;
  lcaFiscalYears: string[];
  publishedVsDolLevel: PublishedVsDolLevel | null;
  sourceName: string;
  sourceUrl: string;
}

const US_STATE_CODES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL',
  'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH',
  'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
]);

const US_STATE_NAME_TO_CODE: ReadonlyArray<[RegExp, string]> = [
  [/\bcalifornia\b/i, 'CA'],
  [/\bnew\s+york\b/i, 'NY'],
  [/\btexas\b/i, 'TX'],
  [/\bwashington\s*,?\s*d\.?\s*c\.?\b|\bdistrict\s+of\s+columbia\b/i, 'DC'],
  [/\bwashington\b/i, 'WA'],
  [/\bmassachusetts\b/i, 'MA'],
  [/\billinois\b/i, 'IL'],
  [/\bnew\s+jersey\b/i, 'NJ'],
  [/\bvirginia\b/i, 'VA'],
  [/\bgeorgia\b/i, 'GA'],
  [/\bnorth\s+carolina\b/i, 'NC'],
  [/\bpennsylvania\b/i, 'PA'],
  [/\bflorida\b/i, 'FL'],
  [/\bcolorado\b/i, 'CO'],
  [/\bmichigan\b/i, 'MI'],
  [/\bohio\b/i, 'OH'],
  [/\bminnesota\b/i, 'MN'],
  [/\bmaryland\b/i, 'MD'],
  [/\barizona\b/i, 'AZ'],
  [/\boregon\b/i, 'OR'],
  [/\bconnecticut\b/i, 'CT'],
  [/\butah\b/i, 'UT'],
  [/\btennessee\b/i, 'TN'],
  [/\bindiana\b/i, 'IN'],
  [/\bmissouri\b/i, 'MO'],
  [/\bwisconsin\b/i, 'WI'],
  [/\bnevada\b/i, 'NV'],
  [/\bdelaware\b/i, 'DE'],
  [/\bsouth\s+carolina\b/i, 'SC'],
  [/\balabama\b/i, 'AL'],
  [/\bkentucky\b/i, 'KY'],
  [/\blouisiana\b/i, 'LA'],
  [/\boklahoma\b/i, 'OK'],
  [/\biowa\b/i, 'IA'],
  [/\bkansas\b/i, 'KS'],
  [/\bnebraska\b/i, 'NE'],
  [/\barkansas\b/i, 'AR'],
  [/\bnew\s+mexico\b/i, 'NM'],
  [/\bidaho\b/i, 'ID'],
  [/\bhawaii\b/i, 'HI'],
  [/\brhode\s+island\b/i, 'RI'],
  [/\bnew\s+hampshire\b/i, 'NH'],
  [/\bmaine\b/i, 'ME'],
  [/\bmontana\b/i, 'MT'],
  [/\bvermont\b/i, 'VT'],
  [/\bwest\s+virginia\b/i, 'WV'],
  [/\bmississippi\b/i, 'MS'],
  [/\balaska\b/i, 'AK'],
  [/\bnorth\s+dakota\b/i, 'ND'],
  [/\bsouth\s+dakota\b/i, 'SD'],
  [/\bwyoming\b/i, 'WY'],
];

const US_MAJOR_CITY_TO_STATE: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:san\s+francisco|san\s+jose|palo\s+alto|mountain\s+view|menlo\s+park|cupertino|sunnyvale|santa\s+clara|redwood\s+city|los\s+angeles|san\s+diego|irvine|oakland|santa\s+monica)\b/i, 'CA'],
  [/\b(?:new\s+york\s+city|manhattan|brooklyn|nyc)\b/i, 'NY'],
  [/\b(?:seattle|bellevue|redmond|kirkland)\b/i, 'WA'],
  [/\b(?:austin|dallas|houston|plano|san\s+antonio)\b/i, 'TX'],
  [/\b(?:boston|cambridge|somerville|waltham)\b/i, 'MA'],
  [/\b(?:chicago|evanston)\b/i, 'IL'],
  [/\b(?:atlanta)\b/i, 'GA'],
  [/\b(?:denver|boulder)\b/i, 'CO'],
  [/\b(?:miami|tampa|orlando)\b/i, 'FL'],
  [/\b(?:philadelphia|pittsburgh)\b/i, 'PA'],
  [/\b(?:charlotte|raleigh|durham)\b/i, 'NC'],
  [/\b(?:minneapolis|st\.?\s*paul)\b/i, 'MN'],
  [/\b(?:phoenix|scottsdale|tempe)\b/i, 'AZ'],
  [/\b(?:portland)\b/i, 'OR'],
  [/\b(?:detroit|ann\s+arbor)\b/i, 'MI'],
  [/\b(?:salt\s+lake\s+city|lehi)\b/i, 'UT'],
  [/\b(?:nashville)\b/i, 'TN'],
  [/\b(?:baltimore|bethesda)\b/i, 'MD'],
  [/\b(?:mclean|reston|arlington|herndon|tysons)\b/i, 'VA'],
  [/\b(?:jersey\s+city|hoboken|princeton)\b/i, 'NJ'],
  [/\b(?:stamford|greenwich|new\s+haven)\b/i, 'CT'],
];

/**
 * Deterministically extract a 2-letter US state code from structured/raw location strings.
 */
export function extractUsStateCode(region?: string | null, city?: string | null): string | null {
  const combined = [region, city].filter((s) => typeof s === 'string' && s.trim()).join(' | ');
  if (!combined) return null;

  // 1. Explicit ", CA" or "- NY" or "(TX)" abbreviation pattern (case-sensitive 2-letter uppercase)
  const abbrMatches = combined.matchAll(/(?:,\s*|\s[-–—]\s|\(\s*)([A-Z]{2})(?=\b|\s|$|,|\)|;)/g);
  for (const m of abbrMatches) {
    const code = m[1];
    if (code !== 'US' && US_STATE_CODES.has(code)) return code;
  }

  // 2. Full US state name
  for (const [re, code] of US_STATE_NAME_TO_CODE) {
    if (re.test(combined)) return code;
  }

  // 3. Major unambiguous US hub city
  for (const [re, code] of US_MAJOR_CITY_TO_STATE) {
    if (re.test(combined)) return code;
  }

  return null;
}

const DIRECTION_LABEL_TO_CODE: Record<string, string> = {
  sde: 'sde',
  'software engineering': 'sde',
  'ml/ai': 'ml_ai',
  ml_ai: 'ml_ai',
  data: 'data',
  pm: 'pm',
  quant: 'quant',
  finance: 'finance',
  'ibd/s&t': 'ibd_st',
  ibd_st: 'ibd_st',
  consulting: 'consulting',
  risk: 'risk',
  mkt: 'mkt',
  marketing: 'mkt',
  legal: 'legal',
};

const VALID_FUNCTIONS = new Set([
  'engineering', 'data', 'product_design', 'finance', 'marketing',
  'sales', 'operations', 'legal', 'hr', 'healthcare', 'education', 'admin', 'trades',
]);

export function resolveDolTrackKeys(input: {
  direction_code?: string | null;
  direction?: string | null;
  job_function?: string | null;
}): string[] {
  const out: string[] = [];
  const push = (k: string) => {
    if (k && !out.includes(k)) out.push(k);
  };

  const dc = String(input.direction_code ?? '').trim().toLowerCase();
  if (dc && dc !== 'unknown' && DIRECTION_LABEL_TO_CODE[dc]) {
    push(DIRECTION_LABEL_TO_CODE[dc]);
  }
  const dir = String(input.direction ?? '').trim().toLowerCase();
  if (dir && dir !== 'unknown' && DIRECTION_LABEL_TO_CODE[dir]) {
    push(DIRECTION_LABEL_TO_CODE[dir]);
  }
  const fn = String(input.job_function ?? '').trim().toLowerCase();
  if (fn && VALID_FUNCTIONS.has(fn)) {
    push(`fn:${fn}`);
  }
  return out;
}

/**
 * Evaluate where an employer's published USD annual salary sits relative to
 * official US DOL OFLC Prevailing Wage Levels I-IV.
 * Uses the published midpoint (or upper bound if single-value) conservatively.
 */
export function evaluatePublishedSalaryVsDolLevels(
  publishedAnnualUsd: number | null | undefined,
  levels: {
    pwLevel1?: number | null;
    pwLevel2?: number | null;
    pwLevel3?: number | null;
    pwLevel4?: number | null;
  },
): PublishedVsDolLevel | null {
  if (typeof publishedAnnualUsd !== 'number' || !Number.isFinite(publishedAnnualUsd) || publishedAnnualUsd <= 0) {
    return null;
  }
  const { pwLevel1: l1, pwLevel2: l2, pwLevel3: l3, pwLevel4: l4 } = levels;
  if (!l1 || l1 <= 0) return null;
  if (l4 && publishedAnnualUsd >= l4) return 'meets_l4';
  if (l3 && publishedAnnualUsd >= l3) return 'meets_l3';
  if (l2 && publishedAnnualUsd >= l2) return 'meets_l2';
  if (publishedAnnualUsd >= l1) return 'meets_l1';
  return 'below_l1';
}

/* ----------------------------------------------------- Caching & DB Lookup */

const MARKET_CACHE_TTL_MS = 30 * 60 * 1000;
const EMPLOYER_CACHE_TTL_MS = 15 * 60 * 1000;
const EMPLOYER_CACHE_MAX = 600;

let marketCache: { at: number; byKey: Map<string, DolWageBenchmarkRow> } | null = null;
let marketInFlight: Promise<Map<string, DolWageBenchmarkRow>> | null = null;
const employerCache = new Map<string, { at: number; rows: DolWageBenchmarkRow[] }>();

function isMissingRelationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01'
    || error.code === 'PGRST205'
    || /does not exist|could not find the table/i.test(error.message ?? '')
  );
}

function parseNumOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function normalizeRow(raw: Record<string, unknown>): DolWageBenchmarkRow {
  const dom = typeof raw.dominant_wage_level === 'string'
    && ['Level I', 'Level II', 'Level III', 'Level IV'].includes(raw.dominant_wage_level)
    ? (raw.dominant_wage_level as DolWageLevelTier)
    : null;
  return {
    scope_type: raw.scope_type as DolWageScope,
    company_id: raw.company_id == null ? null : Number(raw.company_id),
    track_key: String(raw.track_key || ''),
    soc_code: String(raw.soc_code || ''),
    soc_title: String(raw.soc_title || ''),
    state_code: String(raw.state_code || 'US').toUpperCase(),
    pw_level_1: parseNumOrNull(raw.pw_level_1),
    pw_level_2: parseNumOrNull(raw.pw_level_2),
    pw_level_3: parseNumOrNull(raw.pw_level_3),
    pw_level_4: parseNumOrNull(raw.pw_level_4),
    lca_actual_p25: parseNumOrNull(raw.lca_actual_p25),
    lca_actual_p50: parseNumOrNull(raw.lca_actual_p50),
    lca_actual_p75: parseNumOrNull(raw.lca_actual_p75),
    lca_sample_size: Number(raw.lca_sample_size) || 0,
    dominant_wage_level: dom,
    wage_year: String(raw.wage_year || '2026-2027'),
    lca_fiscal_years: Array.isArray(raw.lca_fiscal_years) ? raw.lca_fiscal_years.map(String) : [],
    source_name: String(raw.source_name || 'US DOL OFLC Prevailing Wage & LCA Disclosure'),
    source_url: String(raw.source_url || 'https://www.dol.gov/agencies/eta/foreign-labor/performance'),
  };
}

async function loadMarketDolMap(client: SupabaseClient): Promise<Map<string, DolWageBenchmarkRow>> {
  if (marketCache && Date.now() - marketCache.at < MARKET_CACHE_TTL_MS) {
    return marketCache.byKey;
  }
  if (marketInFlight) return marketInFlight;

  marketInFlight = (async () => {
    const byKey = new Map<string, DolWageBenchmarkRow>();
    try {
      const pageSize = 1000;
      let from = 0;
      while (true) {
        const { data, error } = await client
          .from('dol_wage_benchmarks')
          .select('scope_type,company_id,track_key,soc_code,soc_title,state_code,pw_level_1,pw_level_2,pw_level_3,pw_level_4,lca_actual_p25,lca_actual_p50,lca_actual_p75,lca_sample_size,dominant_wage_level,wage_year,lca_fiscal_years,source_name,source_url')
          .is('company_id', null)
          .range(from, from + pageSize - 1);
        if (error) {
          if (isMissingRelationError(error)) break;
          break;
        }
        if (!data || data.length === 0) break;
        for (const raw of data as Array<Record<string, unknown>>) {
          const row = normalizeRow(raw);
          if (row.track_key && row.state_code) {
            byKey.set(`${row.track_key}::${row.state_code}`, row);
          }
        }
        if (data.length < pageSize) break;
        from += pageSize;
      }
    } catch {
      // Return whatever loaded; never fail job detail on missing DOL cache
    }
    marketCache = { at: Date.now(), byKey };
    return byKey;
  })().finally(() => {
    marketInFlight = null;
  });

  return marketInFlight;
}

async function loadEmployerDolRows(
  client: SupabaseClient,
  companyId: number,
  trackKeys: string[],
): Promise<DolWageBenchmarkRow[]> {
  const key = `${companyId}::${trackKeys.join(',')}`;
  const cached = employerCache.get(key);
  if (cached && Date.now() - cached.at < EMPLOYER_CACHE_TTL_MS) {
    return cached.rows;
  }

  let rows: DolWageBenchmarkRow[] = [];
  try {
    const { data, error } = await client
      .from('dol_wage_benchmarks')
      .select('scope_type,company_id,track_key,soc_code,soc_title,state_code,pw_level_1,pw_level_2,pw_level_3,pw_level_4,lca_actual_p25,lca_actual_p50,lca_actual_p75,lca_sample_size,dominant_wage_level,wage_year,lca_fiscal_years,source_name,source_url')
      .eq('company_id', companyId)
      .in('track_key', trackKeys)
      .limit(40);
    if (!error && Array.isArray(data)) {
      rows = (data as Array<Record<string, unknown>>).map(normalizeRow);
    }
  } catch {
    rows = [];
  }

  if (employerCache.size >= EMPLOYER_CACHE_MAX && !employerCache.has(key)) {
    const first = employerCache.keys().next().value;
    if (first !== undefined) employerCache.delete(first);
  }
  employerCache.set(key, { at: Date.now(), rows });
  return rows;
}

export function selectBestDolWageIntelligence(params: {
  trackKeys: string[];
  stateCode: string | null;
  employerRows: ReadonlyArray<DolWageBenchmarkRow>;
  marketMap: Map<string, DolWageBenchmarkRow>;
  publishedAnnualUsd?: number | null;
}): DolWageIntelligence | null {
  const { trackKeys, stateCode, employerRows, marketMap, publishedAnnualUsd } = params;
  if (!trackKeys.length) return null;

  const pickMarket = (tk: string, st: string | null): DolWageBenchmarkRow | null => {
    if (st) {
      const stateRow = marketMap.get(`${tk}::${st}`);
      if (stateRow) return stateRow;
    }
    return marketMap.get(`${tk}::US`) ?? null;
  };

  for (const tk of trackKeys) {
    const marketRef = pickMarket(tk, stateCode);

    // Tier 1: employer + track + exact US state (real certified LCAs, n>=3)
    const empState = stateCode
      ? employerRows.find((r) => r.track_key === tk && r.scope_type === 'employer_track_state' && r.state_code === stateCode)
      : undefined;
    if (empState && empState.lca_sample_size >= 3) {
      const pw1 = empState.pw_level_1 ?? marketRef?.pw_level_1 ?? null;
      const pw2 = empState.pw_level_2 ?? marketRef?.pw_level_2 ?? null;
      const pw3 = empState.pw_level_3 ?? marketRef?.pw_level_3 ?? null;
      const pw4 = empState.pw_level_4 ?? marketRef?.pw_level_4 ?? null;
      return {
        scope: 'employer_track_state',
        trackKey: tk,
        socCode: empState.soc_code || marketRef?.soc_code || '',
        socTitle: empState.soc_title || marketRef?.soc_title || '',
        stateCode: empState.state_code,
        currency: 'USD',
        wageYear: empState.wage_year || marketRef?.wage_year || '2026-2027',
        pwLevel1: pw1,
        pwLevel2: pw2,
        pwLevel3: pw3,
        pwLevel4: pw4,
        lcaActualP25: empState.lca_actual_p25,
        lcaActualP50: empState.lca_actual_p50,
        lcaActualP75: empState.lca_actual_p75,
        lcaSampleSize: empState.lca_sample_size,
        dominantWageLevel: empState.dominant_wage_level,
        lcaFiscalYears: empState.lca_fiscal_years,
        publishedVsDolLevel: evaluatePublishedSalaryVsDolLevels(publishedAnnualUsd, {
          pwLevel1: pw1, pwLevel2: pw2, pwLevel3: pw3, pwLevel4: pw4,
        }),
        sourceName: empState.source_name,
        sourceUrl: empState.source_url,
      };
    }

    // Tier 2: employer + track nationwide (real certified LCAs, n>=3) + state/US OFLC Level I-IV
    const empUs = employerRows.find((r) => r.track_key === tk && r.scope_type === 'employer_track_us');
    if (empUs && empUs.lca_sample_size >= 3) {
      const pw1 = marketRef?.pw_level_1 ?? empUs.pw_level_1 ?? null;
      const pw2 = marketRef?.pw_level_2 ?? empUs.pw_level_2 ?? null;
      const pw3 = marketRef?.pw_level_3 ?? empUs.pw_level_3 ?? null;
      const pw4 = marketRef?.pw_level_4 ?? empUs.pw_level_4 ?? null;
      return {
        scope: 'employer_track_us',
        trackKey: tk,
        socCode: empUs.soc_code || marketRef?.soc_code || '',
        socTitle: empUs.soc_title || marketRef?.soc_title || '',
        stateCode: marketRef?.state_code || 'US',
        currency: 'USD',
        wageYear: marketRef?.wage_year || empUs.wage_year || '2026-2027',
        pwLevel1: pw1,
        pwLevel2: pw2,
        pwLevel3: pw3,
        pwLevel4: pw4,
        lcaActualP25: empUs.lca_actual_p25,
        lcaActualP50: empUs.lca_actual_p50,
        lcaActualP75: empUs.lca_actual_p75,
        lcaSampleSize: empUs.lca_sample_size,
        dominantWageLevel: empUs.dominant_wage_level,
        lcaFiscalYears: empUs.lca_fiscal_years,
        publishedVsDolLevel: evaluatePublishedSalaryVsDolLevels(publishedAnnualUsd, {
          pwLevel1: pw1, pwLevel2: pw2, pwLevel3: pw3, pwLevel4: pw4,
        }),
        sourceName: empUs.source_name,
        sourceUrl: empUs.source_url,
      };
    }

    // Tier 3 & 4: market track_state or track_us (official OFLC 2026-27 Level I-IV + market LCA median)
    if (marketRef && (marketRef.pw_level_1 || marketRef.lca_actual_p50)) {
      return {
        scope: marketRef.state_code === 'US' ? 'track_us' : 'track_state',
        trackKey: tk,
        socCode: marketRef.soc_code,
        socTitle: marketRef.soc_title,
        stateCode: marketRef.state_code,
        currency: 'USD',
        wageYear: marketRef.wage_year,
        pwLevel1: marketRef.pw_level_1,
        pwLevel2: marketRef.pw_level_2,
        pwLevel3: marketRef.pw_level_3,
        pwLevel4: marketRef.pw_level_4,
        lcaActualP25: marketRef.lca_actual_p25,
        lcaActualP50: marketRef.lca_actual_p50,
        lcaActualP75: marketRef.lca_actual_p75,
        lcaSampleSize: marketRef.lca_sample_size,
        dominantWageLevel: marketRef.dominant_wage_level,
        lcaFiscalYears: marketRef.lca_fiscal_years,
        publishedVsDolLevel: evaluatePublishedSalaryVsDolLevels(publishedAnnualUsd, {
          pwLevel1: marketRef.pw_level_1,
          pwLevel2: marketRef.pw_level_2,
          pwLevel3: marketRef.pw_level_3,
          pwLevel4: marketRef.pw_level_4,
        }),
        sourceName: marketRef.source_name,
        sourceUrl: marketRef.source_url,
      };
    }
  }

  return null;
}

export async function loadDolWageIntelligence(
  client: SupabaseClient,
  job: {
    country_code?: string | null;
    company_id?: number | null;
    direction_code?: string | null;
    direction?: string | null;
    job_function?: string | null;
    region?: string | null;
    city?: string | null;
    publishedAnnualUsd?: number | null;
  },
): Promise<DolWageIntelligence | null> {
  if (String(job.country_code ?? '').trim().toUpperCase() !== 'US') return null;

  const trackKeys = resolveDolTrackKeys(job);
  if (trackKeys.length === 0) return null;

  const stateCode = extractUsStateCode(job.region, job.city);
  const companyId = typeof job.company_id === 'number' && Number.isFinite(job.company_id) && job.company_id > 0
    ? Math.trunc(job.company_id)
    : null;

  const [marketMap, employerRows] = await Promise.all([
    loadMarketDolMap(client),
    companyId ? loadEmployerDolRows(client, companyId, trackKeys) : Promise.resolve([]),
  ]);

  return selectBestDolWageIntelligence({
    trackKeys,
    stateCode,
    employerRows,
    marketMap,
    publishedAnnualUsd: job.publishedAnnualUsd,
  });
}

export function resetDolWageCache(): void {
  marketCache = null;
  employerCache.clear();
}
