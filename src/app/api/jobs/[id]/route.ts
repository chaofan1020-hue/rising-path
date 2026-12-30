import { NextRequest, NextResponse } from 'next/server';
import { extractParentCompanyName, resolveDisplayLogoUrls } from '@/lib/company-logo';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { sanitizeJobContent } from '@/lib/job-content';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { loadSalaryBenchmark } from '@/lib/salary-benchmark';
import { classifyJobSpecialty } from '@/lib/job-specialty';
import { classifyJobFunction } from '@/lib/job-function';
import { resolveJobAccessIdentity } from '@/lib/job-access';
import { enforceAuthJobRateLimit } from '@/lib/job-anti-scrape';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import { isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { enforcePublicJobRateLimit } from '@/lib/public-job-rate-limit';
import { jobReadTable } from '@/lib/job-read-source';
import { jobDeleteTables, jobWriteTable } from '@/lib/job-write-source';
import {
  JOB_DETAIL_COLUMNS,
  JOB_DETAIL_COMPANY_JOIN,
  buildJobDetailPayload,
} from '@/lib/job-detail-payload';
import { readSponsorshipV2 } from '@/lib/job-card-v2';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import {
  loadCompanySponsorshipIndex,
  lookupCompanySponsorship,
  lookupCompanyUsVisaProfile,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import {
  evaluatePublishedSalaryVsDolLevels,
  loadDolWageIntelligence,
} from '@/lib/dol-wage-service';
import {
  INTL_GOV_WAGE_COUNTRIES,
  computePublishedVsGovP50Delta,
  loadIntlGovWageIntelligence,
} from '@/lib/intl-gov-wage-service';
import {
  buildCompanyShowcaseProfile,
  extractJdAboutFallback,
} from '@/lib/company-showcase';
import {
  buildJobDetailIntelligence,
  classifyHiringPace,
  type CompanyHiringMomentum,
} from '@/lib/job-detail-intelligence';
import {
  detailLinkCheckMaxAgeHours,
  isJobDetailVerifyOnGetEnabled,
  readJobLinkCheckSummary,
  verifyJobLink,
  type JobLinkCheckSummary,
  type JobLinkVerifyTarget,
} from '@/lib/job-link-verify';

// 本地 logo 缓存：只缓存查到的结果，正查不到时不缓存，避免新入库的公司一直被漏掉。
const localLogosCache: Record<string, string> = {};

async function getStoredCompanyLogo(company: string): Promise<string | null> {
  if (localLogosCache[company]) return localLogosCache[company];

  try {
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('company_logos')
      .select('logo_url')
      .eq('company_name', company)
      .single();

    if (data?.logo_url) {
      localLogosCache[company] = data.logo_url;
      return data.logo_url;
    }
  } catch {
    // Ignore lookup failures and use the deterministic remote fallback.
  }

  // company_logos 只有人工/迁移的几十条；抓取管线的结果在 companies 表里（含脏尾缀母公司名复用）。
  const parentName = extractParentCompanyName(company);
  const lookupNames = parentName ? [company, parentName] : [company];
  try {
    const { data } = await getSupabaseClient()
      .from('companies')
      .select('name,logo_url')
      .in('name', lookupNames)
      .eq('logo_status', 'ok')
      .not('logo_url', 'is', null);
    const rows = (data ?? []) as Array<{ name: string; logo_url: string | null }>;
    const matched = rows.find((r) => r.name === company && r.logo_url)
      || (parentName ? rows.find((r) => r.name === parentName && r.logo_url) : undefined);
    if (matched?.logo_url) {
      localLogosCache[company] = matched.logo_url;
      return matched.logo_url;
    }
  } catch {
    // 新表不存在时静默跳过，详情页照常回落 favicon。
  }

  return null;
}

// 公司档案（阶段 D）：companies 表里由官网抽取的行业/规模/总部/一句话描述。
// 与上面 logo 查询同一条 name 精确匹配——companies.name 就是岗位 company 的原值。
//
// 0183 之后这里还带上市状态/代码/交易所/员工数/官网。代码可能先于迁移上线，
// 而 PostgREST 遇到不存在的列会整条 select 报错（42703/PGRST204）；不降级的话
// 详情页的公司档案会整体变成 null。所以失败时用 0183 之前的列重试一次，
// 新字段缺省为 null，其余档案（描述/行业/规模/总部）照常返回。
const COMPANY_PROFILE_COLUMNS = 'id,name,domain,logo_url,description,industry,size_band,hq_country,profile_status,profile_source_url';
const COMPANY_PROFILE_COLUMNS_0183 = `${COMPANY_PROFILE_COLUMNS},quality_tier,listed_status,ticker,exchange,employees,website,profile_fields,enrichment_source,enriched_at,wikidata_qid,sec_cik`;

async function getCompanyProfile(company: string): Promise<Record<string, unknown> | null> {
  const client = getSupabaseClient();
  const load = (columns: string) => client
    .from('companies')
    .select(columns)
    .eq('name', company)
    .maybeSingle()
    .then((result) => ({
      row: (result.data ?? null) as unknown as Record<string, unknown> | null,
      error: result.error as { code?: string; message?: string } | null,
    }));

  try {
    let attempt = await load(COMPANY_PROFILE_COLUMNS_0183);
    if (attempt.error) {
      console.warn('Company profile columns unavailable; retrying with the pre-0183 projection', {
        code: attempt.error.code,
        message: attempt.error.message,
      });
      attempt = await load(COMPANY_PROFILE_COLUMNS);
    }
    const profile = attempt.row;
    // 迁移未落地时详情页照常，不因档案缺失报错
    if (attempt.error || !profile || profile.profile_status === 'missing') return null;
    return profile;
  } catch {
    // 查询本身失败（网络/客户端异常）同样降级为空档案。
    return null;
  }
}

async function getCompanyActiveJobsCount(company: string): Promise<number | null> {
  const key = company.trim().toLowerCase();
  if (!key) return null;
  try {
    const query = getSupabaseClient()
      .from('company_job_volume')
      .select('active_jobs')
      .eq('name_key', key)
      .maybeSingle()
      .then((result) => {
        if (result.error || !result.data) return null;
        const n = Number((result.data as { active_jobs?: unknown }).active_jobs);
        return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
      }, () => null);
    const timeout = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), 1500);
    });
    return await Promise.race([query, timeout]);
  } catch {
    return null;
  }
}

const MOMENTUM_CACHE_TTL_MS = 15 * 60 * 1000;
const MOMENTUM_CACHE_MAX = 400;
const companyMomentumCache = new Map<string, { value: CompanyHiringMomentum | null; expiresAt: number }>();

async function getCompanyHiringMomentum(
  company: string,
  knownActiveJobs: number | null,
): Promise<CompanyHiringMomentum | null> {
  const key = company.trim().toLowerCase();
  if (!key) return null;
  const cached = companyMomentumCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const client = getSupabaseClient();
  const iso14d = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const iso30d = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const run = async (): Promise<CompanyHiringMomentum | null> => {
    const countQuery = async (
      fn: (q: ReturnType<typeof client.from>) => PromiseLike<{ count: number | null; error: unknown }>,
    ): Promise<number | null> => {
      try {
        const res = await fn(client.from('jobs_search_v1'));
        return !res.error && typeof res.count === 'number' ? res.count : null;
      } catch {
        return null;
      }
    };

    const [activeCnt, new14dCnt, new30dCnt, earlyCnt, ccRes] = await Promise.all([
      knownActiveJobs && knownActiveJobs > 0
        ? Promise.resolve(knownActiveJobs)
        : countQuery((q) => q.select('id', { count: 'exact', head: true }).eq('is_active', true).eq('company', company)),
      countQuery((q) => q.select('id', { count: 'exact', head: true }).eq('is_active', true).eq('company', company).gte('effective_posted_at', iso14d)),
      countQuery((q) => q.select('id', { count: 'exact', head: true }).eq('is_active', true).eq('company', company).gte('effective_posted_at', iso30d)),
      countQuery((q) => q.select('id', { count: 'exact', head: true }).eq('is_active', true).eq('company', company).in('employment_kind', ['实习', '校招'])),
      client
        .from('jobs_search_v1')
        .select('country_code')
        .eq('is_active', true)
        .eq('company', company)
        .not('country_code', 'is', null)
        .limit(600)
        .then((r) => (!r.error && Array.isArray(r.data) ? (r.data as Array<{ country_code?: string | null }>) : []), () => []),
    ]);

    const activeJobs = activeCnt ?? knownActiveJobs ?? 0;
    if (activeJobs <= 0) return null;
    const new14d = new14dCnt ?? 0;
    const new30d = Math.max(new14d, new30dCnt ?? 0);
    const internNewgradJobs = earlyCnt ?? 0;
    const countries = new Set<string>();
    for (const row of ccRes) {
      const cc = typeof row.country_code === 'string' ? row.country_code.trim().toUpperCase() : '';
      if (cc.length === 2) countries.add(cc);
    }
    return {
      activeJobs,
      new14d,
      new30d,
      internNewgradJobs,
      countriesCount: countries.size,
      pace: classifyHiringPace(activeJobs, new14d, new30d),
    };
  };

  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200));
    const value = await Promise.race([run(), timeout]);
    if (companyMomentumCache.size >= MOMENTUM_CACHE_MAX && !companyMomentumCache.has(key)) {
      const first = companyMomentumCache.keys().next().value;
      if (first !== undefined) companyMomentumCache.delete(first);
    }
    if (value) {
      companyMomentumCache.set(key, { value, expiresAt: Date.now() + MOMENTUM_CACHE_TTL_MS });
    }
    return value;
  } catch {
    return null;
  }
}

function summaryFromVerify(result: Awaited<ReturnType<typeof verifyJobLink>>): JobLinkCheckSummary {
  return {
    status: result.httpStatus,
    checkedAt: result.checkedAt,
    stale: result.stale,
    availability: result.availability,
    health: result.health,
    failures: result.failures,
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // 岗位详情默认是登录后权益；决策 D2 批准后可用开关放开匿名只读（按 10 次/分/IP 限流）；
    // Stage P3-2：已登录普通用户增加宽松防批量拖库频控，管理员豁免。
    const access = await resolveJobAccessIdentity(request);
    if (access.kind === 'denied') {
      if (!isPublicJobDetailEnabled() && !isGuestJobBrowseEnabled()) return access.response;
      const limited = await enforcePublicJobRateLimit(request);
      if (limited) return limited;
    } else if (access.kind === 'user') {
      const limited = await enforceAuthJobRateLimit(access.userId, 'detail');
      if (limited) return limited;
    }
    const client = getSupabaseClient();
    const { id } = await params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400 });
    }

    // 显式列白名单：不再 `select('*')`。原来单条 20 KB，其中 ai_match_search
    // 一条检索串就占 6.9 KB，前端一个字段都用不到。
    // 列串是运行时拼的，Widen 成 string 让 supabase 的 select 解析器不要实例化行类型；
    // 返回行按 Record 处理（与 /api/jobs 的写法一致）。
    const columns: string = `${JOB_DETAIL_COLUMNS}, ${JOB_DETAIL_COMPANY_JOIN}`;
    const { data, error } = await client
      .from(jobReadTable())
      .select(columns)
      .eq('id', id)
      .eq('is_active', true)
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: '岗位不存在' },
        { status: 404 }
      );
    }

    const jobRow = data as unknown as Record<string, unknown>;
    const companyInfo = jobRow.company_info as Record<string, unknown> | null | undefined;
    let linkCheck: JobLinkCheckSummary | null = null;

    // Feed data can become stale between list render and a user's click. The
    // check used to run inside this GET (external fetch + writes to jobs /
    // job_sync_records, and it could take the posting down). It now lives on
    // POST /api/jobs/[id]/verify; GET only reads the last recorded verdict.
    // `JOBS_DETAIL_VERIFY_ON_GET=1` restores the legacy side effect for the
    // cutover window, default off.
    if (jobRow.source_system === 'collector_feed') {
      if (isJobDetailVerifyOnGetEnabled()) {
        const result = await verifyJobLink(
          client,
          jobRow as unknown as JobLinkVerifyTarget,
          {
            minIntervalMs: detailLinkCheckMaxAgeHours() * 3_600_000,
            refreshWhenContentInvalid: true,
          },
        );
        if (result.jobClosed) {
          return NextResponse.json(
            { error: '该岗位已下架或官网链接已失效', stale: true },
            { status: 410 },
          );
        }
        if (Object.keys(result.detailPatch).length > 0) Object.assign(jobRow, result.detailPatch);
        linkCheck = summaryFromVerify(result);
      } else {
        linkCheck = await readJobLinkCheckSummary(client, Number(id), jobRow.description);
      }
    }

    const job = buildJobDetailPayload(jobRow);
    const company = typeof job.company === 'string' ? job.company : '';
    const configuredLogo = typeof companyInfo?.logo_url === 'string' ? companyInfo.logo_url : null;

    const detailTitle = textOrNull(job.title);
    const detailTracks = Array.isArray(job.specialty_tags) && job.specialty_tags.length > 0
      ? (job.specialty_tags as unknown[]).filter((t): t is string => typeof t === 'string')
      : classifyJobSpecialty({ title: detailTitle }).tracks;
    const detailFn = textOrNull(job.job_function) || classifyJobFunction(detailTitle).jobFunction;

    // 主查询之后只剩一轮外部查询：logo / 公司档案 / 在招岗位数 / 参考薪资 / 官方签证索引 / 扩招景气度并行。
    const [storedLogo, companyRow, activeJobs, salaryBenchmark, sponsorIndex, companyMomentum] = await Promise.all([
      configuredLogo || !company ? Promise.resolve(null) : getStoredCompanyLogo(company),
      company ? getCompanyProfile(company) : Promise.resolve(null),
      company ? getCompanyActiveJobsCount(company) : Promise.resolve(null),
      loadSalaryBenchmark(client, {
        company,
        direction: textOrNull(job.direction),
        job_function: detailFn,
        specialty_tags: detailTracks,
        country_code: textOrNull(job.country_code),
        experience_min_years: job.experience_min_years,
        employment_kind: textOrNull(job.employment_kind),
        title: detailTitle,
      }),
      loadCompanySponsorshipIndex(),
      company ? getCompanyHiringMomentum(company, null) : Promise.resolve(null),
    ]);

    const countryCode = textOrNull(job.country_code);
    const dbSponsor = typeof job.sponsorship === 'string' ? job.sponsorship.toLowerCase() : null;
    const rawDesc = typeof job.description === 'string' ? job.description : '';
    const existingEvidenceFields =
      job.field_evidence && typeof job.field_evidence === 'object' && !Array.isArray(job.field_evidence)
        && (job.field_evidence as { fields?: Record<string, { status?: string | null; source?: string | null; quote?: string | null; reason?: string | null }> }).fields
        ? (job.field_evidence as { fields: Record<string, { status?: string | null; source?: string | null; quote?: string | null; reason?: string | null }> }).fields
        : {};
    const existingSponsorEntry = existingEvidenceFields.sponsorship;

    let effectiveSponsor = dbSponsor;
    let effectiveSponsorEntry = existingSponsorEntry;
    if (rawDesc && (!existingSponsorEntry?.quote || !dbSponsor || dbSponsor === 'unknown')) {
      const parsedSponsor = parseSponsorshipFromText(rawDesc);
      if (parsedSponsor.state !== 'unknown' && (!dbSponsor || dbSponsor === 'unknown' || parsedSponsor.state === dbSponsor)) {
        effectiveSponsor = parsedSponsor.state;
        effectiveSponsorEntry = {
          status: 'verified',
          source: 'official_description',
          quote: parsedSponsor.quote,
          reason: parsedSponsor.reason,
        };
      }
    }
    const resolvedCompanyId =
      typeof jobRow.company_id === 'number'
        ? jobRow.company_id
        : (typeof companyRow?.id === 'number' ? companyRow.id : null);
    const upperCc = (countryCode ?? '').trim().toUpperCase();
    const isUsJob = upperCc === 'US';
    const isIntlGovWageJob = INTL_GOV_WAGE_COUNTRIES.has(upperCc);
    const [companySponsorRecord, usVisaProfile, dolWageRaw, intlGovWageRaw] = await Promise.all([
      Promise.resolve(lookupCompanySponsorship(sponsorIndex, resolvedCompanyId, company, countryCode)),
      Promise.resolve(isUsJob ? lookupCompanyUsVisaProfile(sponsorIndex, resolvedCompanyId, company) : null),
      isUsJob
        ? loadDolWageIntelligence(client, {
          country_code: countryCode,
          company_id: resolvedCompanyId,
          direction_code: textOrNull(jobRow.direction_code),
          direction: textOrNull(job.direction),
          job_function: textOrNull(job.job_function),
          region: textOrNull(job.region),
          city: textOrNull(job.city),
        })
        : Promise.resolve(null),
      isIntlGovWageJob
        ? loadIntlGovWageIntelligence(client, {
          country_code: countryCode,
          direction_code: textOrNull(jobRow.direction_code),
          direction: textOrNull(job.direction),
          job_function: textOrNull(job.job_function),
          region: textOrNull(job.region),
          city: textOrNull(job.city),
        })
        : Promise.resolve(null),
    ]);
    const sponsorshipSignal = readSponsorshipV2(
      effectiveSponsor,
      effectiveSponsorEntry ? { fields: { sponsorship: effectiveSponsorEntry } } : null,
      toCompanySponsorshipHistory(companySponsorRecord),
      countryCode,
    );

    const effectiveActiveJobs = activeJobs ?? companyMomentum?.activeJobs ?? null;
    const companyProfile = buildCompanyShowcaseProfile({
      companyRow,
      companyInfo,
      activeJobs: effectiveActiveJobs,
      jdAbout: extractJdAboutFallback(job.requirements_structured),
    });

    const intelligence = buildJobDetailIntelligence({
      job,
      companyRow,
      salaryBenchmark,
      linkCheck,
      companyMomentum: companyMomentum
        ? { ...companyMomentum, activeJobs: effectiveActiveJobs ?? companyMomentum.activeJobs }
        : null,
      usVisaProfile,
      dolWage: dolWageRaw,
      intlGovWage: intlGovWageRaw,
    });
    if (
      intelligence.dolWage
      && intelligence.compensation.published?.currency === 'USD'
      && !intelligence.compensation.published?.isNonLocalCurrency
    ) {
      intelligence.dolWage = {
        ...intelligence.dolWage,
        publishedVsDolLevel: evaluatePublishedSalaryVsDolLevels(
          intelligence.compensation.published.annualMid,
          intelligence.dolWage,
        ),
      };
    }
    if (
      intelligence.intlGovWage
      && intelligence.compensation.published
      && !intelligence.compensation.published.isNonLocalCurrency
    ) {
      intelligence.intlGovWage = {
        ...intelligence.intlGovWage,
        publishedDeltaPctVsP50: computePublishedVsGovP50Delta(
          intelligence.compensation.published.annualMid,
          intelligence.compensation.published.currency,
          {
            annual_p50: intelligence.intlGovWage.annualP50,
            currency: intelligence.intlGovWage.currency,
          },
        ),
      };
    }

    const { logo_url, logo_fallback_url } = company
      ? resolveDisplayLogoUrls(
        company,
        textOrNull(job.job_url),
        configuredLogo || storedLogo,
        textOrNull(typeof companyRow?.domain === 'string' ? companyRow.domain : null),
        textOrNull(typeof companyRow?.website === 'string' ? companyRow.website : null),
      )
      : { logo_url: null, logo_fallback_url: null };

    return NextResponse.json({
      job: {
        ...job,
        logo_url,
        logo_fallback_url,
        salary_benchmark: salaryBenchmark,
        company_profile: companyProfile,
        sponsorship_signal: sponsorshipSignal,
        intelligence,
      },
      linkCheck,
    }, {
      // 登录后的私有响应：允许浏览器缓存 60s，分享/爬虫拿不到共享缓存。
      headers: { 'Cache-Control': 'private, max-age=60' },
    });
  } catch (error) {
    console.error('Error fetching job:', error);
    return NextResponse.json(
      { error: '获取岗位详情失败' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsWrite);
    if (permissionError) return permissionError;
    const client = getSupabaseClient();
    const { id } = await params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400 });
    }
    const body = sanitizeJobContent(await request.json());
    const { data: beforeData } = await client.from(jobReadTable()).select('*').eq('id', id).maybeSingle();

    const { data, error } = await client
      .from(jobWriteTable())
      .update({
        ...body,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      throw new Error(`更新岗位失败: ${error.message}`);
    }

    await recordAdminAuditEvent({
      request,
      action: 'job.update',
      resourceType: 'job',
      resourceId: id,
      beforeData,
      afterData: data,
    });

    return NextResponse.json({ job: data });
  } catch (error) {
    console.error('Error updating job:', error);
    await recordAdminAuditFailure({ request, action: 'job.update', resourceType: 'job', error });
    return NextResponse.json(
      { error: '更新岗位失败' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.jobsWrite);
    if (permissionError) return permissionError;
    const client = getSupabaseClient();
    const { id } = await params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400 });
    }

    const { data: beforeData } = await client.from(jobReadTable()).select('id,title,company,region,direction,audience,is_active').eq('id', id).maybeSingle();

    // 先删除关联的 ai_matches 记录
    const aiMatchesDelete = await client
      .from('ai_matches')
      .delete()
      .eq('job_id', id);
    if (aiMatchesDelete.error) throw new Error(`删除 AI 匹配记录失败: ${aiMatchesDelete.error.message}`);

    // 先删除关联的 applications 记录
    const applicationsDelete = await client
      .from('applications')
      .delete()
      .eq('job_id', id);
    if (applicationsDelete.error) throw new Error(`删除网申记录失败: ${applicationsDelete.error.message}`);

    // 先删除关联的 application_fields 记录
    const fieldsDelete = await client
      .from('application_fields')
      .delete()
      .eq('job_id', id);
    if (fieldsDelete.error) throw new Error(`删除网申字段失败: ${fieldsDelete.error.message}`);

    // 最后删除岗位。jobs 的前向影子会跟着删 v3 行，但反向影子故意不镜像
    // DELETE（避免误删归档表），所以切到 v3 写之后必须两张表都删。
    for (const table of jobDeleteTables()) {
      const { error } = await client
        .from(table)
        .delete()
        .eq('id', id);

      if (error) {
        throw new Error(`删除岗位失败 (${table}): ${error.message}`);
      }
    }

    await recordAdminAuditEvent({
      request,
      action: 'job.delete',
      resourceType: 'job',
      resourceId: id,
      beforeData,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting job:', error);
    await recordAdminAuditFailure({ request, action: 'job.delete', resourceType: 'job', error });
    return NextResponse.json(
      { error: '删除岗位失败' },
      { status: 500 }
    );
  }
}
