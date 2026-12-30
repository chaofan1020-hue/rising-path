import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { jobReadTable } from '@/lib/job-read-source';
import { sanitizeJobContent } from '@/lib/job-content';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { fetchStoredCompanyLogos } from '@/lib/company-logo-source';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { cleanJobLocation } from '@/lib/job-location';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import { buildJobCardV2 } from '@/lib/job-card-v2';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorship,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import { pickLocale, resolveRequestLocale } from '@/lib/request-locale';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const FAVORITE_LIST_LIMIT = 200;
const FAVORITE_JOB_BATCH_SIZE = 100;

const FAVORITE_JOB_COLUMNS =
  'id,title,company,company_id,region,city,country_code,continent,direction,audience,job_type,employment_kind,employment_category,specialty_domain,specialty_tags,job_function,experience_min_years,experience_max_years,experience_text,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';

const FAVORITE_JOB_COLUMNS_FALLBACK =
  'id,title,company,region,country_code,continent,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,experience_text,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';

interface FavoriteRow {
  id: number;
  job_id: number;
  created_at: string;
  updated_at?: string | null;
}

interface FavoriteJobRow {
  id: number;
  title: string | null;
  company: string | null;
  company_id?: number | null;
  region: string | null;
  city?: string | null;
  country_code?: string | null;
  continent?: string | null;
  direction?: string | null;
  audience?: string | null;
  job_type?: string | null;
  employment_kind?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  salary_range?: string | null;
  employment_type?: string | null;
  workplace_type?: string | null;
  job_url?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
  first_seen_at?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  valid_through?: string | null;
  deadline_time_zone?: string | null;
  deadline_source?: string | null;
  salary_source?: string | null;
  location_source?: string | null;
  sponsorship?: string | null;
  is_active?: boolean | null;
  is_closed?: boolean | null;
  requirements_structured?: { facets?: { skills?: unknown } } | null;
  field_evidence?: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
  [key: string]: unknown;
}

interface CompanyMasterRow {
  name: string;
  description: string | null;
  industry: string | null;
  size_band: string | null;
  hq_country: string | null;
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  employees?: number | null;
  website?: string | null;
  domain?: string | null;
}

function parsePositiveId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function readJobId(request: NextRequest): Promise<number | null> {
  try {
    const body = await request.json();
    return parsePositiveId(body?.job_id ?? body?.jobId);
  } catch {
    return null;
  }
}

async function fetchFavoriteJobRows(
  client: SupabaseClient,
  jobIds: number[],
): Promise<Map<number, FavoriteJobRow>> {
  const byId = new Map<number, FavoriteJobRow>();
  if (jobIds.length === 0) return byId;
  const table = jobReadTable();

  for (let i = 0; i < jobIds.length; i += FAVORITE_JOB_BATCH_SIZE) {
    const chunk = jobIds.slice(i, i + FAVORITE_JOB_BATCH_SIZE);
    const run = (columns: string) =>
      client
        .from(table)
        .select(columns)
        .in('id', chunk);

    let res = await run(FAVORITE_JOB_COLUMNS);
    if (res.error && /column .* does not exist/i.test(res.error.message)) {
      res = await run(FAVORITE_JOB_COLUMNS_FALLBACK);
    }
    if (res.error) {
      throw new Error(`回表读取收藏岗位失败: ${res.error.message}`);
    }
    for (const row of (res.data || []) as unknown as FavoriteJobRow[]) {
      if (typeof row.id === 'number') byId.set(row.id, row);
    }
  }
  return byId;
}

async function hydrateFavoriteJobs(
  client: SupabaseClient,
  favorites: FavoriteRow[],
): Promise<Array<Record<string, unknown>>> {
  const orderedIds: number[] = [];
  const favoritedAtById = new Map<number, string>();
  for (const fav of favorites) {
    const jid = parsePositiveId(fav.job_id);
    if (!jid || favoritedAtById.has(jid)) continue;
    orderedIds.push(jid);
    favoritedAtById.set(jid, fav.created_at);
  }
  if (orderedIds.length === 0) return [];

  const rowsById = await fetchFavoriteJobRows(client, orderedIds);
  const orderedRows = orderedIds
    .map((id) => rowsById.get(id))
    .filter((row): row is FavoriteJobRow => Boolean(row));
  if (orderedRows.length === 0) return [];

  const companies = [...new Set(orderedRows.map((row) => String(row.company || '').trim()).filter(Boolean))];
  const [storedLogos, companyMastersRes, sponsorIndex] = await Promise.all([
    companies.length > 0
      ? fetchStoredCompanyLogos(client, companies).catch(() => new Map<string, string>())
      : Promise.resolve(new Map<string, string>()),
    companies.length > 0
      ? client
        .from('companies')
        .select('name,description,industry,size_band,hq_country,listed_status,ticker,exchange,employees,website,domain')
        .in('name', companies)
      : Promise.resolve({ data: [], error: null }),
    loadCompanySponsorshipIndex().catch(() => null),
  ]);

  const companyMeta = new Map<string, CompanyMasterRow>();
  if (!companyMastersRes.error && Array.isArray(companyMastersRes.data)) {
    for (const row of companyMastersRes.data as CompanyMasterRow[]) {
      if (row.name) companyMeta.set(row.name, row);
    }
  }

  return orderedRows.map((job) => {
    const sanitized = sanitizeJobContent(job);
    const companyName = String(job.company || '').trim();
    const visibleSalary = isVerifiedField(
      sanitized.salary_range,
      typeof sanitized.salary_source === 'string' ? sanitized.salary_source : null,
    );
    const deadlineSourceType =
      sanitized.field_evidence
      && typeof sanitized.field_evidence === 'object'
      && !Array.isArray(sanitized.field_evidence)
      && typeof (sanitized.field_evidence as Record<string, unknown>).source_type === 'string'
        ? ((sanitized.field_evidence as Record<string, unknown>).source_type as string)
        : null;
    const visibleDeadline = isVerifiedField(
      sanitized.valid_through,
      typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null,
    ) && isDisplayableJobDeadline(
      sanitized.valid_through,
      typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null,
      deadlineSourceType,
    );
    const cleanedRegion = cleanJobLocation(typeof sanitized.region === 'string' ? sanitized.region : null);
    const visibleLocation = Boolean(cleanedRegion) && isVerifiedField(
      cleanedRegion,
      typeof sanitized.location_source === 'string' ? sanitized.location_source : null,
    );
    const meta = companyMeta.get(companyName);
    const logos = resolveDisplayLogoUrls(
      companyName,
      typeof job.job_url === 'string' ? job.job_url : null,
      storedLogos.get(companyName) || null,
      meta?.domain ?? null,
      meta?.website ?? null,
    );
    const companyCountry = typeof sanitized.country_code === 'string' ? sanitized.country_code : null;
    const sponsorRecord = sponsorIndex
      ? lookupCompanySponsorship(
        sponsorIndex,
        typeof job.company_id === 'number' ? job.company_id : null,
        companyName,
        companyCountry,
      )
      : null;

    const isActive = job.is_active !== false && job.is_closed !== true;
    const cardV2 = buildJobCardV2({
      id: job.id,
      title: job.title,
      company: job.company,
      region: visibleLocation ? cleanedRegion : null,
      country_code: companyCountry,
      sponsorship: job.sponsorship ?? null,
      company_sponsorship_history: toCompanySponsorshipHistory(sponsorRecord),
      employment_kind: job.employment_kind ?? null,
      job_type: job.job_type ?? null,
      employment_type: job.employment_type ?? null,
      employment_category: job.employment_category ?? null,
      experience_min_years: job.experience_min_years ?? null,
      experience_max_years: job.experience_max_years ?? null,
      salary_range: visibleSalary ? (sanitized.salary_range ?? null) : null,
      posted_at: job.posted_at ?? null,
      first_seen_at: job.first_seen_at ?? null,
      created_at: job.created_at ?? null,
      job_url: job.job_url ?? null,
      apply_url: job.apply_url ?? null,
      source_url: job.source_url ?? null,
      requirements_structured: job.requirements_structured ?? null,
      field_evidence: job.field_evidence ?? null,
      workplace_type: job.workplace_type ?? null,
      is_active: isActive,
      company_meta: {
        name: companyName,
        short_desc: meta?.description?.trim() || null,
        industry: meta?.industry?.trim() || null,
        headquarters: meta?.hq_country?.trim() || null,
        employee_range: meta?.size_band?.trim() || null,
        listed_status: meta?.listed_status ?? null,
        ticker: meta?.ticker ?? null,
        exchange: meta?.exchange ?? null,
        employees: typeof meta?.employees === 'number' ? meta.employees : null,
        website: meta?.website ?? null,
        logo_url: logos.logo_url,
        logo_fallback_url: logos.logo_fallback_url,
      },
    });

    const cleanRow: Record<string, unknown> = { ...sanitized };
    delete cleanRow.requirements_structured;
    delete cleanRow.field_evidence;
    return {
      ...cleanRow,
      card_v2: cardV2,
      employment_kind: cardV2.employment ?? 'unknown',
      salary_range: visibleSalary ? sanitized.salary_range : null,
      valid_through: visibleDeadline ? sanitized.valid_through : null,
      region: visibleLocation ? cleanedRegion : null,
      region_verified: visibleLocation,
      is_active: job.is_active !== false,
      is_closed: job.is_closed === true,
      favorited_at: favoritedAtById.get(job.id) ?? null,
      ...logos,
    };
  });
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const { data, error } = await auth.client
      .from('favorites')
      .select('id, job_id, created_at, updated_at')
      .eq('user_id', auth.user.id)
      .order('created_at', { ascending: false })
      .limit(FAVORITE_LIST_LIMIT);

    if (error) throw new Error(`查询收藏失败: ${error.message}`);
    const favorites = (data || []) as FavoriteRow[];
    let jobs: Array<Record<string, unknown>> = [];
    if (favorites.length > 0) {
      try {
        jobs = await hydrateFavoriteJobs(auth.client, favorites);
      } catch (hydrateError) {
        console.error('[Favorites] Failed to hydrate favorite jobs:', hydrateError);
      }
    }

    return NextResponse.json(
      { favorites, jobs },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    console.error('Error fetching favorites:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load saved jobs',
          'zh-TW': '取得收藏失敗',
          'zh-CN': '获取收藏失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const jobId = await readJobId(request);
    if (!jobId) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid job ID',
            'zh-TW': '職位 ID 無效',
            'zh-CN': '岗位 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const { data: job, error: jobError } = await auth.client
      .from(jobReadTable())
      .select('id')
      .eq('id', jobId)
      .eq('is_active', true)
      .maybeSingle();
    if (jobError) throw new Error(`检查岗位失败: ${jobError.message}`);
    if (!job) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Job not found or no longer active',
            'zh-TW': '職位不存在或已下架',
            'zh-CN': '岗位不存在或已下架',
          }),
        },
        { status: 404 },
      );
    }

    const { data, error } = await auth.client
      .from('favorites')
      .insert({ job_id: jobId, user_id: auth.user.id })
      .select('id, job_id, created_at, updated_at')
      .single();

    if (error?.code === '23505') {
      const { data: existing, error: existingError } = await auth.client
        .from('favorites')
        .select('id, job_id, created_at, updated_at')
        .eq('job_id', jobId)
        .eq('user_id', auth.user.id)
        .single();
      if (existingError || !existing) throw new Error(`读取已有收藏失败: ${existingError?.message || '未找到收藏'}`);
      return NextResponse.json({ favorite: existing, already_exists: true });
    }
    if (error || !data) throw new Error(`创建收藏失败: ${error?.message || '未返回收藏记录'}`);

    return NextResponse.json({ favorite: data }, { status: 201 });
  } catch (error) {
    console.error('Error creating favorite:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to save job',
          'zh-TW': '收藏職位失敗',
          'zh-CN': '收藏岗位失败',
        }),
      },
      { status: 500 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const locale = resolveRequestLocale(request);
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedResponse(request, locale);

    const jobId = await readJobId(request);
    if (!jobId) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'Invalid job ID',
            'zh-TW': '職位 ID 無效',
            'zh-CN': '岗位 ID 无效',
          }),
        },
        { status: 400 },
      );
    }

    const { error } = await auth.client
      .from('favorites')
      .delete()
      .eq('job_id', jobId)
      .eq('user_id', auth.user.id);
    if (error) throw new Error(`取消收藏失败: ${error.message}`);

    return NextResponse.json({ success: true, job_id: jobId });
  } catch (error) {
    console.error('Error deleting favorite:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to remove saved job',
          'zh-TW': '取消收藏失敗',
          'zh-CN': '取消收藏失败',
        }),
      },
      { status: 500 },
    );
  }
}
