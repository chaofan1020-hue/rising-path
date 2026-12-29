import { isDisplayableJobDescription, sanitizeJobContent } from '@/lib/job-content';
import { detectPollutedDescription } from '@/lib/job-description-quality';
import { isDisplayableJobDeadline } from '@/lib/job-deadline';
import { isVerifiedField } from '@/lib/job-field-provenance';
import { resolveEmploymentKind } from '@/lib/job-employment-kind';
import { cleanJobLocation } from '@/lib/job-location';
import { resolveCanonicalWorkFields } from '@/lib/job-work-taxonomy';

/**
 * 岗位详情的显式列白名单（jobs_v3）。
 *
 * 详情接口以前用 `select('*')`，把 76 列连同 `ai_match_search`（单条 6.9 KB
 * 的全文检索串）、`closure_evidence`、`salary_annual_*`、`dedupe_group_id`
 * 等内部列一起吐给了前端。这里只保留详情页真正渲染 / 做门禁 / 算参考薪资
 * 需要的列，等价于 `/api/jobs` 的 DETAIL_COLUMNS 加详情独有的正文分段列。
 *
 * 新增字段前先问：不返回它页面会坏吗？会坏的才加。
 */
export const JOB_DETAIL_COLUMNS = [
  'id',
  'title',
  'company',
  'region',
  'city',
  'city_source',
  'country_code',
  'direction',
  'job_function',
  'audience',
  'job_type',
  'employment_category',
  'employment_type',
  'workplace_type',
  'experience_min_years',
  'experience_max_years',
  'experience_text',
  'description',
  'overview',
  'responsibilities',
  'requirements',
  'nice_to_have',
  'requirements_structured',
  'salary_range',
  'salary_source',
  'sponsorship',
  'valid_through',
  'deadline_time_zone',
  'deadline_source',
  'location_source',
  'field_evidence',
  'display_status',
  'source_system',
  'job_url',
  'apply_url',
  'source_url',
  'is_active',
  'is_closed',
  'posted_at',
  'first_seen_at',
  'created_at',
  'updated_at',
].join(',');

/**
 * 公司档案联表。详情页的 logo / 公司块一直读 `company_info`（旧 company_config），
 * 它只是几列短文本，保留；大字段 `company_profile` 走 companies 表另查。
 */
export const JOB_DETAIL_COMPANY_JOIN =
  'company_info:company_config(id, company_name, careers_page, logo_url, short_desc, full_desc, headquarters, industry)';

/** `field_quality` 的取值：每个字段的证据状态，前端用来决定要不要显示徽标。 */
export interface JobFieldQuality {
  source_type: string | null;
  fields: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 旧详情页只有在 `requirements_structured` 拿不出分段时才回退渲染
 * `responsibilities/requirements/nice_to_have` 三个扁平文本列
 * （job-detail-view.tsx 的 hasStructuredSections 分支）。有分段时这三个字段
 * 不会出现在页面上，因此同一段 JD 不再在响应里下发两遍。
 */
function hasDisplayableStructuredSections(structured: unknown): boolean {
  if (!isRecord(structured)) return false;
  const sections = structured.sections;
  if (!isRecord(sections)) return false;
  return Object.values(sections).some((items) => (
    Array.isArray(items) && items.some((item) => typeof item === 'string' && item.trim())
  ));
}

function readFieldEvidenceFields(evidence: unknown): Record<string, unknown> {
  if (!isRecord(evidence)) return {};
  const fields = evidence.fields;
  return isRecord(fields) ? fields : {};
}

/**
 * `field_evidence` 原样有 1.8 KB：每个字段都重复一遍 evidence_url、verified_at
 * 和 rejected_reason。详情页只读 `fields.<name>.status` / `.source`（见
 * `readSponsorshipV2`），把其余重复键去掉即可，证据本身不丢。
 */
function compactFieldEvidence(evidence: unknown): Record<string, unknown> | null {
  if (!isRecord(evidence)) return null;
  const fields: Record<string, { status?: string; source?: string | null; quote?: string | null; reason?: string | null }> = {};
  for (const [name, raw] of Object.entries(readFieldEvidenceFields(evidence))) {
    if (!isRecord(raw)) continue;
    const entry: { status?: string; source?: string | null; quote?: string | null; reason?: string | null } = {};
    if (typeof raw.status === 'string') entry.status = raw.status;
    if ('source' in raw) entry.source = typeof raw.source === 'string' ? raw.source : null;
    if (name === 'sponsorship') {
      if (typeof raw.quote === 'string' && raw.quote.trim()) entry.quote = raw.quote.trim();
      if (typeof raw.reason === 'string' && raw.reason.trim()) entry.reason = raw.reason.trim();
    }
    if (Object.keys(entry).length > 0) fields[name] = entry;
  }
  const compact: Record<string, unknown> = { fields };
  if (typeof evidence.version === 'number') compact.version = evidence.version;
  if (typeof evidence.source_type === 'string') compact.source_type = evidence.source_type;
  return compact;
}

/**
 * 扁平的字段质量视图：`{ salary: 'pending_recheck', location: 'verified' }`。
 * 新前端只关心状态；来源与 URL 仍在 `field_evidence` 里。
 */
function buildFieldQuality(evidence: unknown): JobFieldQuality {
  const fields: Record<string, string> = {};
  for (const [name, raw] of Object.entries(readFieldEvidenceFields(evidence))) {
    if (isRecord(raw) && typeof raw.status === 'string') fields[name] = raw.status;
  }
  return {
    source_type: isRecord(evidence) && typeof evidence.source_type === 'string' ? evidence.source_type : null,
    fields,
  };
}

/**
 * 详情响应的字段门禁 + 瘦身，一次做完。
 *
 * 旧详情页首屏（`job-detail-seed.ts`）和 `/api/jobs/[id]` 必须走同一个函数：
 * 两边各写一套门禁出现过「SSR 有薪资、接口回来变 null」的打架。链接健康检查
 * 刻意不在这里（会外网抓取），它在 GET 之外或显式开关里。
 */
export function buildJobDetailPayload(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized = sanitizeJobContent(row) as Record<string, unknown>;

  if (!isDisplayableJobDescription(sanitized.description) || detectPollutedDescription(sanitized.description).polluted) {
    sanitized.description = null;
  }

  const evidence = sanitized.field_evidence;
  const deadlineSourceType = isRecord(evidence) && typeof evidence.source_type === 'string'
    ? evidence.source_type
    : null;

  if (!isVerifiedField(sanitized.valid_through, typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null)
    || !isDisplayableJobDeadline(
      sanitized.valid_through,
      typeof sanitized.deadline_source === 'string' ? sanitized.deadline_source : null,
      deadlineSourceType,
    )) {
    sanitized.valid_through = null;
  }
  if (!isVerifiedField(sanitized.salary_range, typeof sanitized.salary_source === 'string' ? sanitized.salary_source : null)) {
    sanitized.salary_range = null;
  }
  const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  const cleanedRegion = cleanJobLocation(asString(sanitized.region));
  const regionVerified = Boolean(cleanedRegion)
    && isVerifiedField(cleanedRegion, asString(sanitized.location_source));
  sanitized.region = regionVerified ? cleanedRegion : null;
  sanitized.region_verified = regionVerified;
  sanitized.employment_kind = resolveEmploymentKind(
    asString(sanitized.employment_kind),
    asString(sanitized.job_type),
    asString(sanitized.employment_type),
    asString(sanitized.employment_category),
  ) ?? 'unknown';

  const canonicalWork = resolveCanonicalWorkFields({
    workplace_type: asString(sanitized.workplace_type),
    employment_type: asString(sanitized.employment_type),
  });
  sanitized.workplace_type = canonicalWork.workplace_type;
  sanitized.employment_type = canonicalWork.employment_type;

  // 经验区间已经用结构化数字表达时，重复的文本段不再下发（单条可占 400 B）。
  if (sanitized.experience_text != null
    && (sanitized.experience_min_years != null || sanitized.experience_max_years != null)) {
    sanitized.experience_text = null;
  }

  // 有结构化分段且正文可显示时，扁平文本列不再重复下发（页面走结构化分支，
  // JSON-LD 也优先用 description）。正文为空时必须留着给 SEO/空态兜底。
  if (sanitized.description != null && hasDisplayableStructuredSections(sanitized.requirements_structured)) {
    delete sanitized.responsibilities;
    delete sanitized.requirements;
    delete sanitized.nice_to_have;
  }

  const compactEvidence = compactFieldEvidence(evidence);
  if (compactEvidence) sanitized.field_evidence = compactEvidence;
  else delete sanitized.field_evidence;
  sanitized.field_quality = buildFieldQuality(evidence);

  return sanitized;
}
