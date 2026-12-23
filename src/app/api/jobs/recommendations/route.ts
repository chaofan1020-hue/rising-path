import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAuthContext, unauthorizedResponse } from '@/lib/auth-server';
import { consumeAuthRateLimit } from '@/lib/auth-security';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { fetchStoredCompanyLogos } from '@/lib/company-logo-source';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorship,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import { buildJobCardV2 } from '@/lib/job-card-v2';
import { isDisplayableJobDescription, sanitizeJobContent } from '@/lib/job-content';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { cleanJobLocation } from '@/lib/job-location';
import { jobReadTable } from '@/lib/job-read-source';
import { configuredAiMatchRegionScopeKeys } from '@/lib/job-region-scope';
import {
  buildRecommendationContext,
  type ResumeContextInput,
} from '@/lib/job-recommendation-context';
import {
  RECOMMENDATION_CACHE_TTL_MS,
  RECOMMENDATION_RATE_LIMIT,
  RECOMMENDATION_RETRIEVAL_LIMIT,
  RECOMMENDATION_SCORE_VERSION,
  RECOMMENDATION_TOP_LIMIT,
  buildRecommendationCacheKey,
  filterActiveCachedEntries,
  isCacheFresh,
  isMarketAllowedForRecommendations,
  jobRecommendationsEnabled,
  rankRecommendationCandidates,
  recommendationDisclaimer,
  recommendationScopeNote,
  shouldShowScoreForMarkets,
  type CachedRecommendationEntry,
  type CachedRecommendationPayload,
  type RecommendationCandidateRow,
  type RecommendationStatus,
} from '@/lib/job-recommendations';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';
import { getUserResume } from '@/lib/resume-selection';
import type { ResumeProfile, UserSegmentation } from '@/lib/resume-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const HYDRATE_JOB_COLUMNS =
  'id,title,company,company_id,region,city,country_code,continent,direction,audience,job_type,employment_kind,employment_category,experience_min_years,experience_max_years,experience_text,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';

const HYDRATE_JOB_COLUMNS_FALLBACK =
  'id,title,company,region,country_code,continent,direction,audience,job_type,employment_category,experience_min_years,experience_max_years,experience_text,salary_range,employment_type,workplace_type,job_url,apply_url,source_url,first_seen_at,requirements_structured,sponsorship,valid_through,deadline_time_zone,deadline_source,salary_source,location_source,field_evidence,is_active,is_closed,posted_at,created_at,updated_at';

const MARKET_TO_SCOPE_LABELS: Record<string, string[]> = {
  us: ['美国'],
  ca: ['加拿大'],
  uk: ['英国'],
  au: ['澳大利亚'],
  hk: ['香港'],
  sg: ['新加坡'],
  china: ['国内一线'],
};

interface HydratedJobRow {
  id: number;
  title: string;
  company: string;
  company_id?: number | null;
  region: string | null;
  city?: string | null;
  country_code?: string | null;
  direction?: string | null;
  job_type?: string | null;
  employment_kind?: string | null;
  employment_type?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  salary_range?: string | null;
  workplace_type?: string | null;
  job_url?: string | null;
  apply_url?: string | null;
  source_url?: string | null;
  first_seen_at?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  valid_through?: string | null;
  deadline_source?: string | null;
  salary_source?: string | null;
  location_source?: string | null;
  sponsorship?: string | null;
  is_active?: boolean | null;
  is_closed?: boolean | null;
  requirements_structured?: { facets?: { skills?: unknown } } | null;
  field_evidence?: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
  description?: string | null;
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

function emptyPayload(
  status: RecommendationStatus,
  locale: AppLocale,
  extra: Record<string, unknown> = {},
  elapsedMs = 0,
): NextResponse {
  return NextResponse.json(
    {
      status,
      items: [],
      meta: {
        disclaimer: recommendationDisclaimer(locale),
        scoreVersion: RECOMMENDATION_SCORE_VERSION,
        showScore: false,
        cached: false,
        latencyMs: elapsedMs,
        ...extra,
      },
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Recommendations-Cache': 'bypass',
        'X-Recommendations-Ms': String(elapsedMs),
      },
    },
  );
}

async function fetchLiveJobsByIds(
  client: SupabaseClient,
  jobIds: number[],
): Promise<Map<number, HydratedJobRow>> {
  const map = new Map<number, HydratedJobRow>();
  if (jobIds.length === 0) return map;
  const table = jobReadTable();

  const runQuery = (columns: string) =>
    client
      .from(table)
      .select(columns)
      .in('id', jobIds)
      .eq('is_active', true)
      .or('is_closed.is.null,is_closed.eq.false');

  let res = await runQuery(HYDRATE_JOB_COLUMNS);
  if (res.error && /column .* does not exist/i.test(res.error.message)) {
    res = await runQuery(HYDRATE_JOB_COLUMNS_FALLBACK);
  }
  if (res.error) {
    throw new Error(`回表读取岗位详情失败: ${res.error.message}`);
  }
  for (const row of (res.data || []) as unknown as HydratedJobRow[]) {
    if (typeof row.id === 'number') map.set(row.id, row);
  }
  return map;
}

async function hydrateRecommendationCards(
  client: SupabaseClient,
  entries: CachedRecommendationEntry[],
  liveJobsById: Map<number, HydratedJobRow>,
  showScore: boolean,
): Promise<Array<Record<string, unknown>>> {
  const active = filterActiveCachedEntries(entries, liveJobsById, showScore);
  if (active.length === 0) return [];

  const companies = [...new Set(active.map((row) => String(row.job.company || '')).filter(Boolean))];
  const [storedLogos, companyMastersRes, sponsorIndex] = await Promise.all([
    companies.length > 0 ? fetchStoredCompanyLogos(client, companies) : Promise.resolve(new Map<string, string>()),
    companies.length > 0
      ? client
        .from('companies')
        .select('name,description,industry,size_band,hq_country,listed_status,ticker,exchange,employees,website,domain')
        .in('name', companies)
      : Promise.resolve({ data: [], error: null }),
    loadCompanySponsorshipIndex(),
  ]);

  const companyMeta = new Map<string, CompanyMasterRow>();
  if (!companyMastersRes.error && Array.isArray(companyMastersRes.data)) {
    for (const row of companyMastersRes.data as CompanyMasterRow[]) {
      if (row.name) companyMeta.set(row.name, row);
    }
  }

  return active.map(({ entry, job }) => {
    const sanitized = sanitizeJobContent(job);
    if (!isDisplayableJobDescription(sanitized.description)) sanitized.description = null;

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
    const meta = companyMeta.get(String(job.company || ''));
    const logos = resolveDisplayLogoUrls(
      job.company,
      typeof job.job_url === 'string' ? job.job_url : null,
      storedLogos.get(job.company) || null,
      meta?.domain ?? null,
      meta?.website ?? null,
    );
    const companyCountry = typeof sanitized.country_code === 'string' ? sanitized.country_code : null;
    const sponsorRecord = lookupCompanySponsorship(
      sponsorIndex,
      typeof job.company_id === 'number' ? job.company_id : null,
      job.company,
      companyCountry,
    );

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
      is_active: job.is_active !== false,
      company_meta: {
        name: job.company,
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
      ...logos,
      recommendation: {
        rank: entry.rank,
        display_score: entry.display_score,
        tier: entry.tier,
        reasons: entry.reasons,
        gap: entry.gap,
      },
    };
  });
}

async function readCachedRecommendations(
  client: SupabaseClient,
  params: { userId: string; resumeId: number; cacheKey: string },
): Promise<{ runId: string; createdAt: string; payload: CachedRecommendationPayload } | null> {
  const sinceIso = new Date(Date.now() - RECOMMENDATION_CACHE_TTL_MS).toISOString();
  const { data, error } = await client
    .from('ai_match_runs')
    .select('id, created_at, result')
    .eq('user_id', params.userId)
    .eq('resume_id', params.resumeId)
    .eq('kind', 'recommendations')
    .eq('cache_key', params.cacheKey)
    .gte('created_at', sinceIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    if (/column .* does not exist|kind|cache_key|result/i.test(error.message)) {
      return null;
    }
    console.warn('[Recommendations] cache read failed:', error.message);
    return null;
  }
  if (!data || !isCacheFresh(data.created_at) || !data.result || typeof data.result !== 'object') {
    return null;
  }
  const payload = data.result as CachedRecommendationPayload;
  if (!Array.isArray(payload.items)) return null;
  return {
    runId: String(data.id),
    createdAt: String(data.created_at),
    payload,
  };
}

async function persistRecommendationsCache(
  client: SupabaseClient,
  params: {
    userId: string;
    resumeId: number;
    profileVersion: number;
    cacheKey: string;
    locale: AppLocale;
    filters: Record<string, unknown>;
    payload: CachedRecommendationPayload;
    requestId: string;
  },
): Promise<string | null> {
  const jobIds = params.payload.items.map((item) => item.job_id);
  const { data, error } = await client
    .from('ai_match_runs')
    .insert({
      user_id: params.userId,
      resume_id: params.resumeId,
      resume_profile_version: params.profileVersion,
      preview: false,
      locale: params.locale,
      kind: 'recommendations',
      cache_key: params.cacheKey,
      filters: params.filters,
      retrieved_count: params.payload.retrieved_count,
      suitable_count: params.payload.suitable_count,
      selected_count: jobIds.length,
      explained_count: jobIds.length,
      exclusion_counts: params.payload.exclusion_counts,
      quality: {
        score_version: params.payload.score_version,
        show_score: params.payload.show_score,
        markets: params.payload.markets,
      },
      job_ids: jobIds,
      result: params.payload,
      request_id: params.requestId,
    })
    .select('id')
    .maybeSingle();

  if (error) {
    if (!/column .* does not exist|kind|cache_key|result/i.test(error.message)) {
      console.warn('[Recommendations] cache persist skipped:', error.message);
    }
    return null;
  }
  return typeof data?.id === 'string' ? data.id : null;
}

async function retrieveCandidatesV8Light(
  client: SupabaseClient,
  params: { regionScopes: string[]; directions: string[]; limit: number },
): Promise<RecommendationCandidateRow[]> {
  // Pass empty p_terms so PostgreSQL skips ts_rank_cd TOAST decompression on
  // ai_match_search across 6000 rows; v2 deterministic rules do all scoring.
  const lightArgs = {
    p_terms: [] as string[],
    p_region_scopes: params.regionScopes,
    p_directions: params.directions,
    p_limit: params.limit,
  };
  const light = await client.rpc('search_ai_match_candidates_v8_light', lightArgs);
  if (!light.error && Array.isArray(light.data)) {
    return light.data as RecommendationCandidateRow[];
  }
  if (light.error && !/function .* does not exist/i.test(light.error.message)) {
    throw new Error(`候选池检索失败(v8_light): ${light.error.message}`);
  }

  // Fallback for local test stacks where 0194 has not been applied yet.
  const fallback = await client.rpc('search_ai_match_candidates_v7', {
    p_terms: [] as string[],
    p_region_scopes: params.regionScopes.filter((scope) => scope !== 'china'),
    p_directions: params.directions,
    p_limit: Math.min(params.limit, 300),
  });
  if (fallback.error) {
    throw new Error(`候选池检索失败(fallback): ${fallback.error.message}`);
  }
  return (fallback.data || []) as RecommendationCandidateRow[];
}

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  const auth = await getAuthContext(request);
  if (!auth) return unauthorizedResponse(request, locale);

  if (!jobRecommendationsEnabled()) {
    return emptyPayload('disabled', locale, { resumeId: null }, Date.now() - startedAt);
  }

  const rate = await consumeAuthRateLimit(
    `jobs-recommendations:${auth.user.id}`,
    RECOMMENDATION_RATE_LIMIT.limit,
    RECOMMENDATION_RATE_LIMIT.windowSeconds,
    RECOMMENDATION_RATE_LIMIT.blockSeconds,
  );
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Too many requests. Please try again later.',
          'zh-TW': '請求過於頻繁，請稍後再試',
          'zh-CN': '请求过于频繁，请稍后再试',
        }),
        code: 'RATE_LIMITED',
        retryAfterSeconds: rate.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { 'Retry-After': String(rate.retryAfterSeconds) },
      },
    );
  }

  const rawResumeId = request.nextUrl.searchParams.get('resumeId');
  const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';
  if (rawResumeId !== null && rawResumeId.trim() !== '') {
    const parsed = Number(rawResumeId);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return NextResponse.json(
        {
          error: pickLocale(locale, {
            en: 'resumeId must be a positive integer',
            'zh-TW': 'resumeId 必須為正整數',
            'zh-CN': 'resumeId 必须为正整数',
          }),
          code: 'INVALID_RESUME_ID',
        },
        { status: 400 },
      );
    }
  }

  try {
    const resume = await getUserResume(auth.client, auth.user.id, rawResumeId);
    if (!resume) {
      return emptyPayload('no_resume', locale, { resumeId: null }, Date.now() - startedAt);
    }

    const processingStatus = typeof resume.processing_status === 'string' ? resume.processing_status : null;
    if (processingStatus !== 'ready') {
      return emptyPayload(
        'parsing',
        locale,
        { resumeId: resume.id, processingStatus },
        Date.now() - startedAt,
      );
    }

    const profileVersion = Number(resume.profile_version);
    if (
      resume.segmentation_confirmed !== true
      || !resume.profile
      || !resume.segmentation
      || !Number.isInteger(profileVersion)
      || profileVersion <= 0
    ) {
      return emptyPayload(
        'needs_confirmation',
        locale,
        {
          resumeId: resume.id,
          profileVersion: Number.isInteger(profileVersion) && profileVersion > 0 ? profileVersion : null,
          segmentationConfirmed: resume.segmentation_confirmed === true,
        },
        Date.now() - startedAt,
      );
    }

    const ctx = buildRecommendationContext(resume as ResumeContextInput);
    if (!isMarketAllowedForRecommendations(ctx.markets)) {
      return emptyPayload(
        'market_unavailable',
        locale,
        {
          resumeId: resume.id,
          profileVersion,
          markets: ctx.markets,
          reason: pickLocale(locale, {
            en: 'Recommendation scores are not yet enabled for your target market. Use the job filters to browse the latest openings.',
            'zh-TW': '目前目標市場暫未開啟推薦分，請使用相關職位篩選查看最新職缺',
            'zh-CN': '当前目标市场暂未开启推荐分，请使用相关岗位筛选查看最新职位',
          }),
        },
        Date.now() - startedAt,
      );
    }

    const showScore = shouldShowScoreForMarkets(ctx.markets);
    const cacheKey = buildRecommendationCacheKey({
      resumeId: resume.id,
      profileVersion,
      segmentation: resume.segmentation as Record<string, unknown>,
      scoreVersion: RECOMMENDATION_SCORE_VERSION,
      markets: ctx.markets,
      showScore,
      locale,
    });

    // 1. Check 6h cache unless caller explicitly requested refresh=1
    if (!forceRefresh) {
      const cached = await readCachedRecommendations(auth.client, {
        userId: auth.user.id,
        resumeId: resume.id,
        cacheKey,
      });
      if (cached) {
        const jobIds = cached.payload.items.map((item) => item.job_id);
        const liveById = await fetchLiveJobsByIds(auth.client, jobIds);
        const hydrated = await hydrateRecommendationCards(
          auth.client,
          cached.payload.items,
          liveById,
          showScore,
        );
        const elapsedMs = Date.now() - startedAt;
        return NextResponse.json(
          {
            status: hydrated.length > 0 ? 'ready' : 'no_candidates',
            items: hydrated,
            meta: {
              runId: cached.runId,
              resumeId: resume.id,
              profileVersion,
              markets: ctx.markets,
              scoreVersion: cached.payload.score_version,
              showScore,
              disclaimer: recommendationDisclaimer(locale),
              scopeNote: recommendationScopeNote(locale),
              cached: true,
              cachedAt: cached.createdAt,
              retrievedCount: cached.payload.retrieved_count,
              suitableCount: cached.payload.suitable_count,
              droppedInactiveCount: Math.max(0, cached.payload.items.length - hydrated.length),
              latencyMs: elapsedMs,
            },
          },
          {
            status: 200,
            headers: {
              'Cache-Control': 'private, no-store',
              'X-Recommendations-Cache': 'hit',
              'X-Recommendations-Ms': String(elapsedMs),
            },
          },
        );
      }
    }

    // 2. Cache miss -> v8_light 6000 retrieval + deterministic v2 scoring
    const scopeLabels = ctx.markets.flatMap((market) => MARKET_TO_SCOPE_LABELS[market] || []);
    const regionScopes = configuredAiMatchRegionScopeKeys(scopeLabels);
    const candidates = await retrieveCandidatesV8Light(auth.client, {
      regionScopes,
      directions: ctx.retrievalDirections,
      limit: RECOMMENDATION_RETRIEVAL_LIMIT,
    });

    const jobTypes = ctx.filters.kind.filter(
      (value): value is '实习' | '校招' | '社招' => value === '实习' || value === '校招' || value === '社招',
    );
    const ranked = rankRecommendationCandidates(
      candidates,
      {
        profile: resume.profile as ResumeProfile,
        segmentation: resume.segmentation as UserSegmentation,
        jobTypes,
      },
      { limit: RECOMMENDATION_TOP_LIMIT, showScore, locale },
    );

    const cachePayload: CachedRecommendationPayload = {
      score_version: RECOMMENDATION_SCORE_VERSION,
      show_score: showScore,
      disclaimer: recommendationDisclaimer(locale),
      markets: ctx.markets,
      retrieved_count: ranked.retrievedCount,
      suitable_count: ranked.suitableCount,
      exclusion_counts: ranked.exclusionCounts,
      items: ranked.items,
    };

    const requestId = randomUUID();
    const [liveById, runId] = await Promise.all([
      fetchLiveJobsByIds(auth.client, ranked.items.map((item) => item.job_id)),
      persistRecommendationsCache(auth.client, {
        userId: auth.user.id,
        resumeId: resume.id,
        profileVersion,
        cacheKey,
        locale,
        filters: {
          markets: ctx.markets,
          region_scopes: regionScopes,
          directions: ctx.retrievalDirections,
          job_types: jobTypes,
        },
        payload: cachePayload,
        requestId,
      }),
    ]);

    const hydrated = await hydrateRecommendationCards(auth.client, ranked.items, liveById, showScore);
    const elapsedMs = Date.now() - startedAt;

    return NextResponse.json(
      {
        status: hydrated.length > 0 ? 'ready' : 'no_candidates',
        items: hydrated,
        meta: {
          runId,
          resumeId: resume.id,
          profileVersion,
          markets: ctx.markets,
          scoreVersion: RECOMMENDATION_SCORE_VERSION,
          showScore,
          disclaimer: recommendationDisclaimer(locale),
          scopeNote: recommendationScopeNote(locale),
          cached: false,
          cachedAt: new Date().toISOString(),
          retrievedCount: ranked.retrievedCount,
          suitableCount: ranked.suitableCount,
          droppedInactiveCount: Math.max(0, ranked.items.length - hydrated.length),
          latencyMs: elapsedMs,
        },
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'private, no-store',
          'X-Recommendations-Cache': 'miss',
          'X-Recommendations-Ms': String(elapsedMs),
        },
      },
    );
  } catch (error) {
    console.error('[Recommendations] failed:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to generate job recommendations. Please try again later.',
          'zh-TW': '產生職位推薦失敗，請稍後重試',
          'zh-CN': '生成岗位推荐失败，请稍后重试',
        }),
        code: 'RECOMMENDATIONS_ERROR',
      },
      { status: 500 },
    );
  }
}
