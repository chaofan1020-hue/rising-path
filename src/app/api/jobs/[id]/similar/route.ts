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

/**
 * 相似岗位：详情抽屉底部的「看看类似的」。
 *
 * 旧详情页只有「同公司其它岗位」，同公司常常只有 1 条。这里按
 * 同方向 + 同地区（同国家）→ 同国家不限方向 → 同公司 逐级放宽，
 * 只返回 active + 列表可见（display_status）的岗位，排除自身，
 * 输出与列表卡完全一致的 `card_v2` 字段，外加 reason 说明为什么推荐。
 *
 * 取数只读卡片需要的列（不查 description 全文），每条额外只带 reason。
 */
export const dynamic = 'force-dynamic';

type SimilarReason = 'like_direction' | 'like_region' | 'same_company';

const SIMILAR_COLUMNS = [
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

const COMPANY_META_BASE_COLUMNS = 'name,description,industry,hq_country,size_band,logo_url,logo_status';
// 0183 employer profile columns. Code can reach an environment before the
// migration, so the projection has two shapes (see fetchCompanyMetaRows).
const COMPANY_META_COLUMNS = `${COMPANY_META_BASE_COLUMNS},listed_status,ticker,exchange,employees,website`;

interface SimilarJobRow {
  id: number;
  title: string | null;
  company: string | null;
  region: string | null;
  direction: string | null;
  country_code: string | null;
  sponsorship: string | null;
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
  direction: string | null;
  region: string | null;
  country_code: string | null;
  company: string | null;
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
    const { data: seed, error: seedError } = await client
      .from(jobReadTable())
      .select('id,direction,region,country_code,company,is_active')
      .eq('id', id)
      .maybeSingle();

    if (seedError) throw seedError;
    const allowInactive = request.nextUrl.searchParams.get('allowInactive') === '1';
    const current = seed as SeedJobRow | null;
    if (!current || (!allowInactive && current.is_active === false)) {
      return NextResponse.json({ error: '岗位不存在' }, { status: 404 });
    }

    const direction = (current.direction ?? '').trim();
    const region = (current.region ?? '').trim();
    const country = (current.country_code ?? '').trim();
    const company = (current.company ?? '').trim();

    const picked: Array<{ row: SimilarJobRow; reason: SimilarReason }> = [];
    const seen = new Set<number>([currentId]);

    // supabase 的 select 列串是运行时拼的，链式 builder 的类型在这里没有价值；
    // 只约束我们用到的三个方法，执行结果按 SimilarJobRow 收窄。
    type SimilarQuery = {
      not(column: string, operator: string, value: string): SimilarQuery;
      order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): SimilarQuery;
      limit(count: number): Promise<{ data: unknown; error: { message?: string } | null }>;
    };

    const excludeAggregators = blockAggregatorsEnabled();
    const fetchRows = async (build: () => unknown): Promise<SimilarJobRow[]> => {
      const remaining = limit - picked.length;
      if (remaining <= 0) return [];
      const query = build() as SimilarQuery;
      const { data, error } = await query
        .not('id', 'in', `(${[...seen].join(',')})`)
        // 按 id 倒序走主键索引；posted_at 没有索引，同一条 SQL 排序要多花 2-3s
        // （实测 3.0s vs 0.4-1.0s）。id 是序列，倒序≈新入库优先，够用。
        .order('id', { ascending: false })
        .limit(excludeAggregators ? remaining + 6 : remaining);
      if (error) throw new Error(error.message || '相似岗位查询失败');
      return (data ?? []) as SimilarJobRow[];
    };

    const pushRows = (rows: SimilarJobRow[], reason: SimilarReason) => {
      for (const row of rows) {
        if (picked.length >= limit) return;
        if (seen.has(row.id)) continue;
        // display_status 过滤在 SQL 里做了，这里再兜一次空值。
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
          seen.add(row.id);
          continue;
        }
        seen.add(row.id);
        picked.push({ row, reason });
      }
    };

    const collect = async (build: () => unknown, reason: SimilarReason) => {
      pushRows(await fetchRows(build), reason);
    };

    const visible = () => {
      let query = client
        .from(jobReadTable())
        .select(SIMILAR_COLUMNS)
        .eq('is_active', true)
        .neq('id', currentId)
        .in('display_status', ['listed', 'enriched']);
      if (excludeAggregators) {
        query = query.not('company', 'in', postgrestNotInBlockedAggregatorsValue());
      }
      return query;
    };

    // 同方向的两级放宽并行发，省一轮串行等待；结果按「同地区 → 同国家」顺序合并，
    // 保证更贴近的岗位排在前面。
    const directionRounds: Array<{ reason: SimilarReason; promise: Promise<SimilarJobRow[]> }> = [];
    if (direction && region && !isMissingLocationText(region)) {
      directionRounds.push({
        reason: 'like_direction',
        promise: fetchRows(() => visible().eq('direction', direction).eq('region', region)),
      });
    }
    if (direction && country) {
      directionRounds.push({
        reason: 'like_direction',
        promise: fetchRows(() => visible().eq('direction', direction).eq('country_code', country)),
      });
    }
    const directionRows = await Promise.all(directionRounds.map((round) => round.promise));
    directionRounds.forEach((round, index) => pushRows(directionRows[index], round.reason));

    // 同国家，不限方向
    if (picked.length < limit) {
      if (country) {
        await collect(() => visible().eq('country_code', country), 'like_region');
      } else if (region && !isMissingLocationText(region)) {
        await collect(() => visible().eq('region', region), 'like_region');
      }
    }
    // 同公司，其它方向兜底
    if (company && picked.length < limit) {
      await collect(() => visible().eq('company', company), 'same_company');
    }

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

    const jobs = picked.map(({ row, reason }) => ({
      ...buildCard(row, metaByCompany.get(row.company || ''), logoByCompany.get(row.company || '') ?? null),
      reason,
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
