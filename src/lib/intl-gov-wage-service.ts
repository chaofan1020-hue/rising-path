/**
 * Official Non-US Government Occupational Wage Benchmark Service (Stage U8-3).
 *
 * Reads verified free official statistical-agency wage tables from
 * `public.intl_gov_wage_benchmarks`:
 *   - GB: UK Office for National Statistics (ONS) ASHE Table 14.7a (SOC 2020)
 *   - AU: Jobs and Skills Australia (JSA) / ABS Survey of Employee Earnings (ANZSCO)
 *   - SG: Singapore Ministry of Manpower (MOM) Occupational Wage Survey (SSOC 2024)
 *   - DE: Bundesagentur für Arbeit (BA) Entgeltatlas (KldB 2010, national + Bundesland)
 *   - CA: Employment and Social Development Canada (ESDC) / Job Bank Wages (NOC 2021, national + province)
 *
 * Design guarantees:
 * - Zero LLM calls, zero fabricated quartiles (null P25/P75 stay null when not published
 *   or top-coded by the statistical agency), strictly same-currency comparison only.
 * - Entire compact table (~300–600 rows) is cached in memory for 30 minutes (0 per-request DB load).
 * - Missing-table safe (`42P01` / `PGRST205` returns null cleanly).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveDolTrackKeys } from '@/lib/dol-wage-service';

export type IntlGovAgencyCode =
  | 'uk_ons_ashe'
  | 'au_jsa_abs'
  | 'sg_mom_ows'
  | 'de_ba_entgeltatlas'
  | 'ca_esdc_jobbank';

export type IntlGovWageCountry = 'GB' | 'AU' | 'SG' | 'DE' | 'CA';

export const INTL_GOV_WAGE_COUNTRIES = new Set<string>(['GB', 'AU', 'SG', 'DE', 'CA']);

export interface IntlGovWageRow {
  country_code: IntlGovWageCountry;
  region_code: string;
  region_label: string;
  track_key: string;
  occupation_code: string;
  occupation_title: string;
  currency: string;
  annual_p25: number | null;
  annual_p50: number;
  annual_p75: number | null;
  original_period: 'year' | 'month' | 'week' | 'hour';
  sample_size: number | null;
  data_year: string;
  agency_code: IntlGovAgencyCode;
  source_name: string;
  source_url: string;
}

export interface IntlGovWageIntelligence {
  countryCode: IntlGovWageCountry;
  regionCode: string;
  regionLabel: string;
  scope: 'region' | 'national';
  trackKey: string;
  occupationCode: string;
  occupationTitle: string;
  currency: string;
  annualP25: number | null;
  annualP50: number;
  annualP75: number | null;
  originalPeriod: 'year' | 'month' | 'week' | 'hour';
  sampleSize: number | null;
  dataYear: string;
  agencyCode: IntlGovAgencyCode;
  sourceName: string;
  sourceUrl: string;
  publishedDeltaPctVsP50: number | null;
}

/* ------------------------------------------------ Regional Code Extractors */

const CA_PROVINCE_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:ontario|toronto|ottawa|waterloo|mississauga|markham|kitchener|london,\s*on|hamilton,\s*on)\b|(?:,\s*|\(\s*)ON(?=\b|,|\)|;|$)/i, 'ON'],
  [/\b(?:british\s+columbia|vancouver|victoria,\s*bc|burnaby|richmond,\s*bc|surrey,\s*bc|kelowna)\b|(?:,\s*|\(\s*)BC(?=\b|,|\)|;|$)/i, 'BC'],
  [/\b(?:qu[ée]bec|montr[ée]al|laval|gatineau)\b|(?:,\s*|\(\s*)QC(?=\b|,|\)|;|$)/i, 'QC'],
  [/\b(?:alberta|calgary|edmonton)\b|(?:,\s*|\(\s*)AB(?=\b|,|\)|;|$)/i, 'AB'],
  [/\b(?:manitoba|winnipeg)\b|(?:,\s*|\(\s*)MB(?=\b|,|\)|;|$)/i, 'MB'],
  [/\b(?:saskatchewan|saskatoon|regina)\b|(?:,\s*|\(\s*)SK(?=\b|,|\)|;|$)/i, 'SK'],
  [/\b(?:nova\s+scotia|halifax)\b|(?:,\s*|\(\s*)NS(?=\b|,|\)|;|$)/i, 'NS'],
  [/\b(?:new\s+brunswick|moncton|fredericton)\b|(?:,\s*|\(\s*)NB(?=\b|,|\)|;|$)/i, 'NB'],
  [/\b(?:newfoundland|st\.?\s*john'?s,\s*nl)\b|(?:,\s*|\(\s*)NL(?=\b|,|\)|;|$)/i, 'NL'],
  [/\b(?:prince\s+edward\s+island|charlottetown)\b|(?:,\s*|\(\s*)PE(?=\b|,|\)|;|$)/i, 'PE'],
];

const DE_REGION_RULES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:bayern|bavaria|m[üu]nchen|munich|n[üu]rnberg|nuremberg|augsburg|regensburg|ingolstadt|erlangen)\b|(?:,\s*|\(\s*)BY(?=\b|,|\)|;|$)/i, 'BY'],
  [/\b(?:baden[- ]?w[üu]rttemberg|stuttgart|karlsruhe|mannheim|freiburg|heidelberg|ulm|walldorf|heilbronn)\b|(?:,\s*|\(\s*)BW(?=\b|,|\)|;|$)/i, 'BW'],
  [/\b(?:berlin)\b|(?:,\s*|\(\s*)BE(?=\b|,|\)|;|$)/i, 'BE'],
  [/\b(?:hessen|hesse|frankfurt|wiesbaden|darmstadt|kassel|eschborn|offenbach)\b|(?:,\s*|\(\s*)HE(?=\b|,|\)|;|$)/i, 'HE'],
  [/\b(?:nordrhein[- ]?westfalen|north\s+rhine|d[üu]sseldorf|k[öo]ln|cologne|dortmund|essen|bonn|duisburg|bochum|aachen|m[üu]nster|bielefeld)\b|(?:,\s*|\(\s*)NW(?=\b|,|\)|;|$)/i, 'NW'],
  [/\b(?:hamburg)\b|(?:,\s*|\(\s*)HH(?=\b|,|\)|;|$)/i, 'HH'],
  [/\b(?:niedersachsen|lower\s+saxony|hannover|hanover|braunschweig|wolfsburg|g[öo]ttingen|osnabr[üu]ck)\b|(?:,\s*|\(\s*)NI(?=\b|,|\)|;|$)/i, 'NI'],
  [/\b(?:sachsen|saxony|dresden|leipzig|chemnitz)\b|(?:,\s*|\(\s*)SN(?=\b|,|\)|;|$)/i, 'SN'],
  [/\b(?:rheinland[- ]?pfalz|rhineland[- ]?palatinate|mainz|ludwigshafen|koblenz|kaiserslautern)\b|(?:,\s*|\(\s*)RP(?=\b|,|\)|;|$)/i, 'RP'],
  [/\b(?:schleswig[- ]?holstein|kiel|l[üu]beck)\b|(?:,\s*|\(\s*)SH(?=\b|,|\)|;|$)/i, 'SH'],
  [/\b(?:bremen)\b|(?:,\s*|\(\s*)HB(?=\b|,|\)|;|$)/i, 'HB'],
  [/\b(?:brandenburg|potsdam)\b|(?:,\s*|\(\s*)BB(?=\b|,|\)|;|$)/i, 'BB'],
  [/\b(?:th[üu]ringen|thuringia|erfurt|jena)\b|(?:,\s*|\(\s*)TH(?=\b|,|\)|;|$)/i, 'TH'],
];

export function extractIntlRegionCode(
  countryCode: string | null | undefined,
  region?: string | null,
  city?: string | null,
): string | null {
  const cc = String(countryCode ?? '').trim().toUpperCase();
  const combined = [region, city].filter((s) => typeof s === 'string' && s.trim()).join(' | ');
  if (!combined) return null;
  if (cc === 'CA') {
    for (const [re, code] of CA_PROVINCE_RULES) {
      if (re.test(combined)) return code;
    }
  }
  if (cc === 'DE') {
    for (const [re, code] of DE_REGION_RULES) {
      if (re.test(combined)) return code;
    }
  }
  return null;
}

/* ----------------------------------------------------- Cache & Lookup */

const CACHE_TTL_MS = 30 * 60 * 1000;
let tableCache: { at: number; byKey: Map<string, IntlGovWageRow> } | null = null;
let inFlight: Promise<Map<string, IntlGovWageRow>> | null = null;

function isMissingRelationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01'
    || error.code === 'PGRST205'
    || /does not exist|could not find the table/i.test(error.message ?? '')
  );
}

function posIntOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function cacheKey(cc: string, regionCode: string, trackKey: string): string {
  return `${cc.toUpperCase()}::${regionCode.toUpperCase()}::${trackKey.toLowerCase()}`;
}

async function loadTableCache(client: SupabaseClient): Promise<Map<string, IntlGovWageRow>> {
  if (tableCache && Date.now() - tableCache.at < CACHE_TTL_MS) {
    return tableCache.byKey;
  }
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const byKey = new Map<string, IntlGovWageRow>();
    try {
      const { data, error } = await client
        .from('intl_gov_wage_benchmarks')
        .select(
          'country_code, region_code, region_label, track_key, occupation_code, occupation_title, currency, annual_p25, annual_p50, annual_p75, original_period, sample_size, data_year, agency_code, source_name, source_url',
        )
        .limit(2000);
      if (error) {
        if (!isMissingRelationError(error)) {
          console.warn('intl_gov_wage_benchmarks load failed:', error.message);
        }
        return byKey;
      }
      for (const raw of (data ?? []) as Array<Record<string, unknown>>) {
        const p50 = posIntOrNull(raw.annual_p50);
        const cc = String(raw.country_code || '').trim().toUpperCase() as IntlGovWageCountry;
        const regionCode = String(raw.region_code || 'NAT').trim().toUpperCase();
        const trackKey = String(raw.track_key || '').trim().toLowerCase();
        if (!p50 || !INTL_GOV_WAGE_COUNTRIES.has(cc) || !trackKey) continue;
        const row: IntlGovWageRow = {
          country_code: cc,
          region_code: regionCode,
          region_label: String(raw.region_label || 'National'),
          track_key: trackKey,
          occupation_code: String(raw.occupation_code || ''),
          occupation_title: String(raw.occupation_title || ''),
          currency: String(raw.currency || '').trim().toUpperCase(),
          annual_p25: posIntOrNull(raw.annual_p25),
          annual_p50: p50,
          annual_p75: posIntOrNull(raw.annual_p75),
          original_period: (['year', 'month', 'week', 'hour'].includes(String(raw.original_period))
            ? String(raw.original_period)
            : 'year') as IntlGovWageRow['original_period'],
          sample_size: raw.sample_size == null ? null : Math.max(0, Math.round(Number(raw.sample_size) || 0)),
          data_year: String(raw.data_year || '2025'),
          agency_code: String(raw.agency_code || 'uk_ons_ashe') as IntlGovAgencyCode,
          source_name: String(raw.source_name || ''),
          source_url: String(raw.source_url || ''),
        };
        byKey.set(cacheKey(cc, regionCode, trackKey), row);
      }
      tableCache = { at: Date.now(), byKey };
    } catch {
      // Soft-fail so job detail never errors if table is unreachable.
    } finally {
      inFlight = null;
    }
    return byKey;
  })();

  return inFlight;
}

export function resetIntlGovWageCache(): void {
  tableCache = null;
  inFlight = null;
}

export function selectBestIntlGovWageRow(
  byKey: ReadonlyMap<string, IntlGovWageRow>,
  params: {
    countryCode: string;
    regionCode: string | null;
    trackKeys: readonly string[];
  },
): IntlGovWageRow | null {
  const cc = params.countryCode.trim().toUpperCase();
  if (!INTL_GOV_WAGE_COUNTRIES.has(cc)) return null;

  // Priority: (narrow track + region) -> (narrow track + national) -> (function track + region) -> (function track + national)
  for (const tk of params.trackKeys) {
    if (params.regionCode) {
      const reg = byKey.get(cacheKey(cc, params.regionCode, tk));
      if (reg) return reg;
    }
    const nat = byKey.get(cacheKey(cc, 'NAT', tk));
    if (nat) return nat;
  }
  return null;
}

export function computePublishedVsGovP50Delta(
  publishedAnnualMid: number | null | undefined,
  publishedCurrency: string | null | undefined,
  row: Pick<IntlGovWageRow, 'annual_p50' | 'currency'>,
): number | null {
  if (
    typeof publishedAnnualMid !== 'number'
    || !Number.isFinite(publishedAnnualMid)
    || publishedAnnualMid <= 0
    || !row.annual_p50
  ) {
    return null;
  }
  if (String(publishedCurrency ?? '').trim().toUpperCase() !== row.currency.toUpperCase()) {
    return null;
  }
  return Math.round(((publishedAnnualMid - row.annual_p50) / row.annual_p50) * 100);
}

export function toIntlGovWageIntelligence(
  row: IntlGovWageRow,
  publishedAnnualMid?: number | null,
  publishedCurrency?: string | null,
): IntlGovWageIntelligence {
  return {
    countryCode: row.country_code,
    regionCode: row.region_code,
    regionLabel: row.region_label,
    scope: row.region_code === 'NAT' ? 'national' : 'region',
    trackKey: row.track_key,
    occupationCode: row.occupation_code,
    occupationTitle: row.occupation_title,
    currency: row.currency,
    annualP25: row.annual_p25,
    annualP50: row.annual_p50,
    annualP75: row.annual_p75,
    originalPeriod: row.original_period,
    sampleSize: row.sample_size,
    dataYear: row.data_year,
    agencyCode: row.agency_code,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    publishedDeltaPctVsP50: computePublishedVsGovP50Delta(publishedAnnualMid, publishedCurrency, row),
  };
}

export async function loadIntlGovWageIntelligence(
  client: SupabaseClient,
  job: {
    country_code?: string | null;
    direction_code?: string | null;
    direction?: string | null;
    job_function?: string | null;
    region?: string | null;
    city?: string | null;
  },
): Promise<IntlGovWageIntelligence | null> {
  const cc = String(job.country_code ?? '').trim().toUpperCase();
  if (!INTL_GOV_WAGE_COUNTRIES.has(cc)) return null;

  const trackKeys = resolveDolTrackKeys({
    direction_code: job.direction_code,
    direction: job.direction,
    job_function: job.job_function,
  });
  if (trackKeys.length === 0) return null;

  const byKey = await loadTableCache(client);
  if (byKey.size === 0) return null;

  const regionCode = extractIntlRegionCode(cc, job.region, job.city);
  const row = selectBestIntlGovWageRow(byKey, { countryCode: cc, regionCode, trackKeys });
  return row ? toIntlGovWageIntelligence(row) : null;
}
