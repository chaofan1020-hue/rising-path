/**
 * Cached Homepage Showcase Data Loader (Stage U8-15).
 *
 * Fetches real active Tech & Finance mega-cap roles via jobs_v3_company_id_idx,
 * enriches with verified own-storage logos & card_v2 view models, and serves
 * from a 5-minute in-memory cache with stale-while-revalidate + singleflight.
 */

import { getSupabaseClient } from '@/storage/database/supabase-client';
import { buildJobCardV2, type JobCardV2Model } from '@/lib/job-card-v2';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { cleanJobLocation } from '@/lib/job-location';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorship,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import { jobReadTable } from '@/lib/job-read-source';
import {
  MEGA_FINANCE_BRANDS,
  MEGA_TECH_BRANDS,
  classifyShowcaseBrand,
  selectShowcaseJobs,
  type ShowcaseBucket,
  type ShowcaseCandidateRow,
} from '@/lib/home-showcase-select';

export interface HomeShowcaseJobItem {
  id: number | string;
  title: string;
  company: string;
  region: string | null;
  city: string | null;
  country_code: string | null;
  direction: string | null;
  specialty_domain: string | null;
  showcase_sector: ShowcaseBucket;
  employment_kind: string | null;
  job_type: string | null;
  workplace_type: string | null;
  salary_range: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  sponsorship: string | null;
  posted_at: string | null;
  first_seen_at: string | null;
  created_at: string | null;
  valid_through: string | null;
  logo_url: string | null;
  logo_fallback_url: string | null;
  card_v2: JobCardV2Model;
}

export interface HomeShowcasePayload {
  jobs: HomeShowcaseJobItem[];
  pagination: {
    total: number;
    limit: number;
    returned: number;
    has_more: boolean;
  };
  meta: {
    curated: true;
    sectors: readonly ShowcaseBucket[];
    distinctCompanies: number;
    techCount: number;
    financeCount: number;
    generated_at: string;
  };
}

interface CompanyLookupRow {
  id: number;
  name: string;
  logo_url: string | null;
  logo_status: string | null;
  industry: string | null;
  listed_status: string | null;
  ticker: string | null;
  exchange: string | null;
  size_band: string | null;
  employees: number | null;
  hq_country: string | null;
  website: string | null;
  description: string | null;
  domain: string | null;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const STALE_TTL_MS = 15 * 60 * 1000;
const MAX_COMPANIES_PER_SECTOR_QUERY = 18;
const ROWS_PER_COMPANY_QUERY = 8;

const showcaseCache = new Map<number, { value: HomeShowcasePayload; freshUntil: number; staleUntil: number }>();
const inflightShowcase = new Map<number, Promise<HomeShowcasePayload>>();

const JOB_SELECT_COLUMNS = [
  'id', 'title', 'company', 'company_id', 'region', 'city', 'country_code',
  'direction', 'specialty_domain', 'employment_kind', 'job_type', 'employment_type',
  'employment_category', 'workplace_type', 'salary_range', 'experience_min_years',
  'experience_max_years', 'sponsorship', 'field_evidence', 'posted_at',
  'first_seen_at', 'created_at', 'valid_through', 'apply_url', 'job_url',
  'source_url', 'is_active',
].join(',');

async function fetchActiveTotalCount(client: ReturnType<typeof getSupabaseClient>): Promise<number> {
  const facetRes = await client
    .from('job_facet_counts')
    .select('job_count')
    .eq('facet_type', 'employment_kind');
  if (!facetRes.error && Array.isArray(facetRes.data) && facetRes.data.length > 0) {
    const sum = facetRes.data.reduce((acc, r) => acc + (Number((r as { job_count?: number }).job_count) || 0), 0);
    if (sum > 0) return sum;
  }
  const { count } = await client
    .from(jobReadTable())
    .select('id', { count: 'estimated', head: true })
    .eq('is_active', true);
  return typeof count === 'number' && Number.isFinite(count) ? count : 0;
}

async function computeHomeShowcase(limit: number): Promise<HomeShowcasePayload> {
  const client = getSupabaseClient();
  const allBrands = [...MEGA_TECH_BRANDS, ...MEGA_FINANCE_BRANDS];

  const [companiesRes, totalActive, sponsorIndex] = await Promise.all([
    client
      .from('companies')
      .select('id,name,logo_url,logo_status,industry,listed_status,ticker,exchange,size_band,employees,hq_country,website,description,domain')
      .in('name', allBrands)
      .eq('logo_status', 'ok'),
    fetchActiveTotalCount(client),
    loadCompanySponsorshipIndex().catch(() => null),
  ]);

  if (companiesRes.error) {
    console.error('[home-showcase] companies query failed:', companiesRes.error.message);
  }

  const matchedCompanies = ((companiesRes.data ?? []) as CompanyLookupRow[]).filter((c) => Boolean(c.logo_url));
  const techCompanies = matchedCompanies
    .filter((c) => classifyShowcaseBrand(c.name)?.bucket === 'tech')
    .sort((a, b) => (classifyShowcaseBrand(a.name)?.rank ?? 999) - (classifyShowcaseBrand(b.name)?.rank ?? 999))
    .slice(0, MAX_COMPANIES_PER_SECTOR_QUERY);
  const financeCompanies = matchedCompanies
    .filter((c) => classifyShowcaseBrand(c.name)?.bucket === 'finance')
    .sort((a, b) => (classifyShowcaseBrand(a.name)?.rank ?? 999) - (classifyShowcaseBrand(b.name)?.rank ?? 999))
    .slice(0, MAX_COMPANIES_PER_SECTOR_QUERY);

  const selectedCompanies = [...techCompanies, ...financeCompanies];
  const companyById = new Map<number, CompanyLookupRow>(selectedCompanies.map((c) => [c.id, c]));

  const rawCandidates: ShowcaseCandidateRow[] = [];
  const batchSize = 12;
  for (let i = 0; i < selectedCompanies.length; i += batchSize) {
    const batch = selectedCompanies.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (co) => {
        const res = await client
          .from(jobReadTable())
          .select(JOB_SELECT_COLUMNS)
          .eq('company_id', co.id)
          .eq('is_active', true)
          .in('specialty_domain', ['tech', 'finance'])
          .order('id', { ascending: false })
          .limit(ROWS_PER_COMPANY_QUERY);
        if (res.error || !Array.isArray(res.data)) {
          if (res.error) console.error('[home-showcase] jobs query failed:', co.name, res.error.message);
          return [] as ShowcaseCandidateRow[];
        }
        return (res.data as unknown as ShowcaseCandidateRow[]).map((row) => ({
          ...row,
          company: co.name,
          logo_url: co.logo_url,
          industry: co.industry,
          listed_status: co.listed_status,
          ticker: co.ticker,
          exchange: co.exchange,
          employee_range: co.size_band,
          employees: co.employees,
          headquarters: co.hq_country,
          website: co.website,
          short_desc: co.description,
          domain: co.domain,
        }));
      }),
    );
    for (const rows of settled) rawCandidates.push(...rows);
  }

  const picked = selectShowcaseJobs(rawCandidates, limit);
  const jobs: HomeShowcaseJobItem[] = picked.map(({ row, bucket }) => {
    const co = typeof row.company_id === 'number' ? companyById.get(row.company_id) : undefined;
    const companyName = String(co?.name || row.company || '').trim();
    const cleanedRegion = cleanJobLocation(row.region ?? null);
    const logos = resolveDisplayLogoUrls(
      companyName,
      row.apply_url ?? row.job_url ?? row.source_url ?? null,
      co?.logo_url ?? row.logo_url ?? null,
      co?.domain ?? null,
      co?.website ?? null,
    );
    const sponsorRec = sponsorIndex
      ? lookupCompanySponsorship(sponsorIndex, row.company_id ?? null, companyName, row.country_code ?? null)
      : null;
    const sponsorHistory = toCompanySponsorshipHistory(sponsorRec);
    const validThrough = isDisplayableJobDeadline(row.valid_through ?? null) ? row.valid_through ?? null : null;

    const cardV2 = buildJobCardV2({
      id: row.id,
      title: row.title ?? '',
      company: companyName,
      region: cleanedRegion,
      city: row.city ?? null,
      country_code: row.country_code ?? null,
      employment_kind: row.employment_kind ?? null,
      job_type: row.job_type ?? null,
      employment_type: row.employment_type ?? null,
      employment_category: row.employment_category ?? null,
      workplace_type: row.workplace_type ?? null,
      salary_range: row.salary_range ?? null,
      experience_min_years: row.experience_min_years ?? null,
      experience_max_years: row.experience_max_years ?? null,
      sponsorship: row.sponsorship ?? null,
      field_evidence: row.field_evidence ?? null,
      company_sponsorship_history: sponsorHistory,
      posted_at: row.posted_at ?? null,
      first_seen_at: row.first_seen_at ?? null,
      created_at: row.created_at ?? null,
      apply_url: row.apply_url ?? null,
      job_url: row.job_url ?? null,
      source_url: row.source_url ?? null,
      is_active: true,
      logo_url: logos.logo_url,
      logo_fallback_url: logos.logo_fallback_url,
      company_meta: co
        ? {
            name: co.name,
            logo_url: logos.logo_url,
            logo_fallback_url: logos.logo_fallback_url,
            industry: co.industry,
            headquarters: co.hq_country,
            employee_range: co.size_band,
            listed_status: co.listed_status,
            ticker: co.ticker,
            exchange: co.exchange,
            website: co.website,
            employees: co.employees,
            short_desc: co.description,
          }
        : null,
    });

    return {
      id: row.id,
      title: cardV2.title,
      company: companyName,
      region: cleanedRegion,
      city: row.city ?? null,
      country_code: row.country_code ?? null,
      direction: row.direction ?? null,
      specialty_domain: row.specialty_domain ?? null,
      showcase_sector: bucket,
      employment_kind: row.employment_kind ?? null,
      job_type: row.job_type ?? null,
      workplace_type: row.workplace_type ?? null,
      salary_range: cardV2.salary ? row.salary_range ?? null : null,
      experience_min_years: row.experience_min_years ?? null,
      experience_max_years: row.experience_max_years ?? null,
      sponsorship: row.sponsorship ?? null,
      posted_at: row.posted_at ?? null,
      first_seen_at: row.first_seen_at ?? null,
      created_at: row.created_at ?? null,
      valid_through: validThrough,
      logo_url: logos.logo_url,
      logo_fallback_url: logos.logo_fallback_url,
      card_v2: cardV2,
    };
  });

  const techCount = jobs.filter((j) => j.showcase_sector === 'tech').length;
  const financeCount = jobs.filter((j) => j.showcase_sector === 'finance').length;

  return {
    jobs,
    pagination: {
      total: Math.max(totalActive, jobs.length),
      limit,
      returned: jobs.length,
      has_more: totalActive > jobs.length,
    },
    meta: {
      curated: true,
      sectors: ['tech', 'finance'],
      distinctCompanies: jobs.length,
      techCount,
      financeCount,
      generated_at: new Date().toISOString(),
    },
  };
}

export async function loadHomeShowcase(rawLimit = 24): Promise<HomeShowcasePayload> {
  const limit = Math.max(8, Math.min(32, Math.floor(rawLimit || 24)));
  const now = Date.now();
  const cached = showcaseCache.get(limit);
  if (cached && cached.freshUntil > now) {
    return cached.value;
  }

  const refresh = () => {
    let pending = inflightShowcase.get(limit);
    if (!pending) {
      pending = computeHomeShowcase(limit)
        .then((value) => {
          if (value.jobs.length > 0) {
            const doneAt = Date.now();
            showcaseCache.set(limit, {
              value,
              freshUntil: doneAt + CACHE_TTL_MS,
              staleUntil: doneAt + STALE_TTL_MS,
            });
          }
          return value;
        })
        .finally(() => {
          inflightShowcase.delete(limit);
        });
      inflightShowcase.set(limit, pending);
    }
    return pending;
  };

  if (cached && cached.staleUntil > now) {
    void refresh().catch(() => {});
    return cached.value;
  }
  return refresh();
}
