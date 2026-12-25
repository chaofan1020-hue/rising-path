import fs from 'node:fs/promises';
import path from 'node:path';
import type { CompanySponsorshipHistory } from '@/lib/job-card-v2';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export type CompanySponsorshipProgram =
  | 'us_h1b'
  | 'us_perm'
  | 'us_cap_exempt'
  | 'us_everify'
  | 'uk_skilled_worker'
  | 'ca_lmia'
  | 'nl_ind_sponsor'
  | 'ie_dete_permit'
  | 'au_accredited_sponsor'
  | 'nz_aewv_accredited';

export interface CompanySponsorshipRecord {
  company_id: number;
  company_name?: string;
  country_code: string;
  program: CompanySponsorshipProgram;
  status: string;
  filings_3yr: number;
  initial_approvals_3yr: number;
  continuing_approvals_3yr: number;
  approval_rate: number | null;
  license_rating: string | null;
  fiscal_years: string[];
  matched_employer_names?: string[];
  source_name: string;
  source_url: string;
  active_jobs?: number;
}

export interface UsVisaFourPieceProfile {
  h1b: {
    filings3yr: number;
    initialApprovals3yr: number;
    approvalRate: number | null;
    fiscalYears: string[];
    tier: 'strong' | 'limited';
    sourceName: string;
    sourceUrl: string;
  } | null;
  perm: {
    certified3yr: number;
    approvalRate: number | null;
    fiscalYears: string[];
    sourceName: string;
    sourceUrl: string;
  } | null;
  capExempt: {
    basis: string;
    acwiaFilings: number;
    fiscalYears: string[];
    sourceName: string;
    sourceUrl: string;
  } | null;
  eVerify: {
    attestingJobs: number;
    quote: string | null;
    sourceName: string;
    sourceUrl: string;
  } | null;
}

export interface SponsorshipLookupIndex {
  byCompanyIdCountry: Map<string, CompanySponsorshipRecord>;
  byCompanyNameCountry: Map<string, CompanySponsorshipRecord>;
  byCompanyIdProgram: Map<string, CompanySponsorshipRecord>;
  byCompanyNameProgram: Map<string, CompanySponsorshipRecord>;
  qualifiedCompanyIdsByCountry: Map<string, number[]>;
  qualifiedCompanyNamesByCountry: Map<string, string[]>;
  qualifiedCompanyNamesByProgram: Map<CompanySponsorshipProgram, string[]>;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const LOCAL_LOOKUP_CACHE_PATH = path.resolve(process.cwd(), '.tmp', 'visa-data', 'company-sponsorship-lookup.json');

let cachedIndex: { at: number; index: SponsorshipLookupIndex } | null = null;
let inFlightLoad: Promise<SponsorshipLookupIndex> | null = null;

function emptyIndex(): SponsorshipLookupIndex {
  return {
    byCompanyIdCountry: new Map(),
    byCompanyNameCountry: new Map(),
    byCompanyIdProgram: new Map(),
    byCompanyNameProgram: new Map(),
    qualifiedCompanyIdsByCountry: new Map(),
    qualifiedCompanyNamesByCountry: new Map(),
    qualifiedCompanyNamesByProgram: new Map(),
  };
}

const PRIMARY_PROGRAM_BY_COUNTRY: Record<string, CompanySponsorshipProgram> = {
  US: 'us_h1b',
  GB: 'uk_skilled_worker',
  IE: 'ie_dete_permit',
  AU: 'au_accredited_sponsor',
  NZ: 'nz_aewv_accredited',
  NL: 'nl_ind_sponsor',
  CA: 'ca_lmia',
};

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
    case 'us_cap_exempt':
      return true;
    case 'us_perm':
      return record.filings_3yr >= 3;
    case 'us_everify':
      return record.filings_3yr >= 1;
    case 'uk_skilled_worker':
    case 'nl_ind_sponsor':
      return !/revok|suspend/i.test(record.license_rating ?? '');
    case 'au_accredited_sponsor':
    case 'nz_aewv_accredited':
      return !/revok|suspend|expir|declin/i.test(record.license_rating ?? '');
    case 'ca_lmia':
    case 'ie_dete_permit':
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
  const qualifiedRecordsByProgram = new Map<CompanySponsorshipProgram, CompanySponsorshipRecord[]>();

  for (const record of records) {
    const cc = String(record.country_code || '').trim().toUpperCase();
    if (!cc || cc.length !== 2) continue;

    const hasId = Number.isFinite(record.company_id) && record.company_id > 0;
    const nameKey = (record.company_name ?? '').trim().toLowerCase();

    if (hasId) {
      index.byCompanyIdProgram.set(`${record.company_id}::${record.program}`, record);
    }
    if (nameKey) {
      index.byCompanyNameProgram.set(`${nameKey}::${record.program}`, record);
    }

    const isPrimary = PRIMARY_PROGRAM_BY_COUNTRY[cc] === record.program;
    if (isPrimary) {
      if (hasId) {
        index.byCompanyIdCountry.set(`${record.company_id}::${cc}`, record);
      }
      if (nameKey) {
        index.byCompanyNameCountry.set(`${nameKey}::${cc}`, record);
      }
      if (qualifiesForLikelySponsor(record)) {
        const list = qualifiedRecordsByCountry.get(cc) ?? [];
        list.push(record);
        qualifiedRecordsByCountry.set(cc, list);
      }
    } else if (cc === 'US' && record.program === 'us_cap_exempt' && record.status === 'verified') {
      // Cap-exempt US universities & research institutes also qualify for Visa Friendly (US)
      // without overwriting an employer's primary `us_h1b` record in `byCompanyIdCountry`.
      const list = qualifiedRecordsByCountry.get('US') ?? [];
      list.push(record);
      qualifiedRecordsByCountry.set('US', list);
    }

    if (qualifiesForLikelySponsor(record)) {
      const pList = qualifiedRecordsByProgram.get(record.program) ?? [];
      pList.push(record);
      qualifiedRecordsByProgram.set(record.program, pList);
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

  for (const [prog, list] of qualifiedRecordsByProgram.entries()) {
    list.sort(
      (a, b) =>
        ((b.active_jobs ?? 0) - (a.active_jobs ?? 0)) ||
        (b.filings_3yr - a.filings_3yr) ||
        (a.company_id - b.company_id),
    );
    const names: string[] = [];
    const seenNames = new Set<string>();
    for (const item of list) {
      const trimmedName = (item.company_name ?? '').trim();
      if (trimmedName && !seenNames.has(trimmedName)) {
        seenNames.add(trimmedName);
        names.push(trimmedName);
      }
    }
    index.qualifiedCompanyNamesByProgram.set(prog, names);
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
          'company_id,country_code,program,status,filings_3yr,initial_approvals_3yr,continuing_approvals_3yr,approval_rate,license_rating,fiscal_years,matched_employer_names,source_name,source_url,company:companies(name)',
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
          program: raw.program as CompanySponsorshipProgram,
          status: String(raw.status || 'verified'),
          filings_3yr: Number(raw.filings_3yr) || 0,
          initial_approvals_3yr: Number(raw.initial_approvals_3yr) || 0,
          continuing_approvals_3yr: Number(raw.continuing_approvals_3yr) || 0,
          approval_rate: raw.approval_rate == null ? null : Number(raw.approval_rate),
          license_rating: typeof raw.license_rating === 'string' ? raw.license_rating : null,
          fiscal_years: Array.isArray(raw.fiscal_years) ? raw.fiscal_years.map(String) : [],
          matched_employer_names: Array.isArray(raw.matched_employer_names) ? raw.matched_employer_names.map(String) : [],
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

export function lookupCompanyProgramRecord(
  index: SponsorshipLookupIndex,
  companyId: number | null | undefined,
  companyName: string | null | undefined,
  program: CompanySponsorshipProgram,
): CompanySponsorshipRecord | null {
  if (typeof companyId === 'number' && Number.isFinite(companyId) && companyId > 0) {
    const byId = index.byCompanyIdProgram.get(`${companyId}::${program}`);
    if (byId) return byId;
  }
  const nameKey = (companyName ?? '').trim().toLowerCase();
  if (nameKey) {
    return index.byCompanyNameProgram.get(`${nameKey}::${program}`) ?? null;
  }
  return null;
}

/**
 * Look up the US Visa "4-Piece" employer intelligence bundle:
 *   1. H-1B Sponsorship History (USCIS / DOL LCA)
 *   2. DOL PERM Green Card Sponsorship (FY2024-FY2026)
 *   3. H-1B Cap-Exempt Status (DOL ACWIA / NCES IPEDS / NSF FFRDC)
 *   4. E-Verify STEM OPT Participation (Direct Employer Official ATS Notice)
 *
 * Returns null if the employer has no verified US visa program records at all.
 */
export function lookupCompanyUsVisaProfile(
  index: SponsorshipLookupIndex,
  companyId: number | null | undefined,
  companyName: string | null | undefined,
): UsVisaFourPieceProfile | null {
  const h1bRec = lookupCompanyProgramRecord(index, companyId, companyName, 'us_h1b');
  const permRec = lookupCompanyProgramRecord(index, companyId, companyName, 'us_perm');
  const capRec = lookupCompanyProgramRecord(index, companyId, companyName, 'us_cap_exempt');
  const evRec = lookupCompanyProgramRecord(index, companyId, companyName, 'us_everify');

  const h1b = h1bRec && h1bRec.status === 'verified' && h1bRec.filings_3yr >= 1
    ? {
      filings3yr: h1bRec.filings_3yr,
      initialApprovals3yr: h1bRec.initial_approvals_3yr,
      approvalRate: h1bRec.approval_rate,
      fiscalYears: h1bRec.fiscal_years,
      tier: (qualifiesForLikelySponsor(h1bRec) ? 'strong' : 'limited') as 'strong' | 'limited',
      sourceName: h1bRec.source_name,
      sourceUrl: h1bRec.source_url,
    }
    : null;

  const perm = permRec && permRec.status === 'verified' && permRec.filings_3yr >= 1
    ? {
      certified3yr: permRec.filings_3yr,
      approvalRate: permRec.approval_rate,
      fiscalYears: permRec.fiscal_years,
      sourceName: permRec.source_name,
      sourceUrl: permRec.source_url,
    }
    : null;

  const capExempt = capRec && capRec.status === 'verified'
    ? {
      basis: capRec.license_rating || 'higher_education',
      acwiaFilings: capRec.filings_3yr,
      fiscalYears: capRec.fiscal_years,
      sourceName: capRec.source_name,
      sourceUrl: capRec.source_url,
    }
    : null;

  const eVerify = evRec && evRec.status === 'verified'
    ? {
      attestingJobs: Math.max(1, evRec.filings_3yr),
      quote: (evRec.matched_employer_names && evRec.matched_employer_names[0]) || null,
      sourceName: evRec.source_name,
      sourceUrl: evRec.source_url,
    }
    : null;

  if (!h1b && !perm && !capExempt && !eVerify) return null;
  return { h1b, perm, capExempt, eVerify };
}

const SPONSOR_COUNTRY_ORDER = ['US', 'GB', 'IE', 'AU', 'NZ', 'NL', 'CA'] as const;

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
  const countLike = (
    record.program === 'uk_skilled_worker'
    || record.program === 'nl_ind_sponsor'
    || record.program === 'au_accredited_sponsor'
    || record.program === 'nz_aewv_accredited'
  )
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
