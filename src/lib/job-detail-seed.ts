import { getSupabaseClient } from '@/storage/database/supabase-client';
import { jobReadTable } from '@/lib/job-read-source';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { JOB_DETAIL_COLUMNS, JOB_DETAIL_COMPANY_JOIN, buildJobDetailPayload } from '@/lib/job-detail-payload';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { cleanJobLocation } from '@/lib/job-location';

/**
 * 详情页首屏数据（E4b）：服务端先把岗位渲染出来，客户端不用等 /api/jobs 回来才有内容。
 *
 * 字段处理必须和 /api/jobs/[id] 的 GET 保持一致（logo 解析 + 字段门禁 + 瘦身），
 * 两边现在共用 `buildJobDetailPayload`——以前各写一套，出现过「SSR 有薪资、接口
 * 回来变 null」的打架。刻意不做链接健康检查（会外网抓取、拖慢 TTFB），那个由
 * `POST /api/jobs/[id]/verify` 负责。
 *
 * 性能（E4b-TTFB）：主查询之后，logo/公司档案/同公司岗位全部并行，
 * 公司档案与 logo 合并成一次 companies 查询——串行查询会把 TTFB 拖到 2.8s。
 */
const COMPANY_COLUMNS = 'name,domain,logo_url,logo_status,description,industry,size_band,hq_country,profile_status,profile_source_url';
// 0183 adds the employer profile columns. Code can reach an environment before
// the migration, so the projection has two shapes (see loadCompanyRow).
const COMPANY_COLUMNS_0183 = `${COMPANY_COLUMNS},listed_status,ticker,exchange,employees,website`;
const SEED_CACHE_TTL_MS = 60_000;
const seedCache = new Map<string, { expiresAt: number; value: JobDetailSeed }>();

export interface JobDetailSeed {
  id: number;
  title: string;
  company: string;
  job: Record<string, unknown>;
  relatedJobs: Array<{ id: number; title: string; region: string | null }>;
  companyOpenRoles: number | null;
}

interface RelatedJobSeed {
  id: number;
  title: string;
  region: string | null;
  location_source?: string | null;
}

interface CompanySeedRow {
  name?: string;
  logo_url?: string | null;
  logo_status?: string | null;
  domain?: string | null;
  description?: string | null;
  industry?: string | null;
  size_band?: string | null;
  hq_country?: string | null;
  profile_status?: string | null;
  profile_source_url?: string | null;
  // 0183 profile fields; absent on the pre-0183 projection.
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  employees?: number | null;
  website?: string | null;
}

/**
 * 公司主数据行：先按 0183 之后的列读（上市状态/代码/交易所/员工数/官网）。
 *
 * PostgREST 遇到不存在的列会让整条 select 报错，所以迁移未落地时必须降级到
 * 0183 之前的列重试一次：否则详情首屏连公司 logo、一句话简介、行业规模都会
 * 一起消失，只因为多了几个还没上线的字段。降级后新字段为 undefined，
 * 由渲染方按 null/unknown 处理。
 */
async function loadCompanyRow(
  client: ReturnType<typeof getSupabaseClient>,
  company: string,
): Promise<CompanySeedRow | null> {
  const read = (columns: string) => client
    .from('companies')
    .select(columns)
    .eq('name', company)
    .maybeSingle();
  try {
    const enriched = await read(COMPANY_COLUMNS_0183);
    if (!enriched.error) return (enriched.data ?? null) as unknown as CompanySeedRow | null;
    console.warn('[job-detail-seed] company profile columns unavailable; retrying with the pre-0183 projection', {
      code: enriched.error.code,
      message: enriched.error.message,
    });
    const legacy = await read(COMPANY_COLUMNS);
    if (legacy.error) return null;
    return (legacy.data ?? null) as unknown as CompanySeedRow | null;
  } catch {
    return null;
  }
}

/**
 * 匿名访客拉 /api/jobs?company= 会 401，同公司岗位区块就空着。
 * 首屏顺手把这块也查好，登录用户后续仍会被接口结果覆盖。
 */
async function loadRelatedJobs(
  client: ReturnType<typeof getSupabaseClient>,
  company: string,
  currentId: number,
): Promise<{ relatedJobs: RelatedJobSeed[]; companyOpenRoles: number | null }> {
  try {
    const [list, count] = await Promise.all([
      client
        .from(jobReadTable())
        .select('id,title,region,location_source')
        .eq('is_active', true)
        .eq('company', company)
        .neq('id', currentId)
        .order('created_at', { ascending: false })
        .limit(4),
      client
        .from(jobReadTable())
        .select('id', { count: 'exact', head: true })
        .eq('is_active', true)
        .eq('company', company),
    ]);
    const jobs = (list.data ?? []) as RelatedJobSeed[];
    const total = typeof count.count === 'number' ? count.count : null;
    return {
      relatedJobs: jobs.map((job) => {
        const cleaned = cleanJobLocation(job.region);
        const verified = Boolean(cleaned) && isVerifiedField(cleaned, job.location_source);
        return { id: job.id, title: job.title, region: verified ? cleaned : null };
      }),
      companyOpenRoles: total !== null && total > 0 ? total : null,
    };
  } catch {
    return { relatedJobs: [], companyOpenRoles: null };
  }
}

/** logo 与公司档案一次查完：两个都只需要 companies 的一行。 */
async function loadCompanySeed(
  client: ReturnType<typeof getSupabaseClient>,
  company: string,
): Promise<{ storedLogo: string | null; profile: Record<string, unknown> | null }> {
  const [logos, companies] = await Promise.all([
    client.from('company_logos').select('logo_url').eq('company_name', company).maybeSingle().then(
      (result) => result.data as { logo_url?: string | null } | null,
      () => null,
    ),
    loadCompanyRow(client, company),
  ]);

  const companyLogo = companies && companies.logo_status === 'ok' && companies.logo_url ? companies.logo_url : null;
  const storedLogo = logos?.logo_url || companyLogo || null;
  const profile = companies && companies.profile_status !== 'missing' ? companies : null;
  return { storedLogo, profile: profile as Record<string, unknown> | null };
}

export async function loadJobDetailSeed(id: string): Promise<JobDetailSeed | null> {
  if (!/^\d+$/.test(id)) return null;
  const cached = seedCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(jobReadTable())
    .select(`${JOB_DETAIL_COLUMNS}, ${JOB_DETAIL_COMPANY_JOIN}`)
    .eq('id', id)
    .eq('is_active', true)
    .maybeSingle();
  if (error || !data) {
    console.error('[job-detail-seed] main query failed', id, error?.message, error?.details, error?.code);
    return null;
  }

  const row = data as unknown as Record<string, unknown>;
  const company = typeof row.company === 'string' ? row.company : '';
  const configuredLogo = (row.company_info as { logo_url?: string | null } | null)?.logo_url || null;

  // 主查询之后只等一轮：logo/档案/同公司岗位并发
  const [{ storedLogo, profile }, related] = await Promise.all([
    company ? loadCompanySeed(client, company) : Promise.resolve({ storedLogo: null, profile: null }),
    company ? loadRelatedJobs(client, company, Number(row.id)) : Promise.resolve({ relatedJobs: [], companyOpenRoles: null }),
  ]);

  const logoSource = configuredLogo || storedLogo;
  // 只用抓取管线验证过的域名做 favicon 兜底（不再用公司名拼 .com 猜域名）
  const verifiedDomain = typeof profile?.domain === 'string' ? profile.domain : null;
  const { logo_url, logo_fallback_url } = company
    ? resolveDisplayLogoUrls(
      company,
      typeof row.job_url === 'string' ? row.job_url : null,
      logoSource,
      verifiedDomain,
    )
    : { logo_url: null, logo_fallback_url: null };

  // 门禁 + 瘦身与详情接口同一实现：这里不一致，SSR 和接口回来的内容就会打架。
  const job = buildJobDetailPayload({ ...row, logo_url, logo_fallback_url });

  const seed: JobDetailSeed = {
    id: Number(job.id),
    title: String(job.title ?? ''),
    company: String(job.company ?? ''),
    job: { ...job, company_profile: profile },
    relatedJobs: related.relatedJobs,
    companyOpenRoles: related.companyOpenRoles,
  };

  // 岗位内容分钟级不变，短暂缓存能扛住爬虫和分享预览的重复请求
  if (seedCache.size > 500) seedCache.clear();
  seedCache.set(id, { expiresAt: Date.now() + SEED_CACHE_TTL_MS, value: seed });
  return seed;
}
