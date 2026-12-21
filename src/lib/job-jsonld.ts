/**
 * JobPosting 结构化数据（schema.org / Google 富媒体结果）。
 *
 * 只使用岗位表里已有的证据字段：不猜薪资、不编地址、不补公司信息。
 * 字段缺失就整段省略——Google 对缺 jobLocation/datePosted 会给 warning，
 * 但比填一个假的强。
 */

import { cleanJobLocation } from '@/lib/job-location';
import { parseSalaryRange } from '@/lib/salary-parse';

export interface JobJsonLdInput {
  id: number;
  title: string;
  company: string;
  region?: string | null;
  description?: string | null;
  requirements?: string | null;
  job_url?: string | null;
  posted_at?: string | null;
  created_at?: string | null;
  valid_through?: string | null;
  job_type?: string | null;
  employment_type?: string | null;
  workplace_type?: string | null;
  salary_range?: string | null;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  salary_period?: string | null;
  company_domain?: string | null;
}

export interface JobPostingJsonLd {
  '@context': 'https://schema.org';
  '@type': 'JobPosting';
  title: string;
  description: string;
  datePosted?: string;
  validThrough?: string;
  employmentType?: string;
  baseSalary?: {
    '@type': 'MonetaryAmount';
    currency: string;
    value: {
      '@type': 'QuantitativeValue';
      minValue?: number;
      maxValue?: number;
      value?: number;
      unitText: 'YEAR' | 'MONTH' | 'WEEK' | 'DAY' | 'HOUR';
    };
  };
  hiringOrganization: {
    '@type': 'Organization';
    name: string;
    sameAs?: string;
  };
  jobLocation?: {
    '@type': 'Place';
    address: { '@type': 'PostalAddress'; addressLocality: string };
  };
  jobLocationType?: 'TELECOMMUTE';
  identifier: { '@type': 'PropertyValue'; name: string; value: string };
  url: string;
}

const EMPLOYMENT_TYPES: Array<{ match: RegExp; type: string }> = [
  { match: /intern|实习/i, type: 'INTERN' },
  { match: /part[- ]?time|兼职/i, type: 'PART_TIME' },
  { match: /contract|contractor|合同|外包/i, type: 'CONTRACTOR' },
  { match: /temporary|临时/i, type: 'TEMPORARY' },
  { match: /full[- ]?time|全职|社招|校招|校园/i, type: 'FULL_TIME' },
];

/** 只保留能解析成日期的值，避免把 "ASAP" 之类塞进 validThrough。 */
function isoDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10);
}

function plainText(value: string | null | undefined): string {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

export function employmentTypeFor(jobType: string | null | undefined): string | undefined {
  const value = plainText(jobType);
  if (!value) return undefined;
  return EMPLOYMENT_TYPES.find((entry) => entry.match.test(value))?.type;
}

/** 站点规范域名；生产固定 liorvix.com，可用 NEXT_PUBLIC_SITE_URL 覆盖。 */
export function siteBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  return (configured && configured.startsWith('http') ? configured : 'https://liorvix.com').replace(/\/+$/, '');
}

const PERIOD_TO_SCHEMA_UNIT: Record<string, 'YEAR' | 'MONTH' | 'WEEK' | 'DAY' | 'HOUR'> = {
  year: 'YEAR',
  annual: 'YEAR',
  month: 'MONTH',
  monthly: 'MONTH',
  week: 'WEEK',
  weekly: 'WEEK',
  day: 'DAY',
  daily: 'DAY',
  hour: 'HOUR',
  hourly: 'HOUR',
};

function buildBaseSalary(input: JobJsonLdInput): JobPostingJsonLd['baseSalary'] | undefined {
  let min = typeof input.salary_min === 'number' && Number.isFinite(input.salary_min) && input.salary_min > 0
    ? input.salary_min
    : null;
  let max = typeof input.salary_max === 'number' && Number.isFinite(input.salary_max) && input.salary_max > 0
    ? input.salary_max
    : null;
  let currency = plainText(input.salary_currency).toUpperCase() || null;
  let period = plainText(input.salary_period).toLowerCase() || null;

  if ((min == null && max == null) || !currency) {
    const parsed = parseSalaryRange(input.salary_range, { inferHourly: true });
    if (parsed && parsed.currency) {
      min = parsed.min;
      max = parsed.max;
      currency = parsed.currency.toUpperCase();
      period = parsed.period;
    }
  }
  if (!currency || (min == null && max == null)) return undefined;
  const unitText = (period && PERIOD_TO_SCHEMA_UNIT[period]) || 'YEAR';
  if (min != null && max != null && max > min) {
    return {
      '@type': 'MonetaryAmount',
      currency,
      value: { '@type': 'QuantitativeValue', minValue: min, maxValue: max, unitText },
    };
  }
  const single = min ?? max!;
  return {
    '@type': 'MonetaryAmount',
    currency,
    value: { '@type': 'QuantitativeValue', value: single, unitText },
  };
}

export function buildJobPostingJsonLd(input: JobJsonLdInput): JobPostingJsonLd {
  const region = cleanJobLocation(plainText(input.region));
  const domain = plainText(input.company_domain);
  const description = plainText(input.description)
    || plainText(input.requirements)
    // 少数在招岗位正文与要求都是空（feed 还没回填）。Google 要求 description，
    // 这里只用已有事实拼一行（标题/公司/地点），不编造职责。
    || [plainText(input.title), plainText(input.company), region].filter(Boolean).join(' · ');
  const posting: JobPostingJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: plainText(input.title),
    description,
    hiringOrganization: {
      '@type': 'Organization',
      name: plainText(input.company),
      ...(domain ? { sameAs: `https://${domain.replace(/^https?:\/\//, '')}` } : {}),
    },
    identifier: {
      '@type': 'PropertyValue',
      name: 'Liorvix',
      value: String(input.id),
    },
    url: `${siteBaseUrl()}/jobs/${input.id}`,
  };

  const posted = isoDate(input.posted_at) || isoDate(input.created_at);
  if (posted) posting.datePosted = posted;
  const validThrough = isoDate(input.valid_through);
  if (validThrough) posting.validThrough = validThrough;

  const employmentType = employmentTypeFor(input.employment_type) || employmentTypeFor(input.job_type);
  if (employmentType) posting.employmentType = employmentType;

  const baseSalary = buildBaseSalary(input);
  if (baseSalary) posting.baseSalary = baseSalary;

  const isRemoteMode = plainText(input.workplace_type).toLowerCase() === 'remote';
  if (isRemoteMode) posting.jobLocationType = 'TELECOMMUTE';

  if (region) {
    if (/remote|远程|居家/i.test(region)) posting.jobLocationType = 'TELECOMMUTE';
    posting.jobLocation = {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', addressLocality: region },
    };
  }

  return posting;
}

/**
 * 嵌进 <script> 前必须转义 "<"：岗位描述里出现 "</script>" 会直接截断标签。
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** 搜索结果里的一行摘要：优先岗位描述，退到要求，再退到「标题 · 公司 · 地点」，压成单段并截断。 */
export function jobSeoDescription(input: JobJsonLdInput, maxLength = 160): string {
  const raw = plainText(input.description) || plainText(input.requirements);
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    const region = cleanJobLocation(plainText(input.region));
    const facts = [plainText(input.title), plainText(input.company), region].filter(Boolean).join(' · ');
    return `${facts} — Liorvix 岗位详情`.trim();
  }
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1).trimEnd()}…` : normalized;
}
