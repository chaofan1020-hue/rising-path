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
 */
const PROFILE_COLUMNS = 'name,domain,logo_url,description,industry,size_band,hq_country,profile_status,profile_source_url';

async function getStoredCompanyLogo(company: string): Promise<string | null> {
  try {
    const { data } = await getSupabaseClient()
      .from('company_logos')
      .select('logo_url')
      .eq('company_name', company)
      .maybeSingle();
    if (data?.logo_url) return data.logo_url;
  } catch {
    // 查不到就回落到 favicon
  }
  try {
    const { data } = await getSupabaseClient()
      .from('companies')
      .select('logo_url')
      .eq('name', company)
      .eq('logo_status', 'ok')
      .not('logo_url', 'is', null)
      .maybeSingle();
    if (data?.logo_url) return data.logo_url;
  } catch {
    // companies 表不可用时静默跳过
  }
  return null;
}

async function getCompanyProfile(company: string): Promise<Record<string, unknown> | null> {
  try {
    const { data } = await getSupabaseClient()
      .from('companies')
      .select(PROFILE_COLUMNS)
      .eq('name', company)
      .maybeSingle();
    if (!data || data.profile_status === 'missing') return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface JobDetailSeed {
  id: number;
  title: string;
  company: string;
  job: Record<string, unknown>;
  relatedJobs: Array<{ id: number; title: string; region: string }>;
  companyOpenRoles: number | null;
}

export async function loadJobDetailSeed(id: string): Promise<JobDetailSeed | null> {
  if (!/^\d+$/.test(id)) return null;

  const client = getSupabaseClient();
  const { data, error } = await client
    .from(jobReadTable())
    .select('*, company_info:company_config(id, company_name, careers_page, logo_url, short_desc, full_desc, headquarters, industry)')
    .eq('id', id)
    .eq('is_active', true)
    .maybeSingle();
  if (error || !data) return null;

  const configuredLogo = (data.company_info as { logo_url?: string | null } | null)?.logo_url || null;
  const storedLogo = configuredLogo || (data.company ? await getStoredCompanyLogo(data.company) : null);
  const { logo_url, logo_fallback_url } = data.company
    ? resolveDisplayLogoUrls(data.company, data.job_url, storedLogo)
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

  return {
    id: Number(sanitized.id),
    title: String(sanitized.title ?? ''),
    company: String(sanitized.company ?? ''),
    job: { ...sanitized, company_profile: data.company ? await getCompanyProfile(data.company) : null },
    ...(data.company ? await loadRelatedJobs(String(data.company), Number(sanitized.id)) : { relatedJobs: [], companyOpenRoles: null }),
  };
}

interface RelatedJobSeed {
  id: number;
  title: string;
  region: string;
}

/**
 * 匿名访客拉 /api/jobs?company= 会 401，同公司岗位区块就空着。
 * 首屏顺手把这块也查好，登录用户后续仍会被接口结果覆盖。
 */
async function loadRelatedJobs(company: string, currentId: number): Promise<{ relatedJobs: RelatedJobSeed[]; companyOpenRoles: number | null }> {
  try {
    const client = getSupabaseClient();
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
