import fs from 'node:fs/promises';
import path from 'node:path';
import type { CompanySponsorshipHistory } from '@/lib/job-card-v2';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export interface CompanySponsorshipRecord {
  company_id: number;
  company_name?: string;
  country_code: string;
  program: 'us_h1b' | 'uk_skilled_worker' | 'ca_lmia' | 'nl_ind_sponsor';
  status: string;
  filings_3yr: number;
  initial_approvals_3yr: number;
  continuing_approvals_3yr: number;
  approval_rate: number | null;
  license_rating: string | null;
  fiscal_years: string[];
  source_name: string;
  source_url: string;
  active_jobs?: number;
}

export interface SponsorshipLookupIndex {
  byCompanyIdCountry: Map<string, CompanySponsorshipRecord>;
  byCompanyNameCountry: Map<string, CompanySponsorshipRecord>;
  qualifiedCompanyIdsByCountry: Map<string, number[]>;
  qualifiedCompanyNamesByCountry: Map<string, string[]>;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const LOCAL_LOOKUP_CACHE_PATH = path.resolve(process.cwd(), '.tmp', 'visa-data', 'company-sponsorship-lookup.json');

let cachedIndex: { at: number; index: SponsorshipLookupIndex } | null = null;
let inFlightLoad: Promise<SponsorshipLookupIndex> | null = null;

function emptyIndex(): SponsorshipLookupIndex {
  return {
    byCompanyIdCountry: new Map(),
    byCompanyNameCountry: new Map(),
    qualifiedCompanyIdsByCountry: new Map(),
    qualifiedCompanyNamesByCountry: new Map(),
  };
}

/**
 * Determine whether an employer's official government record qualifies a posting
 * with no explicit JD statement for `likely` sponsorship.
 * Small-volume US transfer-only records (`filings < 5` and `initial < 2`) remain
 * stored in DB for transparency but do not earn the `likely` badge.
 */
export function qualifiesForLikelySponsor(record: CompanySponsorshipRecord | null | undefined): boolean {
  if (!record || record.status !== 'verified') return false;
  switch (record.program) {
    case 'us_h1b':
      return record.filings_3yr >= 5 || record.initial_approvals_3yr >= 2;
    case 'uk_skilled_worker':
    case 'nl_ind_sponsor':
      return !/revok|suspend/i.test(record.license_rating ?? '');
    case 'ca_lmia':
      return record.filings_3yr >= 1;
    default:
      return false;
  }
}

export function hasLimitedSponsorHistory(record: CompanySponsorshipRecord | null | undefined): boolean {
  if (!record || record.status !== 'verified') return false;
  return record.program === 'us_h1b' && record.filings_3yr >= 1 && !qualifiesForLikelySponsor(record);
}

export function buildSponsorshipLookupIndex(records: ReadonlyArray<CompanySponsorshipRecord>): SponsorshipLookupIndex {
  const index = emptyIndex();
  const qualifiedRecordsByCountry = new Map<string, CompanySponsorshipRecord[]>();

  for (const record of records) {
    const cc = String(record.country_code || '').trim().toUpperCase();
    if (!cc || cc.length !== 2) continue;

    if (Number.isFinite(record.company_id) && record.company_id > 0) {
      index.byCompanyIdCountry.set(`${record.company_id}::${cc}`, record);
    }
    const nameKey = (record.company_name ?? '').trim().toLowerCase();
    if (nameKey) {
      index.byCompanyNameCountry.set(`${nameKey}::${cc}`, record);
    }

    if (qualifiesForLikelySponsor(record)) {
      const list = qualifiedRecordsByCountry.get(cc) ?? [];
      list.push(record);
      qualifiedRecordsByCountry.set(cc, list);
    }
  }

  for (const [cc, list] of qualifiedRecordsByCountry.entries()) {
    list.sort(
      (a, b) =>
        ((b.active_jobs ?? 0) - (a.active_jobs ?? 0)) ||
        (b.filings_3yr - a.filings_3yr) ||
        (a.company_id - b.company_id),
    );
    const ids: number[] = [];
    const names: string[] = [];
    const seenIds = new Set<number>();
    const seenNames = new Set<string>();
    for (const item of list) {
      if (Number.isFinite(item.company_id) && item.company_id > 0 && !seenIds.has(item.company_id)) {
        seenIds.add(item.company_id);
        ids.push(item.company_id);
      }
      const trimmedName = (item.company_name ?? '').trim();
      if (trimmedName && !seenNames.has(trimmedName)) {
        seenNames.add(trimmedName);
        names.push(trimmedName);
      }
    }
    index.qualifiedCompanyIdsByCountry.set(cc, ids);
    index.qualifiedCompanyNamesByCountry.set(cc, names);
  }

  return index;
}

function isMissingRelationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    /does not exist|could not find the table/i.test(error.message ?? '')
  );
}

async function loadFromDatabase(): Promise<CompanySponsorshipRecord[] | null> {
  try {
    const supabase = getSupabaseClient();
    const out: CompanySponsorshipRecord[] = [];
    const pageSize = 1000;
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from('company_sponsorship_records')
        .select(
          'company_id,country_code,program,status,filings_3yr,initial_approvals_3yr,continuing_approvals_3yr,approval_rate,license_rating,fiscal_years,source_name,source_url,company:companies(name)',
        )
        .range(from, from + pageSize - 1);

      if (error) {
        if (isMissingRelationError(error)) return null;
        return null;
      }
      if (!data || data.length === 0) break;

      for (const raw of data as Array<Record<string, unknown>>) {
        const companyJoin = raw.company as { name?: string | null } | Array<{ name?: string | null }> | null | undefined;
        const joinedName = Array.isArray(companyJoin)
          ? companyJoin[0]?.name ?? undefined
          : companyJoin?.name ?? undefined;
        out.push({
          company_id: Number(raw.company_id),
          company_name: joinedName ?? undefined,
          country_code: String(raw.country_code || ''),
          program: raw.program as CompanySponsorshipRecord['program'],
          status: String(raw.status || 'verified'),
          filings_3yr: Number(raw.filings_3yr) || 0,
          initial_approvals_3yr: Number(raw.initial_approvals_3yr) || 0,
          continuing_approvals_3yr: Number(raw.continuing_approvals_3yr) || 0,
          approval_rate: raw.approval_rate == null ? null : Number(raw.approval_rate),
          license_rating: typeof raw.license_rating === 'string' ? raw.license_rating : null,
          fiscal_years: Array.isArray(raw.fiscal_years) ? raw.fiscal_years.map(String) : [],
          source_name: String(raw.source_name || ''),
          source_url: String(raw.source_url || ''),
        });
      }
      if (data.length < pageSize) break;
      from += pageSize;
    }

    return out;
  } catch {
    return null;
  }
}

async function loadFromLocalFallback(): Promise<CompanySponsorshipRecord[]> {
  if (process.env.NODE_ENV === 'production') return [];
  try {
    const raw = await fs.readFile(LOCAL_LOOKUP_CACHE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { records?: CompanySponsorshipRecord[] };
    return Array.isArray(parsed.records) ? parsed.records : [];
  } catch {
    return [];
  }
}

export async function loadCompanySponsorshipIndex(): Promise<SponsorshipLookupIndex> {
  if (cachedIndex && Date.now() - cachedIndex.at < CACHE_TTL_MS) {
    return cachedIndex.index;
  }
  if (inFlightLoad) return inFlightLoad;

  inFlightLoad = (async () => {
    try {
      const dbRows = await loadFromDatabase();
      const rows = dbRows && dbRows.length > 0 ? dbRows : await loadFromLocalFallback();
      const index = buildSponsorshipLookupIndex(rows);
      cachedIndex = { at: Date.now(), index };
      return index;
    } finally {
      inFlightLoad = null;
    }
  })();

  return inFlightLoad;
}

export function resetCompanySponsorshipIndexCache(): void {
  cachedIndex = null;
}

/**
 * Look up a company's official sponsorship record strictly scoped to `countryCode`.
 * Never leaks US H-1B history onto UK/CN/SG roles or vice versa.
 */
export function lookupCompanySponsorship(
  index: SponsorshipLookupIndex,
  companyId: number | null | undefined,
  companyName: string | null | undefined,
  countryCode: string | null | undefined,
): CompanySponsorshipRecord | null {
  const cc = (countryCode ?? '').trim().toUpperCase();
  if (!cc || cc.length !== 2) return null;

  if (typeof companyId === 'number' && Number.isFinite(companyId) && companyId > 0) {
    const byId = index.byCompanyIdCountry.get(`${companyId}::${cc}`);
    if (byId) return byId;
  }

  const nameKey = (companyName ?? '').trim().toLowerCase();
  if (nameKey) {
    return index.byCompanyNameCountry.get(`${nameKey}::${cc}`) ?? null;
  }
  return null;
}

const SPONSOR_COUNTRY_ORDER = ['US', 'GB', 'NL', 'CA'] as const;

export interface CompanySponsorshipSummaryItem {
  country_code: string;
  program: CompanySponsorshipRecord['program'];
  status: string;
  qualifies_likely: boolean;
  sponsorship_tier: 'strong' | 'limited';
  filings_3yr: number;
  initial_approvals_3yr: number;
  continuing_approvals_3yr: number;
  approval_rate: number | null;
  license_rating: string | null;
  fiscal_years: string[];
  source_name: string;
  source_url: string;
}

/**
 * Look up ALL verified official government sponsorship records across supported
 * countries (US / GB / NL / CA) for a single company (Company Careers Hub, U5-6).
 * Uses the already-cached in-memory index (0 DB round-trips).
 */
export function lookupCompanySponsorshipAllCountries(
  index: SponsorshipLookupIndex,
  companyId: number | null | undefined,
  companyName: string | null | undefined,
): CompanySponsorshipSummaryItem[] {
  const out: CompanySponsorshipSummaryItem[] = [];
  for (const cc of SPONSOR_COUNTRY_ORDER) {
    const rec = lookupCompanySponsorship(index, companyId, companyName, cc);
    if (!rec || rec.status !== 'verified') continue;
    const strong = qualifiesForLikelySponsor(rec);
    const limited = !strong && hasLimitedSponsorHistory(rec);
    if (!strong && !limited) continue;
    out.push({
      country_code: rec.country_code,
      program: rec.program,
      status: rec.status,
      qualifies_likely: strong,
      sponsorship_tier: strong ? 'strong' : 'limited',
      filings_3yr: rec.filings_3yr,
      initial_approvals_3yr: rec.initial_approvals_3yr,
      continuing_approvals_3yr: rec.continuing_approvals_3yr,
      approval_rate: rec.approval_rate,
      license_rating: rec.license_rating,
      fiscal_years: rec.fiscal_years,
      source_name: rec.source_name,
      source_url: rec.source_url,
    });
  }
  return out;
}

export function toCompanySponsorshipHistory(record: CompanySponsorshipRecord | null): CompanySponsorshipHistory | null {
  if (!record) return null;
  const strong = qualifiesForLikelySponsor(record);
  const limited = !strong && hasLimitedSponsorHistory(record);
  if (!strong && !limited) return null;
  const countLike = (record.program === 'uk_skilled_worker' || record.program === 'nl_ind_sponsor')
    ? Math.max(1, record.filings_3yr)
    : record.filings_3yr;
  return {
    similarRolesLastThreeYears: countLike,
    lastYear: record.initial_approvals_3yr > 0 ? record.initial_approvals_3yr : null,
    sponsorshipTier: strong ? 'strong' : 'limited',
    program: record.program,
    filings3yr: record.filings_3yr,
    initialApprovals3yr: record.initial_approvals_3yr,
    approvalRate: record.approval_rate,
    licenseRating: record.license_rating,
    fiscalYears: record.fiscal_years,
    sourceName: record.source_name,
    sourceUrl: record.source_url,
  };
}
