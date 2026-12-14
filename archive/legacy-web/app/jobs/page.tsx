'use client';

import { useState, useEffect, useCallback, useLayoutEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { JobCardV2, JobCardListV2 } from '@/components/job-card-v2';
import type { JobCardModel } from '@/lib/job-card';
import { buildJobCardV2, type JobCardV2Model } from '@/lib/job-card-v2';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTrigger,
  SheetTitle,
} from '@/components/ui/sheet';
import { Search, MapPin, Briefcase, Building2, Users, SlidersHorizontal, RotateCcw, ExternalLink, ChevronLeft, ChevronRight, X, Plus, Check, Loader2, Heart, Sparkles, Calendar, Clock } from 'lucide-react';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth-guard';
import { apiFetch } from '@/lib/api-client';
import { Header1 } from '@/components/header1';
import { JobGeoFilter, type JobFilterFacets } from '@/components/job-geo-filter';
import { ActiveFilterChips, BrowseRail, FilterSelect, JobsSearchInput, ResultsCount } from '@/components/jobs-v2/jobs-browse';
import {
  DEFAULT_LIMIT,
  FUNCTION_VALUES,
  KIND_VALUES,
  type ExperienceBand,
  type JobSort,
  type PostedWindow,
  type WorkplaceMode,
} from '@/lib/job-filter-params';
import { formatEmploymentKind, resolveEmploymentKindForDisplay } from '@/lib/job-employment-kind';
import { facetCountMap, useJobFacets } from '@/hooks/use-job-facets';
import { browseSearchMatches, browseStateToFilters, buildBrowseUrl, readBrowseState } from '@/lib/job-filter-url';
import { useLanguage } from '@/lib/language-context';
import { getJobDeadlineRemaining } from '@/lib/job-deadline';
import { formatLocationDisplay, localizeJobEnum } from '@/lib/job-display';
import { formatJobLocation, parseJobLocations } from '@/lib/job-location';

interface Job {
  id: number;
  title: string;
  company: string;
  region: string | null;
  direction: string;
  audience: string;
  description: string;
  requirements: string;
  salary_range: string;
  job_url: string;
  logo_url?: string;
  logo_fallback_url?: string;
  sponsorship?: 'yes' | 'no' | 'unknown';
  employment_category?: string | null;
  employment_type?: string | null;
  job_type?: string | null;
  /** Canonical employment kind resolved server-side (T1); same value as `card_v2.employment`. */
  employment_kind?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  posted_at?: string | null;
  valid_through?: string | null;
  deadline_time_zone?: string | null;
  is_active?: boolean;
  created_at: string;
  updated_at?: string;
  /** Computed server-side in /api/jobs; the listing renders this, not raw columns. */
  card?: JobCardModel;
  /** Refined contract: company context + seniority + work model. */
  card_v2?: JobCardV2Model;
}

function getDeadlineDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalized = value.trim();
  const dateOnly = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timestamp = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 23, 59, 59, 999).getTime()
    : Date.parse(normalized);
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function formatDeadline(value: string | null | undefined, timeZone?: string | null): string | null {
  const date = getDeadlineDate(value);
  return date
    ? new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: timeZone || 'UTC' }).format(date)
    : null;
}

function formatPostedDate(value: string | null | undefined, locale: string): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp));
}

function formatDeadlineRemaining(value: string | null | undefined, now: number, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (!now) return null;
  const remaining = getJobDeadlineRemaining(value, now);
  if (!remaining) return null;
  // A deadline is informational and must never imply that the job is closed.
  // Only an explicit upstream lifecycle close event controls is_active.
  if (remaining.expired) return null;
  if (remaining.days > 7) return null;
  return t('jobs.daysLeft', { days: remaining.days });
}

// 岗龄文案必须跟随界面语言：英文界面里出现“4+ 年经验”是明显的串台。
function formatExperienceLabel(
  job: Pick<Job, 'experience_min_years' | 'experience_max_years' | 'experience_text'>,
  t: (key: string, params?: Record<string, string | number>) => string,
): string | null {
  if (job.experience_min_years != null && job.experience_max_years != null) {
    return t('jobs.expRange', { min: job.experience_min_years, max: job.experience_max_years });
  }
  if (job.experience_min_years != null) return t('jobs.expMin', { min: job.experience_min_years });
  if (job.experience_max_years != null) return t('jobs.expMax', { max: job.experience_max_years });
  const text = job.experience_text?.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > 96 ? `${text.slice(0, 96).trim()}…` : text;
}

interface JobConfig {
  id: number;
  config_type: string;
  config_value: string;
  sort_order: number;
  is_active: boolean;
}

interface CompanyOption {
  company_name: string;
  logo_url: string | null;
  fallback_logo_url: string | null;
  job_count: number;
}

// 获取公司首字母
function getCompanyInitial(company: string): string {
  // 处理中文公司名
  if (/[\u4e00-\u9fa5]/.test(company)) {
    return company.charAt(0);
  }
  // 处理英文公司名，取首字母大写
  const words = company.split(/[\s-]+/);
  if (words.length >= 2) {
    return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
  }
  return company.charAt(0).toUpperCase();
}

// 公司Logo组件
function CompanyLogo({ company, logoUrl, fallbackLogoUrl }: { company: string; logoUrl?: string; fallbackLogoUrl?: string }) {
  const [failedSource, setFailedSource] = useState<'primary' | 'fallback' | null>(null);

  useEffect(() => {
    setFailedSource(null);
  }, [logoUrl, fallbackLogoUrl]);

  const logoSource = failedSource === 'primary'
    ? fallbackLogoUrl
    : failedSource === 'fallback'
      ? null
      : logoUrl;

  if (logoSource) {
    return (
      <div className="w-12 h-12 rounded-xl overflow-hidden bg-white border border-zinc-200 dark:border-zinc-700 flex-shrink-0">
        <img
          src={logoSource}
          alt={company}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="w-full h-full object-contain p-1"
          onError={() => {
            setFailedSource(logoSource === logoUrl && fallbackLogoUrl ? 'primary' : 'fallback');
          }}
        />
      </div>
    );
  }

  // Logo unavailable or failed: use a stable company initial placeholder.
  return (
    <div className="w-12 h-12 rounded-xl bg-zinc-900 dark:bg-white flex items-center justify-center flex-shrink-0 shadow-lg shadow-zinc-900/15 dark:shadow-black/30">
      <span className="text-white dark:text-zinc-900 font-bold text-lg">
        {getCompanyInitial(company)}
      </span>
    </div>
  );
}

// 大地区选项（用于筛选）
const mainRegions = [
  { id: -7, config_type: 'region', config_value: '北美', sort_order: 1, is_active: true },
  { id: -1, config_type: 'region', config_value: '美国', sort_order: 2, is_active: true },
  { id: -2, config_type: 'region', config_value: '英国', sort_order: 3, is_active: true },
  { id: -3, config_type: 'region', config_value: '加拿大', sort_order: 4, is_active: true },
  { id: -4, config_type: 'region', config_value: '澳大利亚', sort_order: 5, is_active: true },
  { id: -6, config_type: 'region', config_value: '香港', sort_order: 6, is_active: true },
  { id: -8, config_type: 'region', config_value: '新加坡', sort_order: 7, is_active: true },
];

const TARGET_REGION_LABELS = new Set(mainRegions.map((region) => region.config_value));

// Single source: the six canonical employment codes (T1). The old local
// three-value list hid 兼职/合同/unknown even though the API already filtered on
// them; deriving from KIND_VALUES keeps the filter, the facet counts and the
// card label on the same vocabulary.
const jobTypeOptions: JobConfig[] = KIND_VALUES.map((value, index) => ({
  id: -101 - index,
  config_type: 'job_type',
  config_value: value,
  sort_order: index + 1,
  is_active: true,
}));

const sponsorshipOptions: JobConfig[] = [
  { id: -111, config_type: 'sponsorship', config_value: 'yes', sort_order: 1, is_active: true },
  { id: -112, config_type: 'sponsorship', config_value: 'no', sort_order: 2, is_active: true },
  { id: -113, config_type: 'sponsorship', config_value: 'unknown', sort_order: 3, is_active: true },
];

// 获取地区对应的显示文本
function getRegionDisplayText(region: string | null | undefined, locale?: string): string {
  const first = parseJobLocations(region)[0] ?? formatLocationDisplay(region);
  if (!first) return '';
  return locale ? (formatJobLocation(first, locale) ?? first) : first;
}

// Keep each page varied without changing the order of jobs within a company.
// The hash makes the company rotation stable across renders while changing it
// between pages, so React never reshuffles cards during an unrelated update.
function diversifyJobs(jobs: Job[], page: number): Job[] {
  const buckets = new Map<string, Job[]>();

  for (const job of jobs) {
    const company = job.company.trim() || `job-${job.id}`;
    const bucket = buckets.get(company);
    if (bucket) bucket.push(job);
    else buckets.set(company, [job]);
  }

  const companyNames = [...buckets.keys()].sort((a, b) => {
    const hash = (value: string) => {
      let result = 2166136261 ^ page;
      for (let index = 0; index < value.length; index += 1) {
        result ^= value.charCodeAt(index);
        result = Math.imul(result, 16777619);
      }
      return result >>> 0;
    };
    return hash(a) - hash(b);
  });

  const diversified: Job[] = [];
  let hasJobs = true;
  while (hasJobs) {
    hasJobs = false;
    for (const company of companyNames) {
      const nextJob = buckets.get(company)?.shift();
      if (nextJob) {
        diversified.push(nextJob);
        hasJobs = true;
      }
    }
  }

  return diversified;
}

function FilterSection({
  label,
  icon: Icon,
  children,
}: {
  label: string;
  icon: ComponentType<{ className?: string }>;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
        <Icon className="h-4 w-4 text-zinc-400" />
        {label}
      </h2>
      {children}
    </section>
  );
}

function CheckboxOptions({
  options,
  selected,
  onChange,
  t,
}: {
  options: JobConfig[];
  selected: string[];
  onChange: (values: string[]) => void;
  t: (key: string) => string;
}) {
  const toggle = (value: string) => {
    onChange(selected.includes(value)
      ? selected.filter((item) => item !== value)
      : [...selected, value]);
  };

  if (options.length === 0) {
    return <p className="text-sm text-zinc-400">{t('jobs.noOptions')}</p>;
  }

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {options.map((option) => (
        <label
          key={option.id}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          translate="no"
        >
          <Checkbox
            checked={selected.includes(option.config_value)}
            onCheckedChange={() => toggle(option.config_value)}
          />
          <span className="truncate">{localizeJobEnum(getRegionDisplayText(option.config_value), t)}</span>
        </label>
      ))}
    </div>
  );
}

function RadioOptions({
  value,
  options,
  allLabel,
  onChange,
  formatValue = (item) => item,
}: {
  value: string;
  options: JobConfig[];
  allLabel: string;
  onChange: (value: string) => void;
  formatValue?: (value: string) => string;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant={!value || value === allLabel ? 'default' : 'outline'}
        size="sm"
        onClick={() => onChange('')}
      >
        {allLabel}
      </Button>
      {options.map((option) => (
        <Button
          key={option.id}
          type="button"
          variant={value === option.config_value ? 'default' : 'outline'}
          size="sm"
          onClick={() => onChange(option.config_value)}
          translate="no"
        >
          {formatValue(option.config_value)}
        </Button>
      ))}
    </div>
  );
}

function BrandOptions({
  options,
  selected,
  search,
  status,
  onRetry,
  onSearchChange,
  onChange,
  t,
}: {
  options: CompanyOption[];
  selected: string[];
  search: string;
  status: 'loading' | 'ready' | 'error';
  onRetry: () => void;
  onSearchChange: (value: string) => void;
  onChange: (values: string[]) => void;
  t: (key: string) => string;
}) {
  const toggle = (company: string) => {
    onChange(selected.includes(company)
      ? selected.filter((item) => item !== company)
      : [...selected, company]);
  };

  const normalizedSearch = search.trim().toLowerCase();
  const matchingOptions = options.filter((option) =>
    !normalizedSearch || option.company_name.toLowerCase().includes(normalizedSearch),
  );
  const selectedOptions = options.filter((option) => selected.includes(option.company_name));
  const visibleOptions = [...selectedOptions, ...matchingOptions.filter((option) => !selected.includes(option.company_name))];

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
        <Input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={t('jobs.companySearchPlaceholder')}
          className="h-10 border-zinc-200 pl-9 dark:border-zinc-700"
        />
      </div>
      {status === 'loading' ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" />{t('jobs.companyLoading')}
        </div>
      ) : status === 'error' ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-zinc-500">
          {t('jobs.companyLoadFailed')}
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>{t('jobs.retry')}</Button>
        </div>
      ) : visibleOptions.length === 0 ? (
        <p className="py-6 text-center text-sm text-zinc-400">{t('jobs.companyNoMatch')}</p>
      ) : (
        <div className="grid max-h-[22rem] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {visibleOptions.map((option) => {
            const checked = selected.includes(option.company_name);
            return (
              <button
                key={option.company_name}
                type="button"
                aria-pressed={checked}
                onClick={() => toggle(option.company_name)}
                className={`flex min-w-0 items-center gap-3 rounded-xl border p-2.5 text-left transition-all ${
                  checked
                    ? 'border-zinc-900 bg-zinc-900 text-white shadow-sm dark:border-white dark:bg-white dark:text-zinc-900'
                    : 'border-zinc-200 bg-white hover:border-zinc-400 hover:shadow-sm dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-600'
                }`}
              >
                <CompanyLogo
                  key={JSON.stringify([option.logo_url, option.fallback_logo_url])}
                  company={option.company_name}
                  logoUrl={option.logo_url || undefined}
                  fallbackLogoUrl={option.fallback_logo_url || undefined}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{option.company_name}</span>
                  <span className={`block text-xs ${checked ? 'text-white/70 dark:text-zinc-500' : 'text-zinc-400'}`}>
                    {option.job_count} {t('jobs.jobsUnit')}
                  </span>
                </span>
                {checked && <Check className="h-4 w-4 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// 岗位徽章组：列表卡片与详情面板共用
function JobBadges({ job, t }: { job: Job; t: (key: string, params?: Record<string, string | number>) => string }) {
  const { locale } = useLanguage();
  const postedAt = formatPostedDate(job.posted_at, locale);
  // T1: the employment chip reads the canonical kind the API resolved, not the
  // legacy `employment_category` column, so the list card, the side panel and
  // the detail page cannot disagree. `unknown` stays hidden (nothing to say).
  const employmentLabel = formatEmploymentKind(
    resolveEmploymentKindForDisplay(job.employment_kind, job.job_type),
    t,
  );
  const regionLabel = getRegionDisplayText(job.region, locale);
  return (
    <div className="flex flex-wrap gap-1.5 md:gap-2">
      {regionLabel && (
        <Badge variant="secondary" className="max-w-full rounded-md text-xs bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 hover:bg-zinc-100" translate="no">
          <MapPin className="h-3 w-3 mr-1 shrink-0" />
          <span className="truncate">{regionLabel}</span>
        </Badge>
      )}
      <Badge variant="secondary" className="rounded-md text-xs bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 hover:bg-zinc-100" translate="no">
        <Briefcase className="h-3 w-3 mr-1" />
        {localizeJobEnum(job.direction, t)}
      </Badge>
      <Badge variant="secondary" className="rounded-md text-xs bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 hover:bg-zinc-100" translate="no">
        <Users className="h-3 w-3 mr-1" />
        {localizeJobEnum(job.audience, t)}
      </Badge>
      {employmentLabel && (
        <Badge variant="outline" className="rounded-md text-xs border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
          {employmentLabel}
        </Badge>
      )}
      {formatExperienceLabel(job, t) && (
        <Badge variant="outline" className="rounded-md text-xs border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
          {formatExperienceLabel(job, t)}
        </Badge>
      )}
      {job.sponsorship && job.sponsorship !== 'unknown' && (
        <Badge variant="outline" className="rounded-md text-xs border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
          {job.sponsorship === 'yes' ? t('jobs.sponsor') : t('jobs.noSponsor')}
        </Badge>
      )}
      {postedAt && (
        <Badge variant="outline" className="border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 rounded-md text-xs">
          <Clock className="h-3 w-3 mr-1" />
          {t('jobs.postedOn')} {postedAt}
        </Badge>
      )}
      {formatDeadline(job.valid_through, job.deadline_time_zone) && (
        <Badge variant="outline" className="border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 rounded-md text-xs">
          <Calendar className="h-3 w-3 mr-1" />
          {t('jobs.deadline')} {formatDeadline(job.valid_through, job.deadline_time_zone)}
        </Badge>
      )}
      {job.is_active === false ? (
        <Badge variant="secondary" className="bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500 rounded-md text-xs hover:bg-zinc-100">
          {t('jobs.inactive')}
        </Badge>
      ) : (
        <Badge variant="default" className="bg-zinc-900 dark:bg-white dark:text-zinc-900 rounded-md text-xs hover:bg-zinc-900">
          {t('jobs.active')}
        </Badge>
      )}
    </div>
  );
}

function FavoriteButton({
  isFavorite,
  loading,
  onFavorite,
  t,
}: {
  isFavorite: boolean;
  loading: boolean;
  onFavorite: () => void;
  t: (key: string) => string;
}) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      title={isFavorite ? t('jobs.favorited') : t('jobs.favorite')}
      aria-label={isFavorite ? t('jobs.favorited') : t('jobs.favorite')}
      onClick={onFavorite}
      disabled={loading}
      className={isFavorite
        ? 'text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/30'
        : 'text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'}
    >
      {loading
        ? <Loader2 className="animate-spin" />
        : <Heart className={isFavorite ? 'fill-current' : ''} />}
    </Button>
  );
}

function JobsPagination({
  page,
  totalJobs,
  totalJobsIsEstimate,
  totalJobsIsUnknown,
  hasMoreJobs,
  loading,
  onPageChange,
  t,
  className,
}: {
  page: number;
  totalJobs: number;
  totalJobsIsEstimate: boolean;
  totalJobsIsUnknown: boolean;
  hasMoreJobs: boolean;
  loading: boolean;
  onPageChange: (next: number) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  className?: string;
}) {
  if (totalJobs <= 0 && !hasMoreJobs && page <= 1) return null;
  return (
    <div className={`flex flex-col items-center gap-3 text-xs md:text-sm text-zinc-400 dark:text-zinc-500 ${className ?? ''}`}>
      <span>
        {!totalJobsIsUnknown && totalJobs > 0 && (
          <>{t('jobs.foundJobs')} {totalJobsIsEstimate ? t('jobs.estimatedPrefix') : ''}{totalJobs} {t('jobs.jobsUnit')} · </>
        )}
        {t('jobs.pageOf', { page })}
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1 || loading}
          aria-label={t('jobs.previous')}
        >
          <ChevronLeft className="h-4 w-4 mr-1" />{t('jobs.previous')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onPageChange(page + 1)}
          disabled={loading || !hasMoreJobs}
          aria-label={t('jobs.next')}
        >
          {t('jobs.next')}<ChevronRight className="h-4 w-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}

function JobListMeta({
  experience,
  direction,
  jobType,
  postedLabel,
}: {
  experience: string | null;
  direction: string;
  jobType: string;
  postedLabel: string | null;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [hideDirection, setHideDirection] = useState(false);
  const [truncateExperience, setTruncateExperience] = useState(false);
  const metaBadgeClass = 'rounded-full border-zinc-200 bg-zinc-50 px-2 py-0.5 text-[11px] font-normal text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300';

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;

    const measure = () => {
      const directionBadge = row.querySelector<HTMLElement>('[data-meta="direction"]');
      const experienceBadge = row.querySelector<HTMLElement>('[data-meta="experience"]');
      if (directionBadge) directionBadge.hidden = false;
      experienceBadge?.classList.remove('min-w-0', 'shrink');
      experienceBadge?.classList.add('shrink-0');

      const overflows = () => row.scrollWidth > row.clientWidth + 1;
      const shouldHideDirection = Boolean(directionBadge && postedLabel && overflows());
      if (directionBadge) directionBadge.hidden = shouldHideDirection;
      const shouldTruncateExperience = Boolean(experienceBadge && overflows());
      if (shouldTruncateExperience) {
        experienceBadge?.classList.remove('shrink-0');
        experienceBadge?.classList.add('min-w-0', 'shrink');
      }

      setHideDirection((current) => (current === shouldHideDirection ? current : shouldHideDirection));
      setTruncateExperience((current) => (current === shouldTruncateExperience ? current : shouldTruncateExperience));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [experience, direction, jobType, postedLabel]);

  if (!experience && !direction && !jobType && !postedLabel) return null;

  return (
    <div ref={rowRef} className="mt-1.5 flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden" translate="no">
      {experience && (
        <Badge
          variant="outline"
          title={experience}
          data-meta="experience"
          className={`${truncateExperience ? 'max-w-full min-w-0 shrink' : 'shrink-0'} ${metaBadgeClass}`}
        >
          <span className={truncateExperience ? 'min-w-0 truncate' : undefined}>{experience}</span>
        </Badge>
      )}
      {direction && (
        <Badge variant="outline" data-meta="direction" hidden={hideDirection} className={`shrink-0 ${metaBadgeClass}`}>
          {direction}
        </Badge>
      )}
      {jobType && (
        <Badge variant="outline" className={`shrink-0 ${metaBadgeClass}`}>{jobType}</Badge>
      )}
      {postedLabel && (
        <Badge variant="outline" className={`shrink-0 ${metaBadgeClass}`}>{postedLabel}</Badge>
      )}
    </div>
  );
}

// lg+ 左列：紧凑岗位行（点击选中，右侧展示详情）
function JobListRow({
  job,
  selected,
  isFavorite,
  favoriteLoading,
  onSelect,
  onFavorite,
  t,
}: {
  job: Job;
  selected: boolean;
  isFavorite: boolean;
  favoriteLoading: boolean;
  onSelect: (jobId: number) => void;
  onFavorite: (jobId: number) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  const { locale } = useLanguage();
  const postedAt = formatPostedDate(job.posted_at, locale);
  const postedLabel = postedAt ? `${t('jobs.postedOn')} ${postedAt}` : null;

  return (
    <div
      className={`flex min-w-0 items-stretch gap-1 overflow-hidden rounded-xl border p-3 transition-colors ${
        selected
          ? 'border-zinc-900 bg-zinc-50 dark:border-white/60 dark:bg-white/[0.06]'
          : 'border-zinc-200 bg-white hover:border-zinc-400 dark:border-zinc-700/60 dark:bg-zinc-950 dark:hover:border-zinc-500'
      }`}
    >
      <button
        type="button"
        onClick={() => onSelect(job.id)}
        className="flex min-w-0 flex-1 items-start gap-3 overflow-hidden text-left"
      >
        <CompanyLogo company={job.company} logoUrl={job.logo_url} fallbackLogoUrl={job.logo_fallback_url} />
        <div className="min-w-0 flex-1 overflow-hidden">
          <h3 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-50">{job.title}</h3>
          <p className="truncate text-xs text-zinc-500 dark:text-zinc-400" translate="no">{job.company}</p>
          <JobListMeta
            experience={formatExperienceLabel(job, t)}
            direction={localizeJobEnum(job.direction, t)}
            jobType={formatEmploymentKind(resolveEmploymentKindForDisplay(job.employment_kind, job.job_type), t) ?? ''}
            postedLabel={postedLabel}
          />
        </div>
      </button>
      <FavoriteButton
        isFavorite={isFavorite}
        loading={favoriteLoading}
        onFavorite={() => onFavorite(job.id)}
        t={t}
      />
    </div>
  );
}

// lg+ 右列：选中岗位的完整详情与操作
function JobDetailPanel({
  job,
  isFavorite,
  favoriteLoading,
  adding,
  added,
  deadlineNow,
  onFavorite,
  onAdd,
  t,
}: {
  job: Job;
  isFavorite: boolean;
  favoriteLoading: boolean;
  adding: boolean;
  added: boolean;
  deadlineNow: number;
  onFavorite: (jobId: number) => void;
  onAdd: (jobId: number) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  return (
    <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-start gap-4">
        <div className="w-14 h-14 shrink-0">
          <CompanyLogo company={job.company} logoUrl={job.logo_url} fallbackLogoUrl={job.logo_fallback_url} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="break-words text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">{job.title}</h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-400" translate="no">{job.company}</p>
        </div>
        <FavoriteButton
          isFavorite={isFavorite}
          loading={favoriteLoading}
          onFavorite={() => onFavorite(job.id)}
          t={t}
        />
      </div>

      <div className="mt-4">
        <JobBadges job={job} t={t} />
      </div>

      {formatDeadlineRemaining(job.valid_through, deadlineNow, t) && (
        <p className="mt-3 text-sm font-semibold text-red-600 dark:text-red-400">
          {formatDeadlineRemaining(job.valid_through, deadlineNow, t)}
        </p>
      )}

      {job.description && (
        <div className="mt-5">
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">{job.description}</p>
        </div>
      )}
      {job.requirements && (
        <div className="mt-5">
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">{job.requirements}</p>
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
        {job.is_active !== false && (
          <Button
            size="sm"
            className="h-9 bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
            onClick={() => onAdd(job.id)}
            disabled={adding || added}
          >
            {adding ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : added ? (
              <>
                <Check className="h-3.5 w-3.5 mr-1" />
                {t('jobs.added')}
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t('jobs.add')}
              </>
            )}
          </Button>
        )}
        <Button size="sm" variant="outline" asChild className="h-9 rounded-lg text-xs border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100">
          <Link href={`/jobs/${job.id}`}>
            {t('jobs.viewDetail')}
          </Link>
        </Button>
        {job.job_url && (
          <Button size="sm" variant="outline" asChild className="h-9 rounded-lg text-xs border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100">
            <a href={`/api/jobs/${job.id}/open`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5 mr-1 flex-shrink-0" />
              {t('jobs.originalLink')}
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}

// 内部组件
function JobsContent() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 30;
  const [totalJobs, setTotalJobs] = useState(0);
  const [totalJobsIsEstimate, setTotalJobsIsEstimate] = useState(false);
  const [totalJobsIsUnknown, setTotalJobsIsUnknown] = useState(false);
  const [hasMoreJobs, setHasMoreJobs] = useState(false);
  const [selectedRegions, setSelectedRegions] = useState<string[]>([]);
  // 全量地区筛选：大洲与国家互斥（后端同时收到两者会做 AND）。
  const [selectedContinents, setSelectedContinents] = useState<string[]>([]);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [selectedDirections, setSelectedDirections] = useState<string[]>([]);
  // job_function (0175). The rail is single-select, so this is a string, not an
  // array, even though the URL contract allows several.
  const [selectedFunction, setSelectedFunction] = useState('');
  const [selectedJobType, setSelectedJobType] = useState('');
  const [selectedSponsorship, setSelectedSponsorship] = useState('');
  const [selectedModes, setSelectedModes] = useState<WorkplaceMode[]>([]);
  const [selectedBands, setSelectedBands] = useState<ExperienceBand[]>([]);
  const [selectedHasSalary, setSelectedHasSalary] = useState(false);
  const [selectedPosted, setSelectedPosted] = useState<PostedWindow | null>(null);
  const [selectedSort, setSelectedSort] = useState<JobSort>('relevance');
  const [selectedLimit, setSelectedLimit] = useState<number | null>(null);
  const [selectedCompanies, setSelectedCompanies] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftRegions, setDraftRegions] = useState<string[]>([]);
  const [draftContinents, setDraftContinents] = useState<string[]>([]);
  const [draftCountries, setDraftCountries] = useState<string[]>([]);
  const [draftDirections, setDraftDirections] = useState<string[]>([]);
  const [draftJobType, setDraftJobType] = useState('');
  const [draftSponsorship, setDraftSponsorship] = useState('');
  const [draftCompanies, setDraftCompanies] = useState<string[]>([]);
  const [brandSearch, setBrandSearch] = useState('');
  const [companyOptions, setCompanyOptions] = useState<CompanyOption[]>([]);
  const [companyOptionsStatus, setCompanyOptionsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const companyOptionsRequestRef = useRef<AbortController | null>(null);
  const [applyingJobId, setApplyingJobId] = useState<number | null>(null);
  const [appliedJobIds, setAppliedJobIds] = useState<Set<number>>(new Set());
  const [favoriteJobIds, setFavoriteJobIds] = useState<Set<number>>(new Set());
  const [favoriteLoadingJobId, setFavoriteLoadingJobId] = useState<number | null>(null);
  const [deadlineNow, setDeadlineNow] = useState(0);
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const detailScrollRef = useRef<HTMLDivElement>(null);

  // The list is statically rendered, so the query string is read in an effect
  // rather than through useSearchParams (which would force a Suspense boundary
  // around the whole page). `urlReady` gates the writer below: without it the
  // first write would race the seeded state and blank the shared link.
  const [urlReady, setUrlReady] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const seeded = readBrowseState(params);
    if (seeded.q) setSearchTerm(seeded.q);
    if (seeded.functions.length > 0) setSelectedFunction(seeded.functions[0]);
    if (seeded.kinds.length > 0) setSelectedJobType(seeded.kinds[0]);
    if (seeded.sponsors.length > 0) setSelectedSponsorship(seeded.sponsors[0]);
    if (seeded.countries.length > 0) setSelectedCountries(seeded.countries);
    if (seeded.continents.length > 0) setSelectedContinents(seeded.continents);
    if (seeded.modes.length > 0) setSelectedModes(seeded.modes as WorkplaceMode[]);
    if (seeded.bands.length > 0) setSelectedBands(seeded.bands as ExperienceBand[]);
    if (seeded.hasSalary) setSelectedHasSalary(true);
    if (seeded.posted) setSelectedPosted(seeded.posted);
    if (seeded.sort !== 'relevance') setSelectedSort(seeded.sort);
    if (params.has('limit')) setSelectedLimit(seeded.limit);
    if (seeded.page > 1) setPage(seeded.page);
    const urlRegions = params.getAll('region').map((value) => value.trim()).filter(Boolean);
    if (urlRegions.length > 0) setSelectedRegions(urlRegions);
    const urlDirections = params.getAll('direction').map((value) => value.trim()).filter(Boolean);
    if (urlDirections.length > 0) setSelectedDirections(urlDirections);
    // Deep link from a job page's employer panel: /jobs?company=Acme pre-selects
    // that employer.
    const company = params.get('company')?.trim();
    if (company) {
      setSelectedCompanies([company]);
      setDraftCompanies([company]);
    }
    setUrlReady(true);
  }, []);

  // Keep the address bar in step with the filters: a copied link reproduces the
  // exact list, and Back returns to the previous filter set instead of the bare
  // page. `replaceState` (not `pushState`) keeps typing in the search box from
  // flooding the history stack.
  useEffect(() => {
    if (!urlReady) return;
    const filters = browseStateToFilters({
      q: searchTerm,
      functions: selectedFunction ? [selectedFunction] : [],
      kinds: selectedJobType ? [selectedJobType] : [],
      modes: selectedModes,
      bands: selectedBands,
      sponsors: selectedSponsorship ? [selectedSponsorship] : [],
      countries: selectedCountries,
      continents: selectedContinents,
      hasSalary: selectedHasSalary,
      posted: selectedPosted,
      sort: selectedSort,
      limit: selectedLimit ?? DEFAULT_LIMIT,
      page,
    });
    if (browseSearchMatches(window.location.search, filters)) return;
    window.history.replaceState(null, '', buildBrowseUrl(window.location.pathname, filters, window.location.search));
  }, [
    urlReady,
    searchTerm,
    selectedFunction,
    selectedJobType,
    selectedSponsorship,
    selectedCountries,
    selectedContinents,
    selectedModes,
    selectedBands,
    selectedHasSalary,
    selectedPosted,
    selectedSort,
    selectedLimit,
    page,
  ]);

  useEffect(() => {
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const seeded = readBrowseState(params);
      setSearchTerm(seeded.q);
      setSelectedFunction(seeded.functions[0] ?? '');
      setSelectedJobType(seeded.kinds[0] ?? '');
      setSelectedSponsorship(seeded.sponsors[0] ?? '');
      setSelectedCountries(seeded.countries);
      setSelectedContinents(seeded.continents);
      setSelectedModes(seeded.modes as WorkplaceMode[]);
      setSelectedBands(seeded.bands as ExperienceBand[]);
      setSelectedHasSalary(seeded.hasSalary);
      setSelectedPosted(seeded.posted);
      setSelectedSort(seeded.sort);
      setSelectedLimit(params.has('limit') ? seeded.limit : null);
      setPage(seeded.page);
      setSelectedRegions(params.getAll('region').map((value) => value.trim()).filter(Boolean));
      setSelectedDirections(params.getAll('direction').map((value) => value.trim()).filter(Boolean));
      const company = params.get('company')?.trim();
      setSelectedCompanies(company ? [company] : []);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  
  // 动态配置
  const [configs, setConfigs] = useState<{
    region: JobConfig[];
    direction: JobConfig[];
    audience: JobConfig[];
  }>({ region: [], direction: [], audience: [] });
  // 全量地区筛选选项：仅挂载时拉取一次；失败或后端未部署时保持 null，退回旧的固定地区 chips。
  const [geoFacets, setGeoFacets] = useState<JobFilterFacets | null>(null);
  const jobsRequestIdRef = useRef(0);
  const jobsFetchedAtRef = useRef(0);
  const previousFilterKeyRef = useRef<string | null>(null);

  const { t, locale } = useLanguage();

  useEffect(() => {
    setDeadlineNow(Date.now());
    const timer = window.setInterval(() => setDeadlineNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (filterOpen) {
      setDraftRegions(selectedRegions);
      setDraftContinents(selectedContinents);
      setDraftCountries(selectedCountries);
      setDraftDirections(selectedDirections);
      setDraftJobType(selectedJobType);
      setDraftSponsorship(selectedSponsorship);
      setDraftCompanies(selectedCompanies);
    }
  }, [filterOpen, selectedRegions, selectedContinents, selectedCountries, selectedDirections, selectedJobType, selectedSponsorship, selectedCompanies]);

  const clearFilters = useCallback(() => {
    setSelectedRegions([]);
    setSelectedContinents([]);
    setSelectedCountries([]);
    setSelectedDirections([]);
    setSelectedFunction('');
    setSelectedJobType('');
    setSelectedSponsorship('');
    setSelectedModes([]);
    setSelectedBands([]);
    setSelectedHasSalary(false);
    setSelectedPosted(null);
    setSelectedSort('relevance');
    setSelectedCompanies([]);
    setPage(1);
  }, []);

  const applyDraftFilters = () => {
    setSelectedRegions(draftRegions);
    setSelectedContinents(draftContinents);
    setSelectedCountries(draftCountries);
    setSelectedDirections(draftDirections);
    setSelectedJobType(draftJobType);
    setSelectedSponsorship(draftSponsorship);
    setSelectedCompanies(draftCompanies);
    setPage(1);
    setFilterOpen(false);
  };

  // 大洲 / 国家 / 旧的固定地区三者互斥：选任一层都清空另外两层。
  const handleDraftContinentsChange = (values: string[]) => {
    setDraftContinents(values);
    if (values.length > 0) {
      setDraftCountries([]);
      setDraftRegions([]);
    }
  };

  const handleDraftCountriesChange = (values: string[]) => {
    setDraftCountries(values);
    if (values.length > 0) {
      setDraftContinents([]);
      setDraftRegions([]);
    }
  };

  const handleDraftRegionsChange = (values: string[]) => {
    setDraftRegions(values);
    if (values.length > 0) {
      setDraftContinents([]);
      setDraftCountries([]);
    }
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setDebouncedSearchTerm(searchTerm), 300);
    return () => window.clearTimeout(timeoutId);
  }, [searchTerm]);

  const activeFilterCount = selectedRegions.length
    + selectedContinents.length
    + selectedCountries.length
    + selectedDirections.length
    + (selectedFunction ? 1 : 0)
    + (selectedJobType ? 1 : 0)
    + (selectedSponsorship ? 1 : 0)
    + selectedModes.length
    + selectedBands.length
    + (selectedHasSalary ? 1 : 0)
    + (selectedPosted ? 1 : 0)
    + selectedCompanies.length;

  const selectedContinentLabels = selectedContinents.map((value) => {
    const raw = geoFacets?.continents.find((continent) => continent.value === value)?.label ?? value;
    return formatJobLocation(raw, locale) ?? raw;
  });
  const selectedCountryNames = selectedCountries.map((code) => {
    const rawName = geoFacets?.countries.find((country) => country.code === code)?.name;
    return formatJobLocation(code, locale, rawName) ?? rawName ?? code;
  });

  const activeFilterSummaries = [
    selectedRegions.length > 0
      ? { id: 'region', label: `${t('jobs.region')}: ${selectedRegions.map((region) => localizeJobEnum(region, t)).join(', ')}` }
      : null,
    selectedContinentLabels.length > 0 ? { id: 'continent', label: `${t('jobs.region')}: ${selectedContinentLabels.join(', ')}` } : null,
    selectedCountryNames.length > 0 ? { id: 'country', label: `${t('jobs.region')}: ${selectedCountryNames.join(', ')}` } : null,
    selectedDirections.length > 0
      ? { id: 'direction', label: `${t('jobs.direction')}: ${selectedDirections.map((direction) => localizeJobEnum(direction, t)).join(', ')}` }
      : null,
    selectedCompanies.length > 0 ? { id: 'company', label: `${t('jobs.company')}: ${selectedCompanies.join(', ')}` } : null,
    selectedJobType ? { id: 'job-type', label: `${t('jobs.jobType')}: ${formatEmploymentKind(selectedJobType, t) ?? selectedJobType}` } : null,
    selectedSponsorship ? {
      id: 'sponsorship',
      label: `${t('jobs.sponsorship')}: ${selectedSponsorship === 'yes' ? t('jobs.sponsorshipYes') : selectedSponsorship === 'no' ? t('jobs.sponsorshipNo') : t('jobs.sponsorshipUnknown')}`,
    } : null,
  ].filter((summary): summary is { id: string; label: string } => summary !== null);

  const fetchJobs = useCallback(async (options: { background?: boolean } = {}) => {
    const background = options.background === true;
    const requestId = ++jobsRequestIdRef.current;
    if (!background) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedRegions.length > 0) {
        // region= 优先于 country/continent，界面层已保证三者互斥。
        selectedRegions.forEach(r => params.append('region', r));
      } else if (selectedContinents.length > 0) {
        selectedContinents.forEach(c => params.append('continent', c));
      } else if (selectedCountries.length > 0) {
        selectedCountries.forEach(c => params.append('country', c));
      }
      if (selectedFunction) params.append('function', selectedFunction);
      if (selectedDirections.length > 0) {
        selectedDirections.forEach(d => params.append('direction', d));
      }
      if (selectedCompanies.length > 0) {
        selectedCompanies.forEach(company => params.append('company_exact', company));
      }
      const effectiveLimit = selectedLimit ?? pageSize;
      if (selectedJobType) params.append('kind', selectedJobType);
      if (selectedSponsorship) params.append('sponsorship', selectedSponsorship);
      if (selectedModes.length > 0) selectedModes.forEach(mode => params.append('mode', mode));
      if (selectedBands.length > 0) selectedBands.forEach(band => params.append('band', band));
      if (selectedHasSalary) params.set('salary', '1');
      if (selectedPosted) params.set('posted', selectedPosted);
      if (selectedSort !== 'relevance') params.set('sort', selectedSort);
      if (debouncedSearchTerm.trim()) params.set('search', debouncedSearchTerm.trim());
      params.set('diverse', '1');
      params.set('limit', String(effectiveLimit));
      params.set('page', String(page));
      params.set('offset', String((page - 1) * effectiveLimit));

      const response = await apiFetch(`/api/jobs?${params.toString()}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : `Job request failed (${response.status})`);
      }
      if (requestId !== jobsRequestIdRef.current) return;
      setJobs(data.jobs || []);
      setTotalJobs(data.pagination?.total || 0);
      setTotalJobsIsEstimate(Boolean(data.pagination?.total_is_estimate));
      setTotalJobsIsUnknown(Boolean(data.pagination?.total_is_unknown));
      setHasMoreJobs(Boolean(data.pagination?.has_more));
      setLoadError(null);
      jobsFetchedAtRef.current = Date.now();
    } catch (error) {
      if (requestId !== jobsRequestIdRef.current) return;
      console.error('Failed to fetch jobs:', error);
      // A failed request must not keep the previous filter's rows on screen:
      // it looked like "many jobs, then none after filtering" and hid the real
      // server error. Show an explicit, retryable state instead.
      setJobs([]);
      setTotalJobs(0);
      setTotalJobsIsEstimate(false);
      setTotalJobsIsUnknown(false);
      setHasMoreJobs(false);
      setLoadError(error instanceof Error ? error.message : '');
    } finally {
      if (requestId === jobsRequestIdRef.current) setLoading(false);
    }
  }, [
    page,
    pageSize,
    selectedLimit,
    debouncedSearchTerm,
    selectedRegions,
    selectedContinents,
    selectedCountries,
    selectedDirections,
    selectedFunction,
    selectedCompanies,
    selectedJobType,
    selectedSponsorship,
    selectedModes,
    selectedBands,
    selectedHasSalary,
    selectedPosted,
    selectedSort,
  ]);

  const activeFilterKey = JSON.stringify([
    debouncedSearchTerm,
    selectedRegions,
    selectedContinents,
    selectedCountries,
    selectedFunction,
    selectedDirections,
    selectedCompanies,
    selectedJobType,
    selectedSponsorship,
    selectedModes,
    selectedBands,
    selectedHasSalary,
    selectedPosted,
    selectedSort,
    selectedLimit,
  ]);

  useEffect(() => {
    const filtersChanged = previousFilterKeyRef.current !== null
      && previousFilterKeyRef.current !== activeFilterKey;
    previousFilterKeyRef.current = activeFilterKey;
    if (filtersChanged && page !== 1) {
      setPage(1);
      return;
    }
    void fetchJobs();
  }, [activeFilterKey, fetchJobs, page]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [page]);

  // 获取已投递的岗位ID列表
  const fetchAppliedJobIds = useCallback(async () => {
    try {
      const response = await apiFetch('/api/applications');
      const data = await response.json();
      const ids = new Set<number>((data.applications || []).map((app: { job_id: number }) => app.job_id));
      setAppliedJobIds(ids);
    } catch (error) {
      console.error('Failed to fetch applied job ids:', error);
    }
  }, []);

  const fetchFavoriteJobIds = useCallback(async () => {
    try {
      const response = await apiFetch('/api/favorites');
      if (!response.ok) return;
      const data = await response.json();
      const ids = new Set<number>((data.favorites || []).map((favorite: { job_id: number }) => favorite.job_id));
      setFavoriteJobIds(ids);
    } catch (error) {
      console.error('Failed to fetch favorite job ids:', error);
    }
  }, []);

  useEffect(() => {
    // 获取配置。筛选变化只触发岗位请求，不重复拉取静态配置。
    apiFetch('/api/configs')
      .then(res => res.json())
      .then(data => {
        // 合并大地区选项和具体地区选项
        // The API is scoped to the five supported markets. Filter legacy
        // configuration rows as well so stale Europe/Asia options cannot
        // reappear in the client after a config refresh.
        const regionConfigs = (data.configs?.region || []).filter((region: JobConfig) =>
          TARGET_REGION_LABELS.has(region.config_value),
        );
        // 去重：大地区选项优先
        const existingMainRegions = regionConfigs.filter(
          (r: JobConfig) => mainRegions.some(mr => mr.config_value === r.config_value)
        );
        if (existingMainRegions.length === 0) {
          setConfigs({
            ...data.configs,
            region: [...mainRegions, ...regionConfigs]
          });
        } else {
          setConfigs({
            ...(data.configs || {}),
            region: [...mainRegions, ...regionConfigs.filter(
              (region: JobConfig) => !mainRegions.some((main) => main.config_value === region.config_value),
            )],
          });
        }
      })
      .catch(console.error);
    fetchAppliedJobIds();
    fetchFavoriteJobIds();
  }, [fetchAppliedJobIds, fetchFavoriteJobIds]);

  useEffect(() => {
    // 全量地区筛选项只在挂载时拉一次；其他筛选变化会重新请求岗位列表，但不会再打这个接口。
    let cancelled = false;
    apiFetch('/api/jobs/filters', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`Job filter facets request failed (${response.status})`);
        return response.json() as Promise<Partial<JobFilterFacets>>;
      })
      .then((data) => {
        if (cancelled || !data || data.unavailable === true) return;
        if (!Array.isArray(data.continents) || !Array.isArray(data.countries)) return;
        // 目录为空（或后端降级）时没有可选的地区，保留旧的固定地区 chips。
        if (data.continents.length === 0 && data.countries.length === 0) return;
        // 全量地区筛选器接管后，旧的固定地区选择不再有可编辑入口，清掉以免
        // 出现“界面显示全部、实际仍带 region=”的幽灵筛选。
        setSelectedRegions((current) => (current.length > 0 ? [] : current));
        setDraftRegions((current) => (current.length > 0 ? [] : current));
        setGeoFacets({
          continents: data.continents,
          countries: data.countries,
          unplaced: Number(data.unplaced) || 0,
          total: Number(data.total) || 0,
          generated_at: typeof data.generated_at === 'string' ? data.generated_at : '',
        });
      })
      .catch((error) => {
        // 筛选项接口失败只影响地区筛选器（退回旧的固定地区 chips），不影响岗位列表。
        if (!cancelled) console.error('Failed to fetch job filter facets:', error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - jobsFetchedAtRef.current < 45_000) return;
      void fetchJobs({ background: true });
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [fetchJobs]);

  const refreshCompanyOptions = useCallback(async () => {
    if (companyOptionsRequestRef.current) return;
    const request = new AbortController();
    companyOptionsRequestRef.current = request;
    setCompanyOptionsStatus((status) => status === 'error' ? 'loading' : status);

    try {
      // 岗位数据接口现在要求登录态，必须走 apiFetch 带上 Bearer token
      const response = await apiFetch('/api/jobs/companies', { cache: 'no-cache', signal: request.signal });
      if (!response.ok) throw new Error(`Company options request failed (${response.status})`);
      const data = await response.json();
      if (!Array.isArray(data.companies)) throw new Error('Invalid company options response');
      if (!request.signal.aborted) {
        setCompanyOptions(data.companies);
        setCompanyOptionsStatus('ready');
      }
    } catch (error) {
      if (!request.signal.aborted) {
        console.error('Failed to fetch company options:', error);
        setCompanyOptionsStatus((status) => status === 'ready' ? status : 'error');
      }
    } finally {
      if (companyOptionsRequestRef.current === request) companyOptionsRequestRef.current = null;
    }
  }, []);

  useEffect(() => {
    void refreshCompanyOptions();
    return () => {
      companyOptionsRequestRef.current?.abort();
      companyOptionsRequestRef.current = null;
    };
  }, [refreshCompanyOptions]);

  useEffect(() => {
    if (!filterOpen) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshCompanyOptions();
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [filterOpen, refreshCompanyOptions]);

  const handleFavorite = async (jobId: number) => {
    const isFavorite = favoriteJobIds.has(jobId);
    setFavoriteLoadingJobId(jobId);
    try {
      const response = await apiFetch('/api/favorites', {
        method: isFavorite ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_id: jobId }),
      });
      const data = await response.json();
      if (!response.ok) {
        alert(data.error || t('jobs.favoriteFailed'));
        return;
      }
      setFavoriteJobIds((current) => {
        const next = new Set(current);
        if (isFavorite) next.delete(jobId);
        else next.add(jobId);
        return next;
      });
    } catch (error) {
      console.error('Failed to update favorite:', error);
      alert(t('jobs.favoriteRetry'));
    } finally {
      setFavoriteLoadingJobId(null);
    }
  };

  // 添加到网申管理
  const handleAdd = async (jobId: number) => {
    if (appliedJobIds.has(jobId)) {
      return;
    }

    setApplyingJobId(jobId);
    try {
      const response = await apiFetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: jobId,
          status: 'pending',
          notes: '',
        }),
      });
      
      const data = await response.json();
      
      if (data.application) {
        setAppliedJobIds(new Set([...appliedJobIds, jobId]));
      } else if (data.error) {
        alert(t('jobs.addFailed') + ': ' + data.error);
      }
    } catch (error) {
      console.error('Failed to add:', error);
      alert(t('jobs.addFailedRetry'));
    } finally {
      setApplyingJobId(null);
    }
  };

  const filteredJobs = diversifyJobs(jobs, page);
  const selectedJob = filteredJobs.find((job) => job.id === selectedJobId) ?? filteredJobs[0] ?? null;

  // 列表刷新后：原选中岗位仍在则保持选中，否则自动选中第一个
  useEffect(() => {
    setSelectedJobId((current) => {
      if (current != null && jobs.some((job) => job.id === current)) return current;
      return jobs.length > 0 ? jobs[0].id : null;
    });
  }, [jobs]);

  // 切换选中岗位时，详情面板滚回顶部
  useEffect(() => {
    detailScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedJobId]);

  // S3: catalogue-wide facet counts, precomputed by refresh_job_facets() and
  // served from job_facet_counts in ~0.2 ms. They answer "how many openings have
  // this attribute", not "how many the current filter would leave" — the latter
  // would need a GROUP BY per interaction.
  const facets = useJobFacets();
  const kindCounts = facetCountMap(facets, 'employment_kind');
  const sponsorshipCounts = facetCountMap(facets, 'sponsorship');
  const functionCounts = facetCountMap(facets, 'job_function');

  // Only functions that actually have openings, in the canonical order rather
  // than by count: a rail that reorders itself as the catalogue shifts is hard
  // to use. The active one stays visible even if its count drops to zero.
  //
  // When the counts are unavailable the full vocabulary is shown without badges
  // instead of an empty rail — otherwise a missing facets table would look like
  // "this catalogue has no functions".
  const functionRailItems = (functionCounts
    ? FUNCTION_VALUES
      .map((value) => ({
        key: value,
        label: t(`jobs.function.${value}`),
        count: functionCounts[value] ?? null,
      }))
      .filter((item) => item.key === selectedFunction || (item.key !== 'unknown' && (item.count ?? 0) > 0))
    : FUNCTION_VALUES
      .filter((value) => value !== 'unknown' || value === selectedFunction)
      .map((value) => ({
        key: value,
        label: t(`jobs.function.${value}`),
        count: null,
      })));

  const railGroups = [
    {
      key: 'function',
      label: t('jobs.function'),
      items: [{ key: '', label: t('jobs.anyFunctions') }, ...functionRailItems],
    },
    {
      key: 'region',
      label: t('jobs.region'),
      items: [
        { key: '', label: t('jobs.anyRegions') },
        ...(configs.region ?? []).map((item) => ({ key: item.config_value, label: localizeJobEnum(item.config_value, t) })),
      ],
    },
  ];

  // Every condition the user can see and remove, in the order they were added.
  // Keeping this as one list means the chips row and the empty state cannot
  // disagree about which filters are active.
  const removeFilter = (apply: () => void) => {
    apply();
    setPage(1);
  };

  const activeFilterChips = [
    searchTerm.trim() ? { id: 'q', label: `“${searchTerm.trim()}”`, onRemove: () => removeFilter(() => setSearchTerm('')) } : null,
    selectedFunction ? { id: 'function', label: t(`jobs.function.${selectedFunction}`), onRemove: () => removeFilter(() => setSelectedFunction('')) } : null,
    selectedJobType ? { id: 'jobType', label: formatEmploymentKind(selectedJobType, t) ?? selectedJobType, onRemove: () => removeFilter(() => setSelectedJobType('')) } : null,
    selectedSponsorship
      ? {
        id: 'sponsorship',
        label: selectedSponsorship === 'yes'
          ? t('jobs.sponsorshipYes')
          : selectedSponsorship === 'no'
            ? t('jobs.sponsorshipNo')
            : t('jobs.sponsorshipUnknown'),
        onRemove: () => removeFilter(() => setSelectedSponsorship('')),
      }
      : null,
    ...selectedModes.map((mode) => ({
      id: `mode-${mode}`,
      label: t(`jobs.mode.${mode}`),
      onRemove: () => removeFilter(() => setSelectedModes((prev) => prev.filter((value) => value !== mode))),
    })),
    ...selectedBands.map((band) => ({
      id: `band-${band}`,
      label: band,
      onRemove: () => removeFilter(() => setSelectedBands((prev) => prev.filter((value) => value !== band))),
    })),
    selectedHasSalary
      ? { id: 'salary', label: t('jobs.salaryOnly'), onRemove: () => removeFilter(() => setSelectedHasSalary(false)) }
      : null,
    selectedPosted
      ? { id: 'posted', label: t(`jobs.posted.${selectedPosted}`), onRemove: () => removeFilter(() => setSelectedPosted(null)) }
      : null,
    ...selectedRegions.map((region) => ({
      id: `region-${region}`,
      label: localizeJobEnum(region, t),
      onRemove: () => removeFilter(() => setSelectedRegions((prev) => prev.filter((value) => value !== region))),
    })),
    ...selectedContinents.map((continent) => {
      const raw = geoFacets?.continents.find((entry) => entry.value === continent)?.label ?? continent;
      return {
        id: `continent-${continent}`,
        label: formatJobLocation(raw, locale) ?? raw,
        onRemove: () => removeFilter(() => setSelectedContinents((prev) => prev.filter((value) => value !== continent))),
      };
    }),
    ...selectedCountries.map((code) => {
      const rawName = geoFacets?.countries.find((entry) => entry.code === code)?.name;
      return {
        id: `country-${code}`,
        label: formatJobLocation(code, locale, rawName) ?? rawName ?? code,
        onRemove: () => removeFilter(() => setSelectedCountries((prev) => prev.filter((value) => value !== code))),
      };
    }),
    ...selectedDirections.map((direction) => ({
      id: `direction-${direction}`,
      label: localizeJobEnum(direction, t),
      onRemove: () => removeFilter(() => setSelectedDirections((prev) => prev.filter((value) => value !== direction))),
    })),
    ...selectedCompanies.map((company) => ({
      id: `company-${company}`,
      label: company,
      onRemove: () => removeFilter(() => setSelectedCompanies((prev) => prev.filter((value) => value !== company))),
    })),
  ].filter((chip): chip is { id: string; label: string; onRemove: () => void } => chip !== null);

  const clearAllFilters = () => {
    setSearchTerm('');
    setSelectedJobType('');
    setSelectedSponsorship('');
    setSelectedRegions([]);
    setSelectedContinents([]);
    setSelectedCountries([]);
    setSelectedDirections([]);
    setSelectedFunction('');
    setSelectedModes([]);
    setSelectedBands([]);
    setSelectedHasSalary(false);
    setSelectedPosted(null);
    setSelectedSort('relevance');
    setSelectedCompanies([]);
    setPage(1);
  };

  const railActive = selectedFunction || selectedDirections[0] || selectedRegions[0] || '';

  const handleRailSelect = (groupKey: string, itemKey: string) => {
    if (groupKey === 'function') {
      setSelectedFunction(itemKey);
    } else if (groupKey === 'direction') {
      setSelectedDirections(itemKey ? [itemKey] : []);
    } else {
      setSelectedRegions(itemKey ? [itemKey] : []);
      setSelectedContinents([]);
      setSelectedCountries([]);
    }
    setPage(1);
  };

  return (
    <div className="min-h-screen bg-[#faf7f2] dark:bg-zinc-950">
      <Header1 />
      <main className="light-scope relative mx-auto w-full max-w-[1200px] px-4 pb-12 pt-[5.5rem] sm:px-6 md:pb-16">
        {/* 深色模式顶部琥珀氛围光 */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 hidden h-80 bg-[radial-gradient(60%_60%_at_50%_0%,rgba(255,255,255,0.05),transparent_70%)] dark:block" />
        {/* Hero：单行紧凑头部 */}
        <div className="relative mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50 md:text-2xl">{t('page.jobs.title')}</h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('page.jobs.subtitle')}</p>
          </div>
          <Link href="/ai-match" className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white">
            <Sparkles className="h-4 w-4 text-amber-500" />
            {t('jobs.aiMatchHint')}
            <ChevronRight className="h-4 w-4" />
          </Link>
        </div>

        <div className="grid gap-5 lg:grid-cols-[248px_minmax(0,1fr)] lg:items-start">
          <aside className="hidden lg:sticky lg:top-20 lg:block">
            <BrowseRail
              railTitle={t('jobs.railTitle')}
              railSubtitle={t('jobs.railSubtitle')}
              groups={railGroups}
              activeKey={railActive}
              onSelect={handleRailSelect}
            />
          </aside>

          <div className="min-w-0">
        {/* Filters */}
        <Card className="relative mb-0 rounded-[18px] border-[#efe7dc] shadow-[0_1px_2px_rgba(36,26,16,0.04)] bg-white dark:border-white/10 dark:bg-white/[0.04]">
          <CardContent className="py-3">
            <div className="flex flex-wrap items-center gap-2 md:gap-3">
              {/* 搜索框 */}
              <JobsSearchInput
                value={searchTerm}
                onChange={setSearchTerm}
                placeholder={t('jobs.searchPlaceholder')}
                className="sm:max-w-[340px]"
              />
              
              <FilterSelect
                label={t('jobs.jobType')}
                value={selectedJobType}
                options={jobTypeOptions.map((item) => ({
                  value: item.config_value,
                  label: formatEmploymentKind(item.config_value, t) ?? item.config_value,
                  count: kindCounts?.[item.config_value] ?? null,
                }))}
                onChange={(value) => {
                  setSelectedJobType(value);
                  setPage(0);
                }}
                anyLabel={t('jobs.all')}
                width="w-[150px]"
              />

              <FilterSelect
                label={t('jobs.sponsorship')}
                value={selectedSponsorship}
                options={[
                  { value: 'yes', label: t('jobs.sponsorshipYes'), count: sponsorshipCounts?.yes ?? null },
                  { value: 'no', label: t('jobs.sponsorshipNo'), count: sponsorshipCounts?.no ?? null },
                  { value: 'unknown', label: t('jobs.sponsorshipUnknown'), count: sponsorshipCounts?.unknown ?? null },
                ]}
                onChange={(value) => {
                  setSelectedSponsorship(value);
                  setPage(0);
                }}
                anyLabel={t('jobs.all')}
                width="w-[168px]"
              />

              {/* 集中筛选入口：草稿条件在点击应用前不会触发请求 */}
              <div className="flex flex-wrap items-center gap-2 md:gap-3">
                <Sheet open={filterOpen} onOpenChange={setFilterOpen}>
                  <SheetTrigger asChild>
                    <Button type="button" variant="outline" className="h-8 rounded-lg border-zinc-200 px-3 text-xs dark:border-zinc-700">
                      <SlidersHorizontal className="mr-2 h-4 w-4" />
                      {t('jobs.filter')}
                      {activeFilterCount > 0 && (
                        <Badge className="ml-2 rounded-full bg-zinc-900 px-1.5 text-[10px] text-white dark:bg-white dark:text-zinc-900">
                          {activeFilterCount}
                        </Badge>
                      )}
                    </Button>
                  </SheetTrigger>
                  <SheetContent side="right" className="w-full border-zinc-200 p-0 dark:border-zinc-800 sm:max-w-md">
                    <SheetHeader className="border-b border-zinc-100 px-5 py-5 text-left dark:border-zinc-800">
                      <SheetTitle className="flex items-center gap-2 text-lg"><SlidersHorizontal className="h-5 w-5" />{t('jobs.filterTitle')}</SheetTitle>
                      <SheetDescription>{t('jobs.filterDescription')}</SheetDescription>
                    </SheetHeader>
                    <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
                      <FilterSection label={t('jobs.region')} icon={MapPin}>
                        {geoFacets ? (
                          <div className="space-y-3">
                            {draftRegions.length > 0 && (
                              <div className="flex flex-wrap gap-1.5">
                                {draftRegions.map((region) => (
                                  <button
                                    key={region}
                                    type="button"
                                    onClick={() => handleDraftRegionsChange(draftRegions.filter((value) => value !== region))}
                                    className="inline-flex items-center gap-1 rounded-md border border-zinc-900 bg-zinc-900 px-2.5 py-1 text-xs text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                                  >
                                    <span>{localizeJobEnum(region, t)}</span>
                                    <X className="h-3 w-3" />
                                  </button>
                                ))}
                              </div>
                            )}
                            <JobGeoFilter
                              facets={geoFacets}
                              selectedContinents={draftContinents}
                              selectedCountries={draftCountries}
                              onContinentsChange={handleDraftContinentsChange}
                              onCountriesChange={handleDraftCountriesChange}
                            />
                          </div>
                        ) : (
                          /* 全量地区筛选项不可用时退回旧的固定目标市场 chips。 */
                          <CheckboxOptions options={configs.region || []} selected={draftRegions} onChange={handleDraftRegionsChange} t={t} />
                        )}
                      </FilterSection>
                      <FilterSection label={t('jobs.direction')} icon={Briefcase}>
                        {process.env.NEXT_PUBLIC_JOBS_DIRECTION_FILTER === 'on' ? (
                          <CheckboxOptions options={configs.direction || []} selected={draftDirections} onChange={setDraftDirections} t={t} />
                        ) : (
                          <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                            {t('jobs.directionCalibrating')}
                          </p>
                        )}
                      </FilterSection>
                      <FilterSection label={t('jobs.company')} icon={Building2}>
                        <BrandOptions
                          options={companyOptions}
                          selected={draftCompanies}
                          search={brandSearch}
                          status={companyOptionsStatus}
                          onRetry={refreshCompanyOptions}
                          onSearchChange={setBrandSearch}
                          onChange={setDraftCompanies}
                          t={t}
                        />
                      </FilterSection>
                      <FilterSection label={t('jobs.jobType')} icon={Briefcase}>
                        <RadioOptions value={draftJobType} options={jobTypeOptions} allLabel={t('jobs.any')} onChange={setDraftJobType} formatValue={(value) => formatEmploymentKind(value, t) ?? value} />
                      </FilterSection>
                      <FilterSection label={t('jobs.sponsorship')} icon={Users}>
                        <RadioOptions value={draftSponsorship} options={sponsorshipOptions} allLabel={t('jobs.any')} onChange={setDraftSponsorship} formatValue={(value) => value === 'yes' ? t('jobs.sponsorshipYes') : value === 'no' ? t('jobs.sponsorshipNo') : t('jobs.sponsorshipUnknown')} />
                      </FilterSection>
                    </div>
                    <SheetFooter className="border-t border-zinc-100 px-5 py-4 dark:border-zinc-800 sm:flex-row sm:justify-between">
                      <Button type="button" variant="ghost" onClick={() => { setDraftRegions([]); setDraftContinents([]); setDraftCountries([]); setDraftDirections([]); setDraftJobType(''); setDraftSponsorship(''); setDraftCompanies([]); setBrandSearch(''); }}>
                        <RotateCcw className="mr-2 h-4 w-4" />{t('jobs.reset')}
                      </Button>
                      <Button type="button" onClick={applyDraftFilters} className="bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200">{t('jobs.apply')}</Button>
                    </SheetFooter>
                  </SheetContent>
                </Sheet>
                {activeFilterCount > 0 && (
                  <button type="button" onClick={clearFilters} className="inline-flex items-center gap-1 px-2 py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-900 dark:hover:text-zinc-100">
                    <X className="h-3 w-3" />{t('jobs.clearAll')}
                  </button>
                )}
              </div>
              {activeFilterSummaries.length > 0 && (
                <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                  {activeFilterSummaries.map((summary) => (
                    <Badge key={summary.id} variant="secondary" className="max-w-full rounded-md bg-zinc-100 px-2 py-1 text-xs font-normal text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      <span className="truncate">{summary.label}</span>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {activeFilterChips.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <ActiveFilterChips
              filters={activeFilterChips}
              onClearAll={clearAllFilters}
              clearAllLabel={t('jobs.clearAll')}
              removeFilterLabel={t('jobs.removeFilter')}
            />
          </div>
        )}

        {/* Results */}
        <div className="relative">
          <ResultsCount
            count={totalJobs}
            noun={t('jobs.jobsUnit')}
            loading={loading}
          />
          {loading ? (
            <div className="text-center py-12 text-zinc-400">
              <Loader2 className="h-8 w-8 animate-spin mx-auto mb-2" />
              {t('jobs.loading')}
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 dark:border-zinc-800 py-14 text-center">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('jobs.loadFailed')}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={() => { void fetchJobs(); }}
                disabled={loading}
              >
                <RotateCcw className="mr-2 h-4 w-4" />
                {t('jobs.retry')}
              </Button>
            </div>
          ) : filteredJobs.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 py-14 text-center dark:border-zinc-800">
              <Briefcase className="mx-auto mb-3 h-10 w-10 text-zinc-400 opacity-40" />
              <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('jobs.noJobs')}</p>
              {activeFilterChips.length > 0 && (
                <div className="mt-5">
                  {/* An empty page is a dead end unless it names the condition to drop. */}
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('jobs.emptySuggestion')}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
                    {activeFilterChips.slice(0, 3).map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={chip.onRemove}
                        className="rounded text-xs font-semibold text-[#a9633f] underline decoration-[#d6c9b6] underline-offset-4 transition-colors hover:text-[#12100e] hover:decoration-[#12100e] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c46a4a]/40 dark:text-amber-300 dark:hover:text-white"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* 岗位索引：整行进入站内岗位页，右侧箭头才是企业原页。 */}
              <JobCardListV2 className="max-w-[880px]">
                {filteredJobs.map((job, index) => (
                  <JobCardV2
                    key={job.id}
                    card={job.card_v2 ?? buildJobCardV2(job)}
                    priority={index < 6}
                    isFavorite={favoriteJobIds.has(job.id)}
                    favoriteLoading={favoriteLoadingJobId === job.id}
                    adding={applyingJobId === job.id}
                    added={appliedJobIds.has(job.id)}
                    onFavorite={() => handleFavorite(job.id)}
                    onAdd={() => handleAdd(job.id)}
                  />
                ))}
              </JobCardListV2>
              <JobsPagination
                page={page}
                totalJobs={totalJobs}
                totalJobsIsEstimate={totalJobsIsEstimate}
                totalJobsIsUnknown={totalJobsIsUnknown}
                hasMoreJobs={hasMoreJobs}
                loading={loading}
                onPageChange={setPage}
                t={t}
                className="mt-4"
              />
            </>
          )}
        </div>
          </div>
        </div>
      </main>
    </div>
  );
}

// 导出默认函数
export default function JobsPage() {
  return (
    <AuthGuard>
      <JobsContent />
    </AuthGuard>
  );
}
