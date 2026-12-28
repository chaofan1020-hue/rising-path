import type { SupabaseClient } from '@supabase/supabase-js';
import { ExternalFetchError, fetchSafeExternalPage, type ExternalPageContent } from '@/lib/safe-external-fetch';
import { looksLikeBlockedPage, looksLikeClosedJobPage } from '@/lib/job-maintenance';
import {
  nextLinkFailureCount,
  shouldCloseAfterLinkFailure,
  type JobAvailabilityStatus,
  type JobLinkHealth,
} from '@/lib/job-link-health';
import { isDisplayableJobDescription } from '@/lib/job-content';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { isDeadJobRedirectUrl, isMissingLocationText } from '@/lib/job-location';
import { extractOfficialJobDetails, isJobContentShell, officialEvercoreDetailUrl } from '@/lib/job-official-detail';
import { parseFeedPostedAt } from '@/lib/jobs-feed';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import { hasMatchingPhenomDetailPayload, isRegisteredPhenomJobUrl } from '@/lib/job-connectors';
import { jobWriteTable } from '@/lib/job-write-source';

/**
 * GET 详情页历史上会顺带做「官网链接健康检查」：外网抓一次页面，然后把结论写进
 * job_sync_records，必要时直接把岗位置为下架。读接口带写副作用，缓存不了、也挡不住
 * 爬虫触发下架，所以逻辑整体搬到这里，由 `POST /api/jobs/[id]/verify` 显式调用。
 *
 * `JOBS_DETAIL_VERIFY_ON_GET=1` 保留旧调用链（回滚开关，默认关闭）：
 * 新前端还没接 verify 时，线上也能靠详情页维持链接健康度。
 */
export function isJobDetailVerifyOnGetEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env.JOBS_DETAIL_VERIFY_ON_GET || '0').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export function detailLinkCheckMaxAgeHours(
  env: Record<string, string | undefined> = process.env,
): number {
  return Math.min(Math.max(Number(env.JOBS_DETAIL_LINK_CHECK_MAX_AGE_HOURS) || 6, 1), 168);
}

/** 链接检查只读取岗位这几列；不要顺手把整行传进来。 */
export interface JobLinkVerifyTarget {
  id: string | number;
  job_url?: string | null;
  company?: string | null;
  description?: unknown;
  requirements?: unknown;
  responsibilities?: unknown;
  experience_min_years?: unknown;
  experience_max_years?: unknown;
  experience_text?: unknown;
  region?: unknown;
  posted_at?: unknown;
  source_system?: unknown;
  sponsorship?: unknown;
  field_evidence?: unknown;
}

export interface JobLinkCheckSummary {
  /** 最近一次检查的上游 HTTP 状态；从未检查过为 null。 */
  status: number | null;
  checkedAt: string | null;
  stale: boolean;
  availability: JobAvailabilityStatus | null;
  health: JobLinkHealth | null;
  failures: number;
}

export interface VerifyJobLinkOptions {
  /**
   * 距上次检查不足这个毫秒数就复用已有结论、不打外网。
   * GET 的旧分支传 maxAgeHours，显式 verify 传 30s 防抖。
   */
  minIntervalMs?: number;
  /** 正文缺失 / 是空壳页时无视 interval 再抓一次（旧 GET 的行为）。 */
  refreshWhenContentInvalid?: boolean;
  force?: boolean;
  dryRun?: boolean;
  /** Only queue suspected 404/410 signals in job_sync_records; never close jobs on browse. */
  queueOnly?: boolean;
  /** 测试注入用；默认就是真实的受限外网抓取。 */
  fetcher?: (url: string) => Promise<ExternalPageContent>;
}

export interface VerifyJobLinkResult {
  jobId: number;
  dryRun: boolean;
  queueOnly: boolean;
  cached: boolean;
  checkedAt: string | null;
  httpStatus: number | null;
  availability: JobAvailabilityStatus | null;
  health: JobLinkHealth | null;
  failures: number;
  stale: boolean;
  /** 上游明确给出关闭信号（下架页 / 404 二连 / 410）。 */
  closed: boolean;
  /** 本次调用真的把岗位行置为下架。 */
  jobClosed: boolean;
  /** dryRun 下「如果写库会关闭」。 */
  wouldClose: boolean;
  refreshedFields: string[];
  /** 本次检查从官网补回的岗位字段（未写库时也用于回填响应）。 */
  detailPatch: Record<string, unknown>;
  /** 检查结论是否落库（dryRun 与写失败都是 false）。 */
  persisted: boolean;
  writeError: string | null;
  error: string | null;
}

function readAvailability(value: unknown): JobAvailabilityStatus | null {
  return value === 'valid' || value === 'closed' || value === 'blocked' || value === 'timeout' || value === 'unknown'
    ? value
    : null;
}

function readHealth(value: unknown): JobLinkHealth | null {
  return value === 'healthy' || value === 'closed' || value === 'blocked' || value === 'timeout' || value === 'unknown'
    ? value
    : null;
}

function readFailureCount(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

interface SyncRecordRow {
  last_link_checked_at?: unknown;
  last_link_status?: unknown;
  link_check_failures?: unknown;
  availability_status?: unknown;
  link_health?: unknown;
}

function toSummary(record: SyncRecordRow | null, description: unknown, maxAgeHours: number): JobLinkCheckSummary {
  const checkedAt = typeof record?.last_link_checked_at === 'string' ? record.last_link_checked_at : null;
  const checkedAtMs = checkedAt ? Date.parse(checkedAt) : NaN;
  const contentNeedsRefresh = !isDisplayableJobDescription(description) || isJobContentShell(description);
  const stale = contentNeedsRefresh
    || !Number.isFinite(checkedAtMs)
    || Date.now() - checkedAtMs >= maxAgeHours * 3_600_000;
  return {
    status: typeof record?.last_link_status === 'number' ? record.last_link_status : null,
    checkedAt,
    stale,
    availability: readAvailability(record?.availability_status),
    health: readHealth(record?.link_health),
    failures: readFailureCount(record?.link_check_failures),
  };
}

/**
 * 只读路径：把 job_sync_records 里已有结论读出来，不打外网、不写库。
 * GET 详情页用它填 `linkCheck`，前端据此决定要不要提示「链接可能已失效」。
 */
export async function readJobLinkCheckSummary(
  client: SupabaseClient,
  jobId: number,
  description: unknown,
  options: { maxAgeHours?: number } = {},
): Promise<JobLinkCheckSummary | null> {
  const { data } = await client
    .from('job_sync_records')
    .select('last_link_checked_at,last_link_status,link_check_failures,availability_status,link_health')
    .eq('job_id', jobId)
    .maybeSingle();
  if (!data) return toSummary(null, description, options.maxAgeHours ?? detailLinkCheckMaxAgeHours());
  return toSummary(data as SyncRecordRow, description, options.maxAgeHours ?? detailLinkCheckMaxAgeHours());
}

/**
 * 真正的链接健康检查：抓官网 → 更新 job_sync_records → （确认关闭时）下架岗位。
 *
 * 行为与旧 GET 完全一致：404 需要连续两次才关、410 立刻关、被反爬拦下不判定状态、
 * 关闭判定不看上游 feed 的真实状态（这是历史遗留口径，本次不改上下架规则）。
 */
export async function verifyJobLink(
  client: SupabaseClient,
  job: JobLinkVerifyTarget,
  options: VerifyJobLinkOptions = {},
): Promise<VerifyJobLinkResult> {
  const jobId = Number(job.id);
  const dryRun = options.dryRun === true;
  const queueOnly = !dryRun && options.queueOnly === true;
  const maxAgeHours = detailLinkCheckMaxAgeHours();
  const minIntervalMs = options.minIntervalMs ?? maxAgeHours * 3_600_000;
  const fetcher = options.fetcher ?? fetchSafeExternalPage;

  const base: VerifyJobLinkResult = {
    jobId,
    dryRun,
    queueOnly,
    cached: false,
    checkedAt: null,
    httpStatus: null,
    availability: null,
    health: null,
    failures: 0,
    stale: true,
    closed: false,
    jobClosed: false,
    wouldClose: false,
    refreshedFields: [],
    detailPatch: {},
    persisted: false,
    writeError: null,
    error: null,
  };

  if (!job.job_url) {
    return { ...base, error: '该岗位没有可用官网链接' };
  }

  const { data: syncRecord } = await client
    .from('job_sync_records')
    .select('last_link_checked_at,last_link_status,link_check_failures,availability_status,link_health')
    .eq('job_id', jobId)
    .maybeSingle();
  const record = (syncRecord ?? null) as SyncRecordRow | null;
  const summary = toSummary(record, job.description, maxAgeHours);
  const lastCheckedMs = summary.checkedAt ? Date.parse(summary.checkedAt) : NaN;
  const intervalFresh = Number.isFinite(lastCheckedMs) && Date.now() - lastCheckedMs < minIntervalMs;
  const contentNeedsRefresh = !isDisplayableJobDescription(job.description)
    || isJobContentShell(job.description)
    || detectPollutedDescription(job.description).polluted;
  const shouldCheck = options.force === true
    || !intervalFresh
    || (options.refreshWhenContentInvalid === true && contentNeedsRefresh);

  if (!shouldCheck) {
    return {
      ...base,
      cached: true,
      checkedAt: summary.checkedAt,
      httpStatus: summary.status,
      availability: summary.availability,
      health: summary.health,
      failures: summary.failures,
      stale: summary.stale,
      closed: summary.availability === 'closed' || summary.health === 'closed',
    };
  }

  const checkedAt = new Date().toISOString();
  const targetUrl = officialEvercoreDetailUrl(job.job_url) || job.job_url;

  try {
    const page = await fetcher(targetUrl);
    if (isDeadJobRedirectUrl(page.url)) {
      throw new ExternalFetchError('目标页面已跳转至失效岗位提示', 422, 410);
    }
    if (looksLikeClosedJobPage(page.title, page.content)
      && !isRegisteredPhenomJobUrl(job.company || '', job.job_url)
      && !hasMatchingPhenomDetailPayload(job.job_url, page.content)) {
      throw new ExternalFetchError('目标页面显示岗位已关闭', 422, 410);
    }
    const officialDetails = extractOfficialJobDetails(page);
    if (looksLikeBlockedPage(page.title, page.content) && officialDetails?.source !== 'official_structured_data') {
      throw new ExternalFetchError('目标页面需要浏览器验证，暂不判定岗位状态', 422);
    }

    const detailPatch: Record<string, unknown> = {};
    if (
      officialDetails?.description
      && officialDetails.description.length >= 160
      && !detectPollutedDescription(officialDetails.description).polluted
      && contentNeedsRefresh
    ) {
      detailPatch.description = officialDetails.description;
    }
    const existingSponsor = typeof job.sponsorship === 'string' ? job.sponsorship.trim().toLowerCase() : '';
    const sponsorTextSource = officialDetails?.description || (typeof job.description === 'string' ? job.description : '');
    if ((!existingSponsor || existingSponsor === 'unknown') && sponsorTextSource) {
      const parsedSponsor = parseSponsorshipFromText(sponsorTextSource);
      if (parsedSponsor.state !== 'unknown') {
        detailPatch.sponsorship = parsedSponsor.state;
        const baseEv = job.field_evidence && typeof job.field_evidence === 'object' && !Array.isArray(job.field_evidence)
          ? (job.field_evidence as Record<string, unknown>)
          : { version: 1 };
        const baseFields = baseEv.fields && typeof baseEv.fields === 'object' && !Array.isArray(baseEv.fields)
          ? (baseEv.fields as Record<string, unknown>)
          : {};
        detailPatch.field_evidence = {
          ...baseEv,
          fields: {
            ...baseFields,
            sponsorship: {
              status: 'verified',
              source: 'official_link_description',
              evidence_url: page.url,
              evidence_kind: 'official_detail_page',
              verified_at: checkedAt,
              reason: parsedSponsor.reason,
              ...(parsedSponsor.quote ? { quote: parsedSponsor.quote } : {}),
            },
          },
        };
      }
    }
    if (officialDetails?.requirements && !job.requirements) detailPatch.requirements = officialDetails.requirements;
    if (officialDetails?.responsibilities && !job.responsibilities) detailPatch.responsibilities = officialDetails.responsibilities;
    if (officialDetails?.experience && job.experience_min_years == null && job.experience_max_years == null && !job.experience_text) {
      detailPatch.experience_text = officialDetails.experience;
    }
    if (officialDetails?.location && isMissingLocationText(typeof job.region === 'string' ? job.region : null)) {
      detailPatch.region = officialDetails.location.slice(0, 100);
      detailPatch.location_source = 'official_link_structured_field';
    }
    if (!job.posted_at && officialDetails?.postedAt) {
      const postedAt = parseFeedPostedAt(officialDetails.postedAt);
      if (postedAt) detailPatch.posted_at = postedAt;
    }
    const refreshedFields = Object.keys(detailPatch);

    let writeError: string | null = null;
    if (!dryRun && !queueOnly) {
      if (refreshedFields.length > 0) {
        detailPatch.updated_at = checkedAt;
        const { error } = await client
          .from(jobWriteTable())
          .update(detailPatch)
          .eq('id', jobId)
          .eq('is_active', true);
        if (error) writeError = `岗位字段更新失败: ${error.message}`;
      }
      const { error: syncError } = await client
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
        .eq('job_id', jobId);
      if (syncError && !writeError) writeError = `链接状态写入失败: ${syncError.message}`;
    }

    return {
      ...base,
      checkedAt,
      httpStatus: page.httpStatus,
      availability: 'valid',
      health: 'healthy',
      failures: 0,
      stale: false,
      refreshedFields,
      detailPatch,
      persisted: !dryRun && !queueOnly && writeError === null,
      writeError,
    };
  } catch (linkError) {
    const upstreamStatus = linkError instanceof ExternalFetchError ? linkError.upstreamStatus : undefined;
    const failures = nextLinkFailureCount(upstreamStatus, summary.failures);
    const isClosed = shouldCloseAfterLinkFailure({
      httpStatus: upstreamStatus,
      previousFailures: summary.failures,
    });
    const blocked = upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 429;
    const timeout = upstreamStatus === 408 || upstreamStatus === 524;
    const availability: JobAvailabilityStatus = isClosed ? 'closed' : blocked ? 'blocked' : timeout ? 'timeout' : 'unknown';
    const health: JobLinkHealth = isClosed ? 'closed' : blocked ? 'blocked' : timeout ? 'timeout' : 'unknown';
    const errorMessage = linkError instanceof Error ? linkError.message : String(linkError);

    let writeError: string | null = null;
    let jobClosed = false;
    let queuedSignal = false;
    if (queueOnly) {
      if (upstreamStatus === 404 || upstreamStatus === 410 || isClosed) {
        const queuedStatus = upstreamStatus || 410;
        const { error: syncError } = await client
          .from('job_sync_records')
          .update({
            last_link_checked_at: checkedAt,
            last_link_status: queuedStatus,
            last_link_http_status: queuedStatus,
            link_check_failures: Math.max(failures, 1),
            last_link_error: errorMessage.slice(0, 2_000),
            availability_status: 'unknown',
            link_health: 'unknown',
            availability_checked_at: checkedAt,
            updated_at: checkedAt,
          })
          .eq('job_id', jobId);
        if (syncError) writeError = `复核队列写入失败: ${syncError.message}`;
        else queuedSignal = true;
      }
    } else if (!dryRun) {
      const { error: syncError } = await client
        .from('job_sync_records')
        .update({
          last_link_checked_at: checkedAt,
          last_link_status: upstreamStatus || null,
          last_link_http_status: upstreamStatus || null,
          link_check_failures: failures,
          last_link_error: errorMessage.slice(0, 2_000),
          availability_status: availability,
          link_health: health,
          availability_checked_at: checkedAt,
          updated_at: checkedAt,
        })
        .eq('job_id', jobId);
      if (syncError) writeError = `链接状态写入失败: ${syncError.message}`;

      if (isClosed) {
        const { error: closeError } = await client
          .from(jobWriteTable())
          .update({ is_active: false, is_closed: true, updated_at: checkedAt })
          .eq('id', jobId)
          .eq('is_active', true);
        if (closeError) writeError = writeError
          ? `${writeError}；下架写入失败: ${closeError.message}`
          : `下架写入失败: ${closeError.message}`;
        else jobClosed = true;
      }
    }

    return {
      ...base,
      checkedAt,
      httpStatus: upstreamStatus ?? null,
      availability: queueOnly && queuedSignal ? 'unknown' : availability,
      health: queueOnly && queuedSignal ? 'unknown' : health,
      failures,
      stale: true,
      closed: isClosed,
      jobClosed,
      wouldClose: isClosed && !jobClosed,
      persisted: (queueOnly ? queuedSignal : !dryRun) && writeError === null,
      writeError,
      error: errorMessage,
    };
  }
}
