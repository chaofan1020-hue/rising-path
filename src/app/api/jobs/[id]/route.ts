import { NextRequest, NextResponse } from 'next/server';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { isDisplayableJobDescription, sanitizeJobContent } from '@/lib/job-content';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { ExternalFetchError, fetchSafeExternalPage } from '@/lib/safe-external-fetch';
import { looksLikeBlockedPage, looksLikeClosedJobPage } from '@/lib/job-maintenance';
import { nextLinkFailureCount, shouldCloseAfterLinkFailure } from '@/lib/job-link-health';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { loadSalaryBenchmark } from '@/lib/salary-benchmark';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import { extractOfficialJobDetails, isJobContentShell, officialEvercoreDetailUrl } from '@/lib/job-official-detail';
import { parseFeedPostedAt } from '@/lib/jobs-feed';
import { hasMatchingPhenomDetailPayload, isRegisteredPhenomJobUrl } from '@/lib/job-connectors';
import { requireJobAccess } from '@/lib/job-access';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import { enforcePublicJobRateLimit } from '@/lib/public-job-rate-limit';
import { jobReadTable } from '@/lib/job-read-source';
import { jobDeleteTables, jobWriteTable } from '@/lib/job-write-source';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { parseGreenhouseTarget } from '@/lib/job-description-enrichment';

// 本地 logo 缓存
let localLogosCache: Record<string, string> = {};
let lastCacheTime = 0;
const CACHE_DURATION = 5 * 60 * 1000; // 5 分钟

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

  // company_logos 只有人工/迁移的几十条；抓取管线的结果在 companies 表里。
  try {
    const { data } = await getSupabaseClient()
      .from('companies')
      .select('logo_url')
      .eq('name', company)
      .eq('logo_status', 'ok')
      .not('logo_url', 'is', null)
      .maybeSingle();
    if (data?.logo_url) {
      localLogosCache[company] = data.logo_url;
      return data.logo_url;
    }
  } catch {
    // 新表不存在时静默跳过，详情页照常回落 favicon。
  }

  return null;
}

// 公司档案（阶段 D）：companies 表里由官网抽取的行业/规模/总部/一句话描述。
// 与下面 logo 查询同一条 name 精确匹配——companies.name 就是岗位 company 的原值。
async function getCompanyProfile(company: string): Promise<Record<string, unknown> | null> {
  try {
    const { data } = await getSupabaseClient()
      .from('companies')
      .select('name,domain,logo_url,description,industry,size_band,hq_country,profile_status,profile_source_url')
      .eq('name', company)
      .maybeSingle();
    if (!data || data.profile_status === 'missing') return null;
    return data;
  } catch {
    // 迁移未落地时详情页照常，不因档案缺失报错
    return null;
  }
}

// 刷新 logo 缓存
async function refreshLogoCache(): Promise<void> {
  try {
    const supabase = getSupabaseClient();
    const { data } = await supabase.from('company_logos').select('company_name, logo_url');
    
    if (data) {
      localLogosCache = {};
      for (const item of data) {
        localLogosCache[item.company_name] = item.logo_url;
      }
      lastCacheTime = Date.now();
    }
  } catch (error) {
    console.error('Error refreshing logo cache:', error);
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // 岗位详情默认是登录后权益；决策 D2 批准后可用开关放开匿名只读，
    // 放开时按 10 次/分钟/IP 限流（登录用户不占桶）。
    const denied = await requireJobAccess(request);
    if (denied) {
      if (!isPublicJobDetailEnabled()) return denied;
      const limited = await enforcePublicJobRateLimit(request);
      if (limited) return limited;
    }
    const client = getSupabaseClient();
    const { id } = await params;
    if (!/^\d+$/.test(id)) {
      return NextResponse.json({ error: '岗位 ID 无效' }, { status: 400 });
    }

    const { data, error } = await client
      .from(jobReadTable())
      .select('*, company_info:company_config(id, company_name, careers_page, logo_url, short_desc, full_desc, headquarters, industry)')
      .eq('id', id)
      .eq('is_active', true)
      .single();

    if (error) {
      return NextResponse.json(
        { error: '岗位不存在' },
        { status: 404 }
      );
    }

    // Feed data can become stale between list render and a user's click.
    // Recheck old links at the detail boundary before allowing auto-apply.
    let linkCheck: { status: number | null; checkedAt: string; stale: boolean } | null = null;
    if (data.source_system === 'collector_feed' && data.job_url) {
      const { data: syncRecord } = await client
        .from('job_sync_records')
        .select('last_link_checked_at,last_link_status,link_check_failures,availability_status,link_health')
        .eq('job_id', Number(id))
        .maybeSingle();
      const maxAgeHours = Math.min(Math.max(Number(process.env.JOBS_DETAIL_LINK_CHECK_MAX_AGE_HOURS) || 6, 1), 168);
      const lastCheckedAt = syncRecord?.last_link_checked_at ? Date.parse(syncRecord.last_link_checked_at) : NaN;
      // Invalid/legacy descriptions need a detail fetch even when the link
      // health timestamp is fresh; otherwise the detail page stays blank until
      // the next maintenance cycle.
      const contentNeedsRefresh = !isDisplayableJobDescription(data.description)
        || isJobContentShell(data.description)
        || detectPollutedDescription(data.description).polluted;
      const stale = contentNeedsRefresh || !Number.isFinite(lastCheckedAt) || Date.now() - lastCheckedAt >= maxAgeHours * 3_600_000;
      if (stale) {
        const checkedAt = new Date().toISOString();
        try {
          const page = await fetchSafeExternalPage(officialEvercoreDetailUrl(data.job_url) || data.job_url);
          if (looksLikeClosedJobPage(page.title, page.content)
            && !isRegisteredPhenomJobUrl(data.company, data.job_url)
            && !hasMatchingPhenomDetailPayload(data.job_url, page.content)) {
            throw new ExternalFetchError('目标页面显示岗位已关闭', 422, 410);
          }
          const officialDetails = extractOfficialJobDetails(page);
          if (looksLikeBlockedPage(page.title, page.content) && officialDetails?.source !== 'official_structured_data') {
            throw new ExternalFetchError('目标页面需要浏览器验证，暂不判定岗位状态', 422);
          }
          const detailPatch: Record<string, unknown> = {};
          const isGreenhouseJob = Boolean(parseGreenhouseTarget({
            job_url: data.job_url,
            external_job_id: data.external_job_id,
            source_key: data.source_key,
          }));
          if (!isGreenhouseJob
            && officialDetails?.description
            && officialDetails.description.length >= 160
            && !detectPollutedDescription(officialDetails.description).polluted
            && contentNeedsRefresh) {
            detailPatch.description = officialDetails.description;
            detailPatch.requirements_structured = null;
            detailPatch.requirements_structured_at = null;
            detailPatch.requirements_parser_version = null;
          }
          if (officialDetails?.requirements && !data.requirements) detailPatch.requirements = officialDetails.requirements;
          if (officialDetails?.responsibilities && !data.responsibilities) detailPatch.responsibilities = officialDetails.responsibilities;
          if (officialDetails?.experience && data.experience_min_years == null && data.experience_max_years == null && !data.experience_text) {
            detailPatch.experience_text = officialDetails.experience;
          }
          if (officialDetails?.location && (!data.region || data.region === '未注明')) {
            detailPatch.region = officialDetails.location.slice(0, 100);
            detailPatch.location_source = 'official_link_structured_field';
          }
          if (!data.posted_at && officialDetails?.postedAt) {
            const postedAt = parseFeedPostedAt(officialDetails.postedAt);
            if (postedAt) detailPatch.posted_at = postedAt;
          }
          if (Object.keys(detailPatch).length > 0) {
            detailPatch.updated_at = checkedAt;
            const { error: detailUpdateError } = await client
              .from(jobWriteTable())
              .update(detailPatch)
              .eq('id', Number(id))
              .eq('is_active', true);
            if (detailUpdateError) throw detailUpdateError;
            Object.assign(data, detailPatch);
          }
          await client
            .from('job_sync_records')
            .update({
              last_link_checked_at: checkedAt,
              last_link_status: page.httpStatus,
              last_link_http_status: page.httpStatus,
              link_check_failures: 0,
              last_link_error: null,
              availability_status: 'valid',
              link_health: 'healthy',
              availability_checked_at: checkedAt,
              updated_at: checkedAt,
            })
            .eq('job_id', Number(id));
          linkCheck = { status: page.httpStatus, checkedAt, stale: false };
        } catch (linkError) {
          const upstreamStatus = linkError instanceof ExternalFetchError ? linkError.upstreamStatus : undefined;
          const failures = nextLinkFailureCount(upstreamStatus, syncRecord?.link_check_failures);
          const isClosed = shouldCloseAfterLinkFailure({
            httpStatus: upstreamStatus,
            previousFailures: syncRecord?.link_check_failures,
          });
          const blocked = upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 429;
          const timeout = upstreamStatus === 408 || upstreamStatus === 524;
          await client
            .from('job_sync_records')
            .update({
              last_link_checked_at: checkedAt,
              last_link_status: upstreamStatus || null,
              last_link_http_status: upstreamStatus || null,
              link_check_failures: failures,
              last_link_error: linkError instanceof Error ? linkError.message.slice(0, 2_000) : String(linkError).slice(0, 2_000),
              availability_status: isClosed ? 'closed' : blocked ? 'blocked' : timeout ? 'timeout' : 'unknown',
              link_health: isClosed ? 'closed' : blocked ? 'blocked' : timeout ? 'timeout' : 'unknown',
              availability_checked_at: checkedAt,
              updated_at: checkedAt,
            })
            .eq('job_id', Number(id));
          if (isClosed) {
            await client
              .from(jobWriteTable())
              .update({ is_active: false, is_closed: true, updated_at: checkedAt })
              .eq('id', Number(id))
              .eq('is_active', true);
            return NextResponse.json({ error: '该岗位已下架或官网链接已失效', stale: true }, { status: 410 });
          }
          linkCheck = { status: upstreamStatus || null, checkedAt, stale: true };
        }
      }
    }

    // 检查是否需要刷新缓存
    if (Date.now() - lastCacheTime > CACHE_DURATION) {
      await refreshLogoCache();
    }

    const configuredLogo = data.company_info?.logo_url || null;
    const storedLogo = configuredLogo || (data.company ? await getStoredCompanyLogo(data.company) : null);
    const { logo_url, logo_fallback_url } = data.company
      ? resolveDisplayLogoUrls(data.company, data.job_url, storedLogo)
      : { logo_url: null, logo_fallback_url: null };

    const companyProfile = data.company ? await getCompanyProfile(data.company) : null;

    const sanitized = sanitizeJobContent({
      ...data,
      logo_url,
      logo_fallback_url,
    }) as Record<string, unknown>;
    if (!isDisplayableJobDescription(sanitized.description) || detectPollutedDescription(sanitized.description).polluted) {
      sanitized.description = null;
    }
    // Apply the same field gate as the list endpoint at the detail boundary;
    // a direct URL must never reveal quarantined legacy values.
    const deadlineSourceType: string | null = sanitized.field_evidence && typeof sanitized.field_evidence === 'object' && !Array.isArray(sanitized.field_evidence)
      && typeof (sanitized.field_evidence as Record<string, unknown>).source_type === 'string'
      ? (sanitized.field_evidence as Record<string, unknown>).source_type as string
      : null;
    if (!isVerifiedField(sanitized.valid_through, typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null)
      || !isDisplayableJobDeadline(sanitized.valid_through, typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null, deadlineSourceType)) sanitized.valid_through = null;
    if (!isVerifiedField(sanitized.salary_range, typeof sanitized.salary_source === 'string' ? sanitized.salary_source : null)) sanitized.salary_range = null;
    if (!isVerifiedField(sanitized.region, typeof sanitized.location_source === 'string' ? sanitized.location_source : null)) sanitized.region = '未注明';
    // Only when the posting itself has no salary: a labelled peer statistic, never
    // a substitute for the job's own number.
    const salaryBenchmark = sanitized.salary_range
      ? null
      : await loadSalaryBenchmark(client, {
          direction: typeof sanitized.direction === 'string' ? sanitized.direction : null,
          country_code: typeof sanitized.country_code === 'string' ? sanitized.country_code : null,
          experience_min_years: sanitized.experience_min_years,
        });
    return NextResponse.json({
      job: { ...sanitized, salary_benchmark: salaryBenchmark, company_profile: companyProfile },
      linkCheck,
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
