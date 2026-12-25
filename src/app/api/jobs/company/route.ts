import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import { enforcePublicJobRateLimit } from '@/lib/public-job-rate-limit';
import { extractParentCompanyName, resolveDisplayLogoUrls } from '@/lib/company-logo';
import { buildCompanyShowcaseProfile } from '@/lib/company-showcase';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorshipAllCountries,
  type CompanySponsorshipSummaryItem,
} from '@/lib/company-sponsorship-service';
import { jobReadTable } from '@/lib/job-read-source';
import { aggregateCompanyJobStats, type CompanyJobStatRow, type CompanyJobStats } from '@/lib/company-hub';
import { isMarqueeSTierBrand } from '@/lib/company-quality-tier';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const COMPANY_PROFILE_COLUMNS = 'id,name,domain,logo_url,logo_status,description,industry,size_band,hq_country,quality_tier,profile_status,profile_source_url';
const COMPANY_PROFILE_COLUMNS_0183 = `${COMPANY_PROFILE_COLUMNS},listed_status,ticker,exchange,employees,website,profile_fields,enrichment_source,enriched_at,wikidata_qid,sec_cik`;

const HUB_CACHE_TTL_MS = 5 * 60 * 1000;
const HUB_CACHE_MAX = 300;
const STAT_SAMPLE_LIMIT = 4000;

interface CompanyHubPayload {
  company: {
    id: number | null;
    name: string;
    logo_url: string | null;
    logo_fallback_url: string | null;
    quality_tier: string | null;
    description: string | null;
    industry: string | null;
    size_band: string | null;
    hq_country: string | null;
    website: string | null;
    domain: string | null;
    listed_status: 'public' | 'private' | 'unknown';
    ticker: string | null;
    exchange: string | null;
    employees: number | null;
    sources: Array<{ kind: string; label: string; url: string | null }>;
  };
  sponsorship: CompanySponsorshipSummaryItem[];
  stats: CompanyJobStats;
}

const hubCache = new Map<string, { value: CompanyHubPayload; expiresAt: number }>();

function setHubCached(key: string, value: CompanyHubPayload): void {
  if (hubCache.size >= HUB_CACHE_MAX && !hubCache.has(key)) {
    const first = hubCache.keys().next().value;
    if (first !== undefined) hubCache.delete(first);
  }
  hubCache.set(key, { value, expiresAt: Date.now() + HUB_CACHE_TTL_MS });
}

async function fetchCompanyMasterRow(
  client: ReturnType<typeof getSupabaseClient>,
  name: string,
): Promise<Record<string, unknown> | null> {
  const runSelect = async (columns: string) => {
    const exact = await client
      .from('companies')
      .select(columns)
      .eq('name', name)
      .maybeSingle();
    if (!exact.error && exact.data) {
      return { row: exact.data as unknown as Record<string, unknown>, error: null };
    }
    if (exact.error) {
      return { row: null, error: exact.error };
    }
    // Case-insensitive exact fallback (safe: escapes LIKE wildcards)
    const escaped = name.replace(/[%_\\]/g, '\\$&');
    const ci = await client
      .from('companies')
      .select(columns)
      .ilike('name', escaped)
      .limit(1)
      .maybeSingle();
    return {
      row: (ci.data ?? null) as unknown as Record<string, unknown> | null,
      error: ci.error,
    };
  };

  let attempt = await runSelect(COMPANY_PROFILE_COLUMNS_0183);
  if (attempt.error) {
    attempt = await runSelect(COMPANY_PROFILE_COLUMNS);
  }
  return attempt.error ? null : attempt.row;
}

async function fetchExactVolume(
  client: ReturnType<typeof getSupabaseClient>,
  name: string,
): Promise<number | null> {
  try {
    const { data, error } = await client
      .from('company_job_volume')
      .select('active_jobs')
      .eq('name_key', name.trim().toLowerCase())
      .maybeSingle();
    if (error || !data) return null;
    const n = Number((data as { active_jobs?: unknown }).active_jobs);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  } catch {
    return null;
  }
}

async function fetchCuratedOverride(
  client: ReturnType<typeof getSupabaseClient>,
  name: string,
): Promise<Record<string, unknown> | null> {
  try {
    const { data, error } = await client
      .from('company_config')
      .select('company_name,logo_url,short_desc,industry,headquarters')
      .eq('company_name', name)
      .maybeSingle();
    if (error || !data) return null;
    return data as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function fetchCompanyStatRows(
  client: ReturnType<typeof getSupabaseClient>,
  canonicalName: string,
): Promise<CompanyJobStatRow[]> {
  try {
    const { data, error } = await client
      .from(jobReadTable())
      .select('country_code,employment_kind,workplace_type,direction_code,direction')
      .eq('is_active', true)
      .eq('company', canonicalName)
      .limit(STAT_SAMPLE_LIMIT);
    if (!error && Array.isArray(data)) {
      return data as CompanyJobStatRow[];
    }
    // Fallback without direction_code if running against pre-0181 schema
    const fallback = await client
      .from(jobReadTable())
      .select('country_code,employment_kind,workplace_type,direction')
      .eq('is_active', true)
      .eq('company', canonicalName)
      .limit(STAT_SAMPLE_LIMIT);
    return !fallback.error && Array.isArray(fallback.data)
      ? (fallback.data as CompanyJobStatRow[])
      : [];
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  try {
    const denied = await requireJobAccess(request);
    if (denied) {
      if (!isPublicJobDetailEnabled() && !isGuestJobBrowseEnabled()) return denied;
      const limited = await enforcePublicJobRateLimit(request);
      if (limited) return limited;
    }

    const rawName = (request.nextUrl.searchParams.get('name') || '').trim();
    if (!rawName || rawName.length > 160) {
      return NextResponse.json(
        { error: 'Missing or invalid company name' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const cacheKey = rawName.toLowerCase();
    const cached = hubCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.value, {
        headers: { 'Cache-Control': 'private, max-age=120', 'X-Company-Hub-Cache': 'hit' },
      });
    }

    const client = getSupabaseClient();
    const [masterRow, curatedRow, exactVolume, sponsorIndex] = await Promise.all([
      fetchCompanyMasterRow(client, rawName),
      fetchCuratedOverride(client, rawName),
      fetchExactVolume(client, rawName),
      loadCompanySponsorshipIndex(),
    ]);

    const canonicalName = (typeof masterRow?.name === 'string' && masterRow.name.trim())
      ? masterRow.name.trim()
      : rawName;

    const statRows = await fetchCompanyStatRows(client, canonicalName);
    const stats = aggregateCompanyJobStats(statRows, exactVolume);

    if (!masterRow && stats.active_jobs === 0) {
      return NextResponse.json(
        { error: 'Company not found' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Resolve stored own-storage logo (falling back to parent brand if needed)
    let storedLogo = (typeof masterRow?.logo_url === 'string' && masterRow.logo_url.trim())
      ? masterRow.logo_url.trim()
      : (typeof curatedRow?.logo_url === 'string' && curatedRow.logo_url.trim() ? curatedRow.logo_url.trim() : null);
    if (!storedLogo) {
      const parentName = extractParentCompanyName(canonicalName);
      if (parentName) {
        const parentRow = await fetchCompanyMasterRow(client, parentName);
        if (typeof parentRow?.logo_url === 'string' && parentRow.logo_url.trim()) {
          storedLogo = parentRow.logo_url.trim();
        }
      }
    }

    const showcase = buildCompanyShowcaseProfile({
      companyRow: masterRow,
      companyInfo: curatedRow,
      activeJobs: stats.active_jobs,
    });

    const logos = resolveDisplayLogoUrls(
      canonicalName,
      null,
      storedLogo,
      showcase?.domain ?? null,
      showcase?.website ?? null,
    );

    const companyId = typeof masterRow?.id === 'number' && Number.isFinite(masterRow.id)
      ? Math.trunc(masterRow.id)
      : null;
    const sponsorship = lookupCompanySponsorshipAllCountries(sponsorIndex, companyId, canonicalName);

    const rawTier = typeof masterRow?.quality_tier === 'string' && masterRow.quality_tier.trim()
      ? masterRow.quality_tier.trim().toUpperCase()
      : (isMarqueeSTierBrand(canonicalName) ? 'S' : null);

    const payload: CompanyHubPayload = {
      company: {
        id: companyId,
        name: canonicalName,
        logo_url: logos.logo_url,
        logo_fallback_url: logos.logo_fallback_url,
        quality_tier: rawTier,
        description: showcase?.description ?? null,
        industry: showcase?.industry ?? null,
        size_band: showcase?.size_band ?? null,
        hq_country: showcase?.hq_country ?? null,
        website: showcase?.website ?? null,
        domain: showcase?.domain ?? null,
        listed_status: showcase?.listed_status ?? 'unknown',
        ticker: showcase?.ticker ?? null,
        exchange: showcase?.exchange ?? null,
        employees: showcase?.employees ?? null,
        sources: showcase?.sources ?? [],
      },
      sponsorship,
      stats,
    };

    setHubCached(cacheKey, payload);
    if (canonicalName.toLowerCase() !== cacheKey) {
      setHubCached(canonicalName.toLowerCase(), payload);
    }

    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'private, max-age=120', 'X-Company-Hub-Cache': 'miss' },
    });
  } catch (error) {
    console.error('Error loading company hub:', error);
    return NextResponse.json(
      { error: 'Failed to load company profile' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
