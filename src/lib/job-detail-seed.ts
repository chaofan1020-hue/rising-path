import { getSupabaseClient } from '@/storage/database/supabase-client';
import { jobReadTable } from '@/lib/job-read-source';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { isDisplayableJobDescription, sanitizeJobContent } from '@/lib/job-content';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';

/**
 * 详情页首屏数据（E4b）：服务端先把岗位渲染出来，客户端不用等 /api/jobs 回来才有内容。
 *
 * 字段处理必须和 /api/jobs/[id] 的 GET 保持一致（logo 解析 + 字段门禁），
 * 否则 SSR 的内容和接口回来的内容会打架；那边改动时这里要同步。
 * 刻意不做链接健康检查（会外网抓取、拖慢 TTFB），那个仍由接口负责。
 *
 * 性能（E4b-TTFB）：主查询之后，logo/公司档案/同公司岗位全部并行，
 * 公司档案与 logo 合并成一次 companies 查询——串行查询会把 TTFB 拖到 2.8s。
 */
const COMPANY_COLUMNS = 'name,domain,logo_url,logo_status,description,industry,size_band,hq_country,profile_status,profile_source_url';
const SEED_CACHE_TTL_MS = 60_000;
const seedCache = new Map<string, { expiresAt: number; value: JobDetailSeed }>();

export interface JobDetailSeed {
  id: number;
  title: string;
  company: string;
  job: Record<string, unknown>;
  relatedJobs: Array<{ id: number; title: string; region: string }>;
  companyOpenRoles: number | null;
}

interface RelatedJobSeed {
  id: number;
  title: string;
  region: string;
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
        .select('id,title,region')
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
      relatedJobs: jobs.map((job) => ({ id: job.id, title: job.title, region: job.region })),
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
    client.from('companies').select(COMPANY_COLUMNS).eq('name', company).maybeSingle().then(
      (result) => result.data as CompanySeedRow | null,
      () => null,
    ),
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
    .select('*, company_info:company_config(id, company_name, careers_page, logo_url, short_desc, full_desc, headquarters, industry)')
    .eq('id', id)
    .eq('is_active', true)
    .maybeSingle();
  if (error || !data) {
    console.error('[job-detail-seed] main query failed', id, error?.message, error?.details, error?.code);
    return null;
  }

  const company = typeof data.company === 'string' ? data.company : '';
  const configuredLogo = (data.company_info as { logo_url?: string | null } | null)?.logo_url || null;

  // 主查询之后只等一轮：logo/档案/同公司岗位并发
  const [{ storedLogo, profile }, related] = await Promise.all([
    company ? loadCompanySeed(client, company) : Promise.resolve({ storedLogo: null, profile: null }),
    company ? loadRelatedJobs(client, company, Number(data.id)) : Promise.resolve({ relatedJobs: [], companyOpenRoles: null }),
  ]);

  const logoSource = configuredLogo || storedLogo;
  const { logo_url, logo_fallback_url } = company
    ? resolveDisplayLogoUrls(company, data.job_url, logoSource)
    : { logo_url: null, logo_fallback_url: null };

  const sanitized = sanitizeJobContent({ ...data, logo_url, logo_fallback_url }) as Record<string, unknown>;
  if (!isDisplayableJobDescription(sanitized.description)) sanitized.description = null;

  const evidence = sanitized.field_evidence;
  const deadlineSourceType = evidence && typeof evidence === 'object' && !Array.isArray(evidence)
    && typeof (evidence as Record<string, unknown>).source_type === 'string'
    ? (evidence as Record<string, unknown>).source_type as string
    : null;
  if (!isVerifiedField(sanitized.valid_through, typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null)
    || !isDisplayableJobDeadline(sanitized.valid_through, typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null, deadlineSourceType)) {
    sanitized.valid_through = null;
  }
  if (!isVerifiedField(sanitized.salary_range, typeof sanitized.salary_source === 'string' ? sanitized.salary_source : null)) sanitized.salary_range = null;
  if (!isVerifiedField(sanitized.region, typeof sanitized.location_source === 'string' ? sanitized.location_source : null)) sanitized.region = '未注明';

  const seed: JobDetailSeed = {
    id: Number(sanitized.id),
    title: String(sanitized.title ?? ''),
    company: String(sanitized.company ?? ''),
    job: { ...sanitized, company_profile: profile },
    relatedJobs: related.relatedJobs,
    companyOpenRoles: related.companyOpenRoles,
  };

  // 岗位内容分钟级不变，短暂缓存能扛住爬虫和分享预览的重复请求
  if (seedCache.size > 500) seedCache.clear();
  seedCache.set(id, { expiresAt: Date.now() + SEED_CACHE_TTL_MS, value: seed });
  return seed;
}
