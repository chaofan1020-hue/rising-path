import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { buildJobCardV2, type JobCardV2Model } from '@/lib/job-card-v2';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { cleanJobLocation, isMissingLocationText } from '@/lib/job-location';
import { requireJobAccess } from '@/lib/job-access';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import { isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { enforcePublicJobRateLimit } from '@/lib/public-job-rate-limit';
import { jobReadTable } from '@/lib/job-read-source';
import {
  blockAggregatorsEnabled,
  isBlockedAggregatorSource,
  postgrestNotInBlockedAggregatorsValue,
} from '@/lib/job-aggregator-filter';
import {
  extractNormalizedSkills,
  rankSimilarJobCandidates,
  type SimilarJobReason,
} from '@/lib/job-similar-ranker';

/**
 * 相似岗位：详情抽屉右侧的「看看类似的」（Stage U7-2 升级）。
 *
 * 融合技能重合度（GIN `skill_tags` 候选池 + Jaccard）、职级/经验兼容度（避免给实习生推总监岗）、
 * 细分赛道（`direction_code`）/ 职能（`job_function`）、标题词项与地理邻近度，并限流单公司 ≤2。
 * 输出与列表卡一致的 `card_v2`，外加 `reason`、`shared_skills`、`level_match`。
 */
export const dynamic = 'force-dynamic';

const SIMILAR_BASE_COLUMNS = [
  'id',
  'title',
  'company',
  'region',
  'direction',
  'country_code',
  'sponsorship',
  'employment_type',
  'employment_category',
  'experience_min_years',
  'experience_max_years',
  'salary_range',
  'salary_source',
  'location_source',
  'posted_at',
  'first_seen_at',
  'created_at',
  'job_url',
  'apply_url',
  'source_url',
  'requirements_structured',
  'field_evidence',
  'workplace_type',
  'is_active',
  'display_status',
].join(',');

const SIMILAR_ENRICHED_COLUMNS = `${SIMILAR_BASE_COLUMNS},city,direction_code,job_function,employment_kind`;

const COMPANY_META_BASE_COLUMNS = 'name,description,industry,hq_country,size_band,logo_url,logo_status';
// 0183 employer profile columns. Code can reach an environment before the
// migration, so the projection has two shapes (see fetchCompanyMetaRows).
const COMPANY_META_COLUMNS = `${COMPANY_META_BASE_COLUMNS},listed_status,ticker,exchange,employees,website`;

interface SimilarJobRow {
  id: number;
  title: string | null;
  company: string | null;
  region: string | null;
  city?: string | null;
  direction: string | null;
  direction_code?: string | null;
  job_function?: string | null;
  country_code: string | null;
  sponsorship: string | null;
  employment_kind?: string | null;
  employment_type: string | null;
  employment_category: string | null;
  experience_min_years: number | string | null;
  experience_max_years: number | string | null;
  salary_range: string | null;
  salary_source: string | null;
  location_source: string | null;
  posted_at: string | null;
  first_seen_at: string | null;
  created_at: string | null;
  job_url: string | null;
  apply_url: string | null;
  source_url: string | null;
  requirements_structured: { facets?: { skills?: unknown } } | null;
  field_evidence: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
  workplace_type: string | null;
  is_active: boolean | null;
  display_status: string | null;
}

interface SeedJobRow {
  id: number;
  title: string | null;
  direction: string | null;
  direction_code?: string | null;
  job_function?: string | null;
  region: string | null;
  city?: string | null;
  country_code: string | null;
  company: string | null;
  employment_kind?: string | null;
  employment_type?: string | null;
  employment_category?: string | null;
  experience_min_years?: number | string | null;
  experience_max_years?: number | string | null;
  requirements_structured?: { facets?: { skills?: unknown } } | null;
  is_active: boolean | null;
}

interface CompanyMetaRow {
  name: string;
  description: string | null;
  industry: string | null;
  hq_country: string | null;
  size_band: string | null;
  logo_url: string | null;
  logo_status: string | null;
  // 0183 profile fields; absent on the pre-0183 projection.
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  employees?: number | null;
  website?: string | null;
}

/**
 * 批量取公司主数据（含 0183 画像列），迁移未落地时降级重试。
 *
 * 「相似岗位」是详情页的附属区块：公司字段读不到也不能影响岗位本身返回。
 * PostgREST 对不存在的列会让整条 select 失败，所以这里先按新列读，失败再用
 * 0183 之前的列读一次；两次都失败就返回空表（卡片照常出，只是没有公司行）。
 */
async function fetchCompanyMetaRows(
  client: ReturnType<typeof getSupabaseClient>,
  names: string[],
): Promise<CompanyMetaRow[]> {
  if (names.length === 0) return [];
  const read = (columns: string) => client.from('companies').select(columns).in('name', names);
  try {
    const enriched = await read(COMPANY_META_COLUMNS);
    if (!enriched.error) return (enriched.data ?? []) as unknown as CompanyMetaRow[];
    console.warn('[similar] company profile columns unavailable; retrying with the pre-0183 projection', {
      code: enriched.error.code,
      message: enriched.error.message,
    });
    const legacy = await read(COMPANY_META_BASE_COLUMNS);
    if (legacy.error) return [];
    return (legacy.data ?? []) as unknown as CompanyMetaRow[];
  } catch {
    return [];
  }
}

function isDisplayableStatus(value: string | null | undefined): boolean {
  return value === 'listed' || value === 'enriched';
}

function buildCard(row: SimilarJobRow, meta: CompanyMetaRow | undefined, storedLogo: string | null): JobCardV2Model {
  // 与列表接口同一道字段门禁：没证据的薪资/地区不上卡片。
  const visibleSalary = isVerifiedField(row.salary_range, row.salary_source) ? row.salary_range : null;
  const cleanedRegion = cleanJobLocation(row.region);
  const visibleRegion = cleanedRegion && isVerifiedField(cleanedRegion, row.location_source) ? cleanedRegion : null;
  const configuredLogo = meta && meta.logo_status === 'ok' ? meta.logo_url : null;
  const logos = resolveDisplayLogoUrls(row.company || '', row.job_url, configuredLogo || storedLogo);
  return buildJobCardV2({
    id: row.id,
    title: row.title,
    company: row.company,
    region: visibleRegion,
    sponsorship: row.sponsorship,
    employment_type: row.employment_type,
    employment_category: row.employment_category,
    experience_min_years: row.experience_min_years,
    experience_max_years: row.experience_max_years,
    salary_range: visibleSalary,
    posted_at: row.posted_at,
    first_seen_at: row.first_seen_at,
    created_at: row.created_at,
    job_url: row.job_url,
    apply_url: row.apply_url,
    source_url: row.source_url,
    requirements_structured: row.requirements_structured,
    field_evidence: row.field_evidence,
    workplace_type: row.workplace_type,
    is_active: row.is_active !== false,
    company_meta: {
      name: row.company || '',
      short_desc: meta?.description ?? null,
      industry: meta?.industry ?? null,
      headquarters: meta?.hq_country ?? null,
      employee_range: meta?.size_band ?? null,
      // 0183 profile fields: unknown/null when the migration has not landed or
      // the company row is missing — never a fabricated listing status.
      listed_status: meta?.listed_status ?? null,
      ticker: meta?.ticker ?? null,
      exchange: meta?.exchange ?? null,
      employees: meta?.employees ?? null,
      website: meta?.website ?? null,
      logo_url: logos.logo_url,
      logo_fallback_url: logos.logo_fallback_url,
    },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // 与详情接口同一套访问控制：登录后权益；访客预览/公开详情放行时按 IP 限流。
  const denied = await requireJobAccess(request);
  if (denied) {
    if (!isPublicJobDetailEnabled() && !isGuestJobBrowseEnabled()) return denied;
    const limited = await enforcePublicJobRateLimit(request);
    if (limited) return limited;
  }

  const { id } = await params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400 });
  }

  const limitParam = request.nextUrl.searchParams.get('limit');
  const parsedLimit = Number.parseInt(limitParam ?? '6', 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 12) : 6;
  const currentId = Number(id);

  try {
    const client = getSupabaseClient();
    const seedSelectEnriched = 'id,title,direction,direction_code,job_function,region,city,country_code,company,employment_kind,employment_type,employment_category,experience_min_years,experience_max_years,requirements_structured,is_active';
    const seedSelectBase = 'id,title,direction,region,country_code,company,employment_type,employment_category,experience_min_years,experience_max_years,requirements_structured,is_active';

    let hasEnrichedCols = true;
    let seedResult = await client
      .from(jobReadTable())
      .select(seedSelectEnriched)
      .eq('id', id)
      .maybeSingle();
    if (seedResult.error && (seedResult.error.code === '42703' || seedResult.error.code === 'PGRST204')) {
      hasEnrichedCols = false;
      seedResult = await client
        .from(jobReadTable())
        .select(seedSelectBase)
        .eq('id', id)
        .maybeSingle();
    }
    if (seedResult.error) throw seedResult.error;
    const allowInactive = request.nextUrl.searchParams.get('allowInactive') === '1';
    const current = seedResult.data as SeedJobRow | null;
    if (!current || (!allowInactive && current.is_active === false)) {
      return NextResponse.json({ error: '岗位不存在' }, { status: 404 });
    }

    const direction = (current.direction ?? '').trim();
    const directionCode = (current.direction_code ?? '').trim().toLowerCase();
    const hasKnownTrack = Boolean(directionCode && directionCode !== 'unknown');
    const jobFunction = (current.job_function ?? '').trim().toLowerCase();
    const hasKnownFn = Boolean(jobFunction && jobFunction !== 'unknown');
    const region = (current.region ?? '').trim();
    const country = (current.country_code ?? '').trim();
    const company = (current.company ?? '').trim();
    const seedSkillList = [...extractNormalizedSkills(current.requirements_structured).keys()].slice(0, 5);

    const excludeAggregators = blockAggregatorsEnabled();
    const cols = hasEnrichedCols ? SIMILAR_ENRICHED_COLUMNS : SIMILAR_BASE_COLUMNS;
    const baseTable = jobReadTable();

    type SimilarQuery = {
      order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): SimilarQuery;
      limit(count: number): Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    };

    const runPoolQuery = async (build: () => unknown, poolLimit: number, ignoreMissingCol = false): Promise<SimilarJobRow[]> => {
      try {
        const query = build() as SimilarQuery;
        const { data, error } = await query
          .order('id', { ascending: false })
          .limit(poolLimit);
        if (error) {
          if (ignoreMissingCol && (error.code === '42703' || error.code === 'PGRST204' || error.code === '42P01')) {
            return [];
          }
          console.warn('[similar] candidate pool skipped:', error.message);
          return [];
        }
        return (data ?? []) as SimilarJobRow[];
      } catch {
        return [];
      }
    };

    const visibleFrom = (tableName: string) => {
      let query = client
        .from(tableName)
        .select(cols)
        .eq('is_active', true)
        .neq('id', currentId)
        .in('display_status', ['listed', 'enriched']);
      if (excludeAggregators) {
        query = query.not('company', 'in', postgrestNotInBlockedAggregatorsValue());
      }
      return query;
    };

    const poolPromises: Array<Promise<SimilarJobRow[]>> = [];
    const poolSize = Math.max(limit * 5, 30);

    // Pool 1: Same track (`direction_code`) or same `job_function` in the same country
    if (hasEnrichedCols && hasKnownTrack && country) {
      poolPromises.push(
        runPoolQuery(() => visibleFrom(baseTable).eq('direction_code', directionCode).eq('country_code', country), poolSize),
      );
    } else if (direction && country) {
      poolPromises.push(
        runPoolQuery(() => visibleFrom(baseTable).eq('direction', direction).eq('country_code', country), poolSize),
      );
    }
    if (hasEnrichedCols && hasKnownFn && country && !hasKnownTrack) {
      poolPromises.push(
        runPoolQuery(() => visibleFrom(baseTable).eq('job_function', jobFunction).eq('country_code', country), poolSize),
      );
    }

    // Pool 2: GIN-indexed skill overlap in the same country via `jobs_search_v1.skill_tags`
    if (hasEnrichedCols && seedSkillList.length > 0 && country) {
      poolPromises.push(
        runPoolQuery(
          () => visibleFrom('jobs_search_v1').overlaps('skill_tags', seedSkillList).eq('country_code', country),
          Math.max(limit * 4, 24),
          true,
        ),
      );
    }

    // Pool 3: Same region + same direction (boosts same-city candidates)
    if (direction && region && !isMissingLocationText(region)) {
      poolPromises.push(
        runPoolQuery(() => visibleFrom(baseTable).eq('direction', direction).eq('region', region), 16),
      );
    }

    const poolResults = await Promise.all(poolPromises);
    const candidateMap = new Map<number, SimilarJobRow>();
    const addCandidates = (rows: SimilarJobRow[]) => {
      for (const row of rows) {
        if (!row || row.id === currentId || candidateMap.has(row.id)) continue;
        if (!isDisplayableStatus(row.display_status)) continue;
        if (
          excludeAggregators
          && isBlockedAggregatorSource({
            company: row.company,
            sourceUrl: row.source_url,
            jobUrl: row.job_url,
            applyUrl: row.apply_url,
          })
        ) {
          continue;
        }
        candidateMap.set(row.id, row);
      }
    };
    poolResults.forEach(addCandidates);

    // Fallback pools when narrow track/skills yielded too few candidates
    if (candidateMap.size < limit * 2) {
      const fallbacks: Array<Promise<SimilarJobRow[]>> = [];
      if (country) {
        fallbacks.push(runPoolQuery(() => visibleFrom(baseTable).eq('country_code', country), 24));
      } else if (region && !isMissingLocationText(region)) {
        fallbacks.push(runPoolQuery(() => visibleFrom(baseTable).eq('region', region), 24));
      }
      if (company) {
        fallbacks.push(runPoolQuery(() => visibleFrom(baseTable).eq('company', company), 12));
      }
      (await Promise.all(fallbacks)).forEach(addCandidates);
    }

    const picked: Array<{ row: SimilarJobRow; reason: SimilarJobReason; sharedSkills: string[]; levelMatch: boolean }> =
      rankSimilarJobCandidates(current, [...candidateMap.values()], limit, 2);

    // 公司 logo / 档案一次批量取，避免每条岗位再查一次。
    // companies 是抽取值，company_config 是人工校对值（与 /api/jobs 同一套优先级：
    // 人工值先占位，抽取值补空）。
    const companyNames = [...new Set(picked.map((item) => item.row.company).filter((name): name is string => Boolean(name)))];
    const metaByCompany = new Map<string, CompanyMetaRow>();
    const logoByCompany = new Map<string, string>();
    if (companyNames.length > 0) {
      const [companyLogos, masters, curated] = await Promise.all([
        client.from('company_logos').select('company_name,logo_url').in('company_name', companyNames).then(
          (result) => (result.data ?? []) as Array<{ company_name: string; logo_url: string | null }>,
          () => [] as Array<{ company_name: string; logo_url: string | null }>,
        ),
        fetchCompanyMetaRows(client, companyNames),
        client.from('company_config').select('company_name,short_desc,industry,headquarters').in('company_name', companyNames).then(
          (result) => (result.data ?? []) as Array<{ company_name: string; short_desc: string | null; industry: string | null; headquarters: string | null }>,
          () => [] as Array<{ company_name: string; short_desc: string | null; industry: string | null; headquarters: string | null }>,
        ),
      ]);
      for (const logo of companyLogos) {
        if (logo.logo_url) logoByCompany.set(logo.company_name, logo.logo_url);
      }
      for (const meta of masters) metaByCompany.set(meta.name, meta);
      for (const row of curated) {
        const current = metaByCompany.get(row.company_name);
        metaByCompany.set(row.company_name, {
          name: row.company_name,
          description: row.short_desc?.trim() || current?.description || null,
          industry: row.industry?.trim() || current?.industry || null,
          hq_country: row.headquarters?.trim() || current?.hq_country || null,
          size_band: current?.size_band ?? null,
          logo_url: current?.logo_url ?? null,
          logo_status: current?.logo_status ?? null,
          // The 0183 profile fields only exist on `companies`; a curated override
          // must never erase a real listing status / ticker / head count.
          listed_status: current?.listed_status ?? null,
          ticker: current?.ticker ?? null,
          exchange: current?.exchange ?? null,
          employees: current?.employees ?? null,
          website: current?.website ?? null,
        });
      }
    }

    const jobs = picked.map(({ row, reason, sharedSkills, levelMatch }) => ({
      ...buildCard(row, metaByCompany.get(row.company || ''), logoByCompany.get(row.company || '') ?? null),
      reason,
      shared_skills: sharedSkills,
      level_match: levelMatch,
    }));

    return NextResponse.json({
      jobId: currentId,
      count: jobs.length,
      jobs,
    }, {
      headers: { 'Cache-Control': 'private, max-age=60' },
    });
  } catch (error) {
    console.error('Error fetching similar jobs:', error);
    return NextResponse.json({ error: '获取相似岗位失败' }, { status: 500 });
  }
}
