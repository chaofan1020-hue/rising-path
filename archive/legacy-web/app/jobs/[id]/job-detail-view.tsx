'use client';

import { useState, useEffect } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  Briefcase,
  Calendar,
  Clock,
  ExternalLink,
  Heart,
  Loader2,
  Sparkles,
  Zap,
} from 'lucide-react';

import { AutoApplyAssistant } from '@/components/auto-apply-assistant';
import { AuthGuard } from '@/components/auth-guard';
import { isPublicJobDetailEnabled } from '@/lib/public-job-flag';
import PageBackButton from '@/components/page-back-button';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AiSummaryNote,
  CompanyPanel,
  DetailList,
  DetailSection,
  DetailTabs,
  FactGrid,
  FreeBadge,
  JobDetailHeader,
  JobPaper,
  RailCard,
  SalaryBenchmarkNote,
  SalarySummary,
  SimilarJobsPanel,
  SkillChips,
  SponsorshipPanel,
  type GlanceFact,
} from '@/components/job-detail/job-detail-ui';
import { ResumeAvailabilityHint } from '@/components/resume-availability-hint';
import { apiFetch } from '@/lib/api-client';
import { pickEligibleResumeId } from '@/lib/resume-availability';
import { readActiveResumeId, writeActiveResumeId } from '@/lib/active-resume';
import type { SalaryBenchmark } from '@/lib/salary-benchmark';
import { getJobDeadlineRemaining } from '@/lib/job-deadline';
import { formatEmploymentKind } from '@/lib/job-employment-kind';
import { formatJobLocation, parseJobLocations } from '@/lib/job-location';
import {
  buildJobCardV2,
  formatRelativeTime,
  formatSalaryView,
  readEducation,
  readIndustry,
  readOverview,
  readSkillSignals,
} from '@/lib/job-card-v2';
import {
  getStructuredSections,
  type RequirementSectionKey,
  type StructuredRequirements,
} from '@/lib/job-requirements-structure';
import { useLanguage } from '@/lib/language-context';
import { useResumeAvailability } from '@/hooks/use-resume-availability';
import { useCreditPrices } from '@/hooks/use-credit-prices';


interface Job {
  id: number;
  title: string;
  company: string;
  region: string | null;
  country_code?: string | null;
  direction: string;
  audience: string;
  description: string | null;
  requirements?: string;
  overview?: string;
  responsibilities?: string;
  nice_to_have?: string;
  requirements_structured?: StructuredRequirements | null;
  salary_range: string;
  job_url: string;
  logo_url?: string;
  logo_fallback_url?: string;
  sponsorship?: 'yes' | 'no' | 'unknown';
  posted_at?: string | null;
  created_at: string;
  valid_through?: string | null;
  display_status?: 'listed' | 'enriched' | 'stale' | 'closed' | null;
  deadline_time_zone?: string | null;
  application_deadline?: string | null;
  job_type?: string;
  employment_type?: string | null;
  employment_category?: string | null;
  employment_kind?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  is_active?: boolean;
  workplace_type?: string | null;
  /** Field provenance, used to tell stated sponsorship from inferred/historical. */
  field_evidence?: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
  /** Measured peer salary range, present only when the posting itself lists none. */
  salary_benchmark?: SalaryBenchmark | null;
  // 公司信息
  company_info?: {
    id: number;
    company_name: string;
    careers_page?: string;
    logo_url?: string;
    short_desc?: string;
    full_desc?: string;
    headquarters?: string;
    industry?: string;
  };
  // 公司档案（companies 表，官网抽取；缺失时字段为 null）
  company_profile?: {
    name: string;
    domain: string | null;
    description: string | null;
    industry: string | null;
    size_band: string | null;
    hq_country: string | null;
    profile_source_url?: string | null;
  } | null;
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

function formatDeadlineRemaining(value: string | null | undefined, now: number, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (!now) return null;
  const remaining = getJobDeadlineRemaining(value, now);
  if (!remaining) return null;
  // Deadline expiry alone is not a verified job closure.
  if (remaining.expired) return null;
  if (remaining.days > 7) return null;
  return t('jobs.daysLeft', { days: remaining.days });
}

function formatExperienceSummary(job: Pick<Job, 'experience_min_years' | 'experience_max_years' | 'experience_text'>, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (job.experience_min_years != null && job.experience_max_years != null) return t('jobDetail.experienceRange', { min: job.experience_min_years, max: job.experience_max_years });
  if (job.experience_min_years != null) return t('jobDetail.experiencePlus', { min: job.experience_min_years });
  if (job.experience_max_years != null) return t('jobDetail.experienceMax', { max: job.experience_max_years });
  return job.experience_text?.trim() || null;
}

function formatExperienceRequirement(job: Pick<Job, 'experience_min_years' | 'experience_max_years' | 'experience_text'>, t: (key: string, params?: Record<string, string | number>) => string): string | null {
  if (job.experience_text?.trim()) return job.experience_text.trim();
  return formatExperienceSummary(job, t);
}

interface RelatedJob {
  id: number;
  title: string;
  region: string | null;
}

interface ResumeOption {
  id: number;
  file_name: string;
  processing_status?: string;
  segmentation_confirmed?: boolean;
  profile_version?: number;
  user_info?: {
    name?: string;
  };
}

interface JobMatchSnapshot {
  id?: number;
  resume_id: number;
  job_id: number;
  match_score: number;
  match_reason: string;
  suggestions: string;
  score_breakdown: Record<string, number>;
  evidence: string[];
  key_gaps: string[];
  resume_profile_version: number;
  created_at?: string;
}

const scoreBreakdownLabels: Array<{ key: string; label: string }> = [
  { key: 'ats', label: 'jobDetail.scoreAts' },
  { key: 'keywords', label: 'jobDetail.scoreKeywords' },
  { key: 'experience', label: 'jobDetail.scoreExperience' },
  { key: 'evidence', label: 'jobDetail.scoreEvidence' },
  { key: 'region', label: 'jobDetail.scoreRegion' },
  { key: 'profile_fit', label: 'jobDetail.scoreProfileFit' },
];

// 内部组件
function JobDetailContent({
  initialJob = null,
  initialRelatedJobs = [],
  initialCompanyOpenRoles = null,
}: {
  initialJob?: Record<string, unknown> | null;
  initialRelatedJobs?: RelatedJob[];
  initialCompanyOpenRoles?: number | null;
}) {
  const params = useParams();
  const searchParams = useSearchParams();
  const { t, locale } = useLanguage();
  const { actionLabel } = useCreditPrices();
  // 服务端已经把岗位塞进来（E4b）：首屏直接出内容，客户端再拉一次做字段刷新。
  const [job, setJob] = useState<Job | null>(() => (initialJob as unknown as Job | null) ?? null);
  // Parsed requirement sections, when the parser has run for this job. Falls back
  // to the legacy pipe-separated fields below when absent.
  const structuredSections = getStructuredSections(job?.requirements_structured);
  const hasStructuredSections = structuredSections.length > 0;
  const [relatedJobs, setRelatedJobs] = useState<RelatedJob[]>(initialRelatedJobs);
  // Total in-catalogue openings for this employer. Separate from `relatedJobs`,
  // which is capped at four; this is what the sidebar quotes.
  const [companyOpenRoles, setCompanyOpenRoles] = useState<number | null>(initialCompanyOpenRoles);
  const [loading, setLoading] = useState(initialJob === null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const { loading: resumesLoading, error: resumesError, availability, reload: reloadResumes } = useResumeAvailability<ResumeOption>();
  const resumes = availability.eligible;
  const [selectedResumeId, setSelectedResumeId] = useState('');
  const [match, setMatch] = useState<JobMatchSnapshot | null>(null);
  const [matchLoading, setMatchLoading] = useState(false);
  const [matchError, setMatchError] = useState('');
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [deadlineNow, setDeadlineNow] = useState(0);

  const requestedResumeId = searchParams.get('resumeId');

  useEffect(() => {
    setDeadlineNow(Date.now());
    const timer = window.setInterval(() => setDeadlineNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  
  useEffect(() => {
    const fetchJob = async () => {
      try {
        const response = await apiFetch(`/api/jobs/${params.id}`);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload.error || t('jobDetail.notFound'));
        }
        const data = payload;
        setJob(data.job);
        
        // 获取同公司其他岗位
        if (data.job.company) {
          const relatedRes = await apiFetch(`/api/jobs?company=${encodeURIComponent(data.job.company)}&limit=5`);
          // 匿名访客这里会 401：保留服务端注入的同公司岗位，别清空
          if (relatedRes.ok) {
            const relatedData = await relatedRes.json();
            const others = (relatedData.jobs || []).filter((j: Job) => j.id !== data.job.id);
            setRelatedJobs(others.slice(0, 4));
            const total = Number(relatedData?.pagination?.total);
            setCompanyOpenRoles(Number.isFinite(total) && total > 0 ? total : null);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : t('jobDetail.loadFailed'));
      } finally {
        setLoading(false);
      }
    };

    if (params.id) {
      fetchJob();
      checkIfApplied();
      checkIfFavorite();
    }
  }, [params.id]);

  useEffect(() => {
    if (resumesLoading) return;
    const next = pickEligibleResumeId(resumes, requestedResumeId || readActiveResumeId());
    setSelectedResumeId(next ? String(next) : '');
    if (next) writeActiveResumeId(next);
  }, [requestedResumeId, resumes, resumesLoading]);

  const checkIfFavorite = async () => {
    try {
      const response = await apiFetch('/api/favorites');
      if (!response.ok) return;
      const data = await response.json();
      setIsFavorite((data.favorites || []).some((favorite: { job_id: number }) => (
        favorite.job_id === Number(params.id)
      )));
    } catch (error) {
      console.error('Failed to check favorite status:', error);
    }
  };

  useEffect(() => {
    if (!selectedResumeId || !params.id) {
      setMatch(null);
      return;
    }

    let active = true;
    const fetchSavedMatch = async () => {
      setMatchLoading(true);
      setMatchError('');
      try {
        const response = await apiFetch(
          `/api/ai/match?jobId=${encodeURIComponent(String(params.id))}&resumeId=${encodeURIComponent(selectedResumeId)}`,
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || t('jobDetail.scoreLoadFailed'));
        if (active) setMatch(data.match || null);
      } catch (error) {
        if (active) setMatchError(error instanceof Error ? error.message : t('jobDetail.scoreLoadFailed'));
      } finally {
        if (active) setMatchLoading(false);
      }
    };

    fetchSavedMatch();
    return () => {
      active = false;
    };
  }, [params.id, selectedResumeId]);

  const checkIfApplied = async () => {
    if (!params.id) return;
    try {
      const response = await apiFetch('/api/applications');
      const data = await response.json();
      const hasApplied = (data.applications || []).some((app: { job_id: number }) => app.job_id === Number(params.id));
      setApplied(hasApplied);
    } catch (error) {
      console.error('Failed to check application status:', error);
    }
  };

  const handleAutoApply = async () => {
    if (applied) {
      if (job?.job_url) {
        const applyContext = {
          jobId: Number(params.id),
          company: job.company,
          title: job.title,
          jobUrl: job.job_url,
          resumeId: selectedResumeId ? Number(selectedResumeId) : undefined,
        };
        window.postMessage({ type: "liorvix-apply-context", context: applyContext }, window.location.origin);
        window.open(`/api/jobs/${job.id}/open`, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (!job?.job_url) {
      alert(t('jobDetail.noWebsite'));
      return;
    }

    setApplying(true);
    try {
      const response = await apiFetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          job_id: Number(params.id),
          status: 'pending',
          notes: '',
          ...(selectedResumeId ? { resume_id: Number(selectedResumeId) } : {}),
        }),
      });
      
      const data = await response.json();
      
      if (data.application) {
        setApplied(true);
        const applyContext = {
          jobId: Number(params.id),
          company: job.company,
          title: job.title,
          jobUrl: job.job_url,
          resumeId: selectedResumeId ? Number(selectedResumeId) : undefined,
        };
        window.postMessage({ type: "liorvix-apply-context", context: applyContext }, window.location.origin);
        window.open(`/api/jobs/${job.id}/open`, '_blank', 'noopener,noreferrer');
      } else if (data.error) {
        alert(`${t('jobDetail.applyFailed')}: ${data.error}`);
      }
    } catch (error) {
      alert(t('jobDetail.applyRetry'));
    } finally {
      setApplying(false);
    }
  };

  const handleScore = async () => {
    if (!selectedResumeId || !params.id) return;

    setMatchLoading(true);
    setMatchError('');
    try {
      const response = await apiFetch('/api/ai/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resumeId: selectedResumeId,
          jobId: Number(params.id),
          locale,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('jobDetail.scoreFailed'));
      const nextMatch = data.matches?.[0] as JobMatchSnapshot | undefined;
      if (!nextMatch) throw new Error(t('jobDetail.scoreInvalid'));
      setMatch(nextMatch);
    } catch (error) {
      setMatchError(error instanceof Error ? error.message : t('jobDetail.scoreFailed'));
    } finally {
      setMatchLoading(false);
    }
  };

  const handleFavorite = async () => {
    if (!params.id) return;

    const nextFavorite = !isFavorite;
    setFavoriteLoading(true);
    try {
      const response = await apiFetch('/api/favorites', {
        method: nextFavorite ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ job_id: Number(params.id) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || t('jobDetail.favoriteFailed'));
      setIsFavorite(nextFavorite);
    } catch (error) {
      alert(error instanceof Error ? error.message : t('jobDetail.favoriteRetry'));
    } finally {
      setFavoriteLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-white dark:bg-zinc-950 flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-zinc-400" />
      </div>
    );
  }

  if (error || !job) {
    return (
      <div className="min-h-screen bg-white dark:bg-zinc-950 flex flex-col items-center justify-center gap-4">
        <AlertCircle className="h-12 w-12 text-zinc-300 dark:text-zinc-600" />
        <p className="text-zinc-500 dark:text-zinc-400">{error || t('jobDetail.notFound')}</p>
        <PageBackButton fallbackHref="/jobs" label={t('jobDetail.backToJobs')} />
      </div>
    );
  }

  const postedAtMs = job.posted_at ? Date.parse(job.posted_at) : NaN;
  const postedDays = deadlineNow && Number.isFinite(postedAtMs)
    ? Math.max(0, Math.floor((deadlineNow - postedAtMs) / (1000 * 60 * 60 * 24)))
    : null;
  const postedAtLabel = Number.isFinite(postedAtMs)
    ? new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : locale, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(postedAtMs))
    : null;
  const isNew = postedDays != null && postedDays <= 7;
  const isHot = (relatedJobs.length > 3);
  const cardV2 = buildJobCardV2({
    id: job.id,
    title: job.title,
    company: job.company,
    region: job.region,
    sponsorship: job.sponsorship,
    employment_kind: job.employment_kind ?? null,
    job_type: job.job_type ?? null,
    employment_type: job.employment_type ?? null,
    employment_category: job.employment_category ?? null,
    experience_min_years: job.experience_min_years,
    experience_max_years: job.experience_max_years,
    salary_range: job.salary_range,
    posted_at: job.posted_at,
    job_url: job.job_url,
    requirements_structured: job.requirements_structured,
    field_evidence: job.field_evidence,
    workplace_type: job.workplace_type ?? null,
    is_active: job.is_active !== false,
  });

  const salaryLabel = formatSalaryView(cardV2.salary, locale) ?? (job.salary_range?.trim() || null);
  const workModelLabel = cardV2.location.workModel ? t(`jobCard.workModel.${cardV2.location.workModel}`) : null;
  const levelLabel = cardV2.level ? t(`jobCard.level.${cardV2.level}`) : null;
  const employmentLabel = formatEmploymentKind(cardV2.employment, t);
  const formattedLocation = formatJobLocation(cardV2.location.label, locale);
  const locationLabel = cardV2.location.count
    ? t('jobCard.locationsCount', { count: cardV2.location.count })
    : formattedLocation
      ? `${formattedLocation}${cardV2.location.extra > 0 ? ` +${cardV2.location.extra}` : ''}`
      : null;
  // SSR renders the absolute date so hydration is deterministic; the relative
  // label takes over once the minute ticker has a clock value.
  const postedLabel = deadlineNow ? formatRelativeTime(job.posted_at, locale, deadlineNow) : postedAtLabel;

  const deadlineValue = job.valid_through || job.application_deadline;
  const deadlineLabel = formatDeadline(deadlineValue, job.deadline_time_zone);
  const deadlineRemaining = formatDeadlineRemaining(deadlineValue, deadlineNow, t);
  const experienceRequirement = formatExperienceRequirement(job, t);
  const skills = readSkillSignals(job.requirements_structured, 8);
  const companyIndustry = readIndustry(
    job.company_profile?.industry ?? job.company_info?.industry ?? null,
    4,
  );

  // `jobs.overview` is empty for essentially every feed row, so the page would
  // open with no summary. Fall back to the employer's own opening paragraph:
  // quoted verbatim and labelled as a quote, never paraphrased.
  const curatedOverview = job.overview?.trim() || null;
  const overviewText = curatedOverview ?? readOverview(job.description);
  const overviewIsQuote = !curatedOverview && Boolean(overviewText);

  // Structured facts the parser already extracted (degree, field). Section item
  // counts stay out of the UI — they read as internal metrics, not as answers.
  const education = readEducation(job.requirements_structured);
  const degreeLabel = education.level ? t(`jobDetail.degree.${education.level}`) : null;
  const glanceFacts = [
    degreeLabel ? { label: t('jobDetail.education'), value: degreeLabel } : null,
    education.field ? { label: t('jobDetail.major'), value: education.field } : null,
  ].filter((fact): fact is GlanceFact => fact !== null);
  const hasAnyBody = Boolean(
    overviewText ||
    job.description ||
    hasStructuredSections ||
    experienceRequirement ||
    job.responsibilities ||
    job.requirements ||
    job.nice_to_have,
  );
  const facts = [salaryLabel, locationLabel, workModelLabel, levelLabel, employmentLabel]
    .filter((value): value is string => Boolean(value));

  const sectionTitle: Record<RequirementSectionKey, string> = {
    responsibilities: t('jobDetail.responsibilities'),
    requirements: t('jobDetail.requirements'),
    preferred: t('jobDetail.niceToHave'),
    physical: t('jobDetail.physicalRequirements'),
    benefits: t('jobDetail.benefits'),
  };

  return (
    <div className="light-scope min-h-screen bg-[#faf7f2] dark:bg-zinc-950">
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
        <PageBackButton fallbackHref="/jobs" label={t('jobDetail.backToJobs')} className="mb-4" />

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          <JobPaper>
            <DetailTabs
              items={[
                { label: t('jobDetail.overview'), active: true },
                ...(job.company
                  ? [{ label: t('jobDetail.companyTab'), href: `/jobs?company=${encodeURIComponent(job.company)}` }]
                  : []),
              ]}
              actions={
                <>
                  {job.job_url && (
                    <a
                      href={`/api/jobs/${job.id}/open`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hidden text-[13.5px] font-semibold text-[#3b3f46] hover:underline sm:inline dark:text-zinc-300"
                    >
                      {t('jobDetail.applyOnEmployerSite')}
                    </a>
                  )}
                  <Button
                    className="h-10 rounded-full bg-[#12100e] px-5 text-[12.5px] font-extrabold uppercase tracking-[0.06em] text-white hover:bg-[#241f1a] dark:bg-white dark:text-zinc-950"
                    onClick={handleAutoApply}
                    disabled={applying}
                  >
                    {applying ? (
                      <>
                        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                        {t('jobDetail.opening')}
                      </>
                    ) : (
                      <>{applied ? t('jobDetail.autoApplyAgain') : t('jobDetail.autoApply')}</>
                    )}
                  </Button>
                </>
              }
            />

            <JobDetailHeader
              title={job.title}
              company={job.company}
              logoUrl={job.logo_url}
              fallbackLogoUrl={job.logo_fallback_url}
              postedLabel={postedLabel}
              facts={facts}
              sponsorship={cardV2.sponsorship}
              badges={
                <>
                  {isNew && (
                    <span className="rounded-full bg-[#f8e9e2] px-2.5 py-[4px] text-[11px] font-bold text-[#4a2318]">
                      {t('jobDetail.new')}
                    </span>
                  )}
                  {isHot && (
                    <span className="rounded-full border border-[#efe7dc] px-2.5 py-[4px] text-[11px] font-semibold text-[#6f675c]">
                      {t('jobDetail.hot')}
                    </span>
                  )}
                </>
              }
            />

            {job.display_status === 'stale' && (
              <div className="mx-5 mb-3 rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2.5 text-[12.5px] text-amber-800 sm:mx-7 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                {locale === 'en'
                  ? 'This posting has not been refreshed recently. It may no longer be open; confirm on the official site before applying.'
                  : '该岗位近期未刷新，可能已停止招聘；申请前请以官方页面为准。'}
              </div>
            )}

            <div className="mx-5 border-t border-[#efe7dc] sm:mx-7 dark:border-white/10" />

            {/* -------------------------------------------------- posting body */}
            <div>
              <div>
                {overviewText && (
                  <DetailSection
                    title={t('jobDetail.overview')}
                    action={
                      overviewIsQuote ? (
                        <span className="text-[10.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground/70">
                          {t('jobDetail.overviewFromJd')}
                        </span>
                      ) : (
                        <AiSummaryNote />
                      )
                    }
                  >
                    <p className="text-[13.5px] leading-relaxed text-muted-foreground">{overviewText}</p>
                  </DetailSection>
                )}

                {glanceFacts.length > 0 && (
                  <DetailSection title={t('jobDetail.atAGlance')}>
                    <FactGrid facts={glanceFacts} />
                  </DetailSection>
                )}

                {experienceRequirement && (
                  <DetailSection title={t('jobDetail.experienceRequirement')}>
                    <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-muted-foreground">
                      {experienceRequirement}
                    </p>
                  </DetailSection>
                )}

                {hasStructuredSections ? (
                  <>
                    {skills.length > 0 && (
                      <DetailSection title={t('jobDetail.facetSkills')}>
                        <SkillChips skills={skills} />
                      </DetailSection>
                    )}
                    {structuredSections.map((section) => (
                      <DetailSection
                        key={section.key}
                        title={sectionTitle[section.key]}
                        subtitle={`${section.items.length}`}
                      >
                        <DetailList
                          items={section.items}
                          variant={section.key === 'requirements' ? 'check' : 'dot'}
                        />
                      </DetailSection>
                    ))}
                  </>
                ) : (
                  <>
                    {job.responsibilities && (
                      <DetailSection title={t('jobDetail.responsibilities')}>
                        <DetailList
                          items={job.responsibilities.split('|').filter((item: string) => item.trim())}
                        />
                      </DetailSection>
                    )}
                    {job.requirements && (
                      <DetailSection title={t('jobDetail.requirements')}>
                        <DetailList
                          items={job.requirements.split('|').filter((item: string) => item.trim())}
                          variant="check"
                        />
                      </DetailSection>
                    )}
                    {job.nice_to_have && (
                      <DetailSection title={t('jobDetail.niceToHave')}>
                        <DetailList
                          items={job.nice_to_have.split('|').filter((item: string) => item.trim())}
                        />
                      </DetailSection>
                    )}
                  </>
                )}

                {!job.overview && job.description && (
                  <DetailSection title={t('jobDetail.description')}>
                    <div className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-muted-foreground">
                      {job.description}
                    </div>
                  </DetailSection>
                )}

                {!hasAnyBody && (
                  <DetailSection title={t('jobDetail.description')}>
                    <p className="text-[13.5px] leading-relaxed text-muted-foreground">
                      {t('jobDetail.noDescription')}
                    </p>
                    {job.job_url && (
                      <a
                        href={job.job_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-3 inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted/60"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t('jobDetail.viewOfficialDetails')}
                      </a>
                    )}
                  </DetailSection>
                )}

                {!job.description && job.company.toLocaleLowerCase() === 'citadel' && job.job_url && (
                  <DetailSection title={t('jobDetail.description')}>
                    <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900/60 dark:bg-amber-950/20">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                        <p className="text-[12.5px] text-amber-900 dark:text-amber-200">
                          {t('jobDetail.officialSourceUnavailable')}
                        </p>
                      </div>
                      <a
                        href={job.job_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-[12.5px] font-medium text-amber-950 transition-colors hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-900/50"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t('jobDetail.viewOfficialDetails')}
                      </a>
                    </div>
                  </DetailSection>
                )}
              </div>
            </div>

            {/* -------------------------------------------------- AI match */}
            <div>
              <div>
                <DetailSection title={t('jobDetail.scoreTitle')}>
                  <p className="mb-4 text-[12.5px] leading-relaxed text-muted-foreground">
                    {t('jobDetail.scoreDescription')}
                  </p>

                  {resumes.length === 0 ? (
                    <ResumeAvailabilityHint
                      status={availability.status}
                      loading={resumesLoading}
                      error={resumesError ? t('resume.listLoadFailed') : ''}
                      onRetry={() => void reloadResumes(true)}
                    />
                  ) : (
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                      <div className="min-w-0 flex-1">
                        <label htmlFor="job-score-resume" className="mb-1.5 block text-[11.5px] font-medium text-muted-foreground">
                          {t('jobDetail.selectConfirmedResume')}
                        </label>
                        <Select value={selectedResumeId} onValueChange={(value) => { setSelectedResumeId(value); writeActiveResumeId(Number(value)); }}>
                          <SelectTrigger id="job-score-resume" className="h-10 w-full rounded-xl border-border">
                            <SelectValue placeholder={t('jobDetail.selectResumePlaceholder')} />
                          </SelectTrigger>
                          <SelectContent>
                            {resumes.map((resume) => (
                              <SelectItem key={resume.id} value={String(resume.id)}>
                                {resume.file_name}
                                {resume.user_info?.name ? ` · ${resume.user_info.name}` : ''}
                                {resume.profile_version ? ` · v${resume.profile_version}` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Button
                        type="button"
                        onClick={handleScore}
                        disabled={!selectedResumeId || matchLoading}
                        className="h-10 rounded-xl bg-zinc-900 px-5 text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
                      >
                        {matchLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
                        {actionLabel(match ? t('jobDetail.rerate') : t('jobDetail.generateScore'), 'ai_match', t('credits.unit'))}
                      </Button>
                    </div>
                  )}

                  {matchError && (
                    <div className="mt-4 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2.5 text-[12.5px] text-foreground dark:bg-primary/15">
                      {matchError}
                    </div>
                  )}

                  {match && (
                    <div className="mt-5 space-y-5 border-t border-border pt-5">
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                        <div className="flex items-end gap-2">
                          <span className="text-5xl font-semibold tracking-tight tabular-nums text-foreground">
                            {match.match_score}
                          </span>
                          <span className="pb-1 text-[12px] text-muted-foreground">{t('jobDetail.matchPoints')}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] leading-relaxed text-muted-foreground">{match.match_reason}</p>
                          <p className="mt-1 text-[11.5px] text-muted-foreground/80">
                            {t('jobDetail.scoreSnapshot', { version: match.resume_profile_version })}
                          </p>
                        </div>
                      </div>

                      <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
                        {scoreBreakdownLabels.map(({ key, label }) => {
                          const value = Math.max(0, Math.min(100, Number(match.score_breakdown?.[key] ?? 0)));
                          return (
                            <div key={key}>
                              <div className="mb-1 flex items-center justify-between text-[11.5px] text-muted-foreground">
                                <span>{t(label)}</span>
                                <span className="font-medium tabular-nums text-foreground/85">{value}</span>
                              </div>
                              <Progress value={value} className="h-1.5" />
                            </div>
                          );
                        })}
                      </div>

                      {(match.evidence.length > 0 || match.key_gaps.length > 0) && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          {match.evidence.length > 0 && (
                            <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
                              <h3 className="mb-1.5 text-[12.5px] font-medium text-emerald-900 dark:text-emerald-200">{t('jobDetail.evidence')}</h3>
                              <ul className="list-disc space-y-1 pl-4 text-[11.5px] text-emerald-800 dark:text-emerald-300">
                                {match.evidence.map((item) => <li key={item}>{item}</li>)}
                              </ul>
                            </div>
                          )}
                          {match.key_gaps.length > 0 && (
                            <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 dark:bg-primary/15">
                              <h3 className="mb-1.5 text-[12.5px] font-medium text-foreground">{t('jobDetail.gaps')}</h3>
                              <ul className="list-disc space-y-1 pl-4 text-[11.5px] text-foreground/80">
                                {match.key_gaps.map((item) => <li key={item}>{item}</li>)}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}

                      {match.suggestions && (
                        <div className="rounded-xl border border-border bg-muted/40 p-3">
                          <h3 className="mb-1.5 text-[12.5px] font-medium text-foreground">{t('jobDetail.suggestions')}</h3>
                          <p className="text-[12.5px] leading-relaxed text-muted-foreground">{match.suggestions}</p>
                        </div>
                      )}

                      <Button asChild variant="outline" className="h-10 rounded-xl border-border">
                        <Link href={`/optimize?resumeId=${match.resume_id}&jobId=${job.id}&company=${encodeURIComponent(job.company)}&position=${encodeURIComponent(job.title)}&region=${encodeURIComponent(job.region || '')}&suggestions=${encodeURIComponent(match.suggestions || '')}`}>
                          <Sparkles className="mr-2 h-4 w-4" />
                          {t('jobDetail.optimizeForJob')}
                        </Link>
                      </Button>
                    </div>
                  )}
                </DetailSection>
              </div>
            </div>

            {/* -------------------------------------------------- similar jobs */}
            {relatedJobs.length > 0 && (
              <div className="px-5 py-5 sm:px-7">
                <h2 className="text-[21px] font-extrabold tracking-[-0.02em] text-[#12100e] sm:text-[22px] dark:text-white">
                  {t('jobDetail.relatedJobs')}
                </h2>
                <div className="mt-2">
                  <SimilarJobsPanel
                    jobs={relatedJobs.map((related) => ({
                      id: related.id,
                      title: related.title,
                      location: formatJobLocation(parseJobLocations(related.region)[0] ?? related.region, locale),
                    }))}
                  />
                </div>
              </div>
            )}

            <div className="mx-5 flex flex-wrap items-center justify-between gap-2 border-t border-[#efe7dc] py-4 text-[11.5px] text-[#6f675c] sm:mx-7 dark:border-white/10 dark:text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3 w-3" />
                {t('jobDetail.posted')} {postedAtLabel ?? '—'}
                {postedDays != null && (
                  <span className="text-[#8b8378]">
                    · {postedDays === 0 ? t('jobDetail.today') : t('jobDetail.daysAgo', { days: postedDays })}
                  </span>
                )}
              </span>
              <a
                href={`/jobs?company=${encodeURIComponent(job.company)}`}
                className="inline-flex items-center gap-1 hover:text-[#12100e] dark:hover:text-white"
              >
                <Briefcase className="h-3 w-3" />
                {t('jobDetail.moreCompanyJobs', { company: job.company })}
              </a>
            </div>
          </JobPaper>

          {/* ------------------------------------------------------------ rail */}
          <aside className="space-y-4 lg:sticky lg:top-5 lg:self-start">
            <RailCard title={t('jobDetail.autoApply')} badge={<FreeBadge />}>
              <Button
                className="h-11 w-full rounded-[10px] bg-[#12100e] text-[14px] font-bold text-white hover:bg-[#241f1a] dark:bg-white dark:text-zinc-950"
                onClick={handleAutoApply}
                disabled={applying}
              >
                {applying ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t('jobDetail.opening')}
                  </>
                ) : (
                  <>
                    <Zap className="mr-2 h-4 w-4" />
                    {applied ? t('jobDetail.autoApplyAgain') : t('jobDetail.autoApply')}
                  </>
                )}
              </Button>
              <div className="mt-2 flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleFavorite}
                  disabled={favoriteLoading}
                  aria-pressed={isFavorite}
                  className="h-10 flex-1 rounded-[10px] border-[#efe7dc] text-[13px] font-semibold text-[#3b3f46]"
                >
                  {favoriteLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <Heart className={`mr-1.5 h-3.5 w-3.5 ${isFavorite ? 'fill-current text-[#c46a4a]' : ''}`} />
                      {isFavorite ? t('jobDetail.unfavorite') : t('jobDetail.favorite')}
                    </>
                  )}
                </Button>
                {job.job_url && (
                  <Button variant="outline" asChild className="h-10 flex-1 rounded-[10px] border-[#efe7dc] text-[13px] font-semibold text-[#3b3f46]">
                    <a href={`/api/jobs/${job.id}/open`} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      {t('jobDetail.originalLink')}
                    </a>
                  </Button>
                )}
              </div>

              {job.salary_benchmark && !salaryLabel && (
                <div className="mt-3">
                  <SalaryBenchmarkNote benchmark={job.salary_benchmark} />
                </div>
              )}

              {(deadlineLabel || deadlineRemaining) && (
                <p className="mt-3 flex items-center gap-1.5 border-t border-[#f4eee5] pt-3 text-[12.5px] text-[#6f675c] dark:border-white/10 dark:text-zinc-400">
                  <Calendar className="h-3.5 w-3.5" />
                  {t('jobs.deadlineLabel')}：{deadlineLabel ?? '—'}
                  {deadlineRemaining && <span className="font-semibold text-[#b4451f]">· {deadlineRemaining}</span>}
                </p>
              )}

              <div className="mt-3 border-t border-[#f4eee5] pt-3 dark:border-white/10">
                <AutoApplyAssistant
                  context={{
                    jobId: Number(params.id),
                    company: job.company,
                    title: job.title,
                    jobUrl: job.job_url,
                    resumeId: selectedResumeId ? Number(selectedResumeId) : undefined,
                  }}
                />
              </div>
            </RailCard>

            {/* Employer. Profile facts come from the company's own site
                (`companies` 表，阶段 D)：一句话、总部、行业、规模都带
                profile_source_url 可复核；抽不到就显示「未提供」而不是猜。
                `company_config` 仍是空表，company_info 只做旧数据的兜底。 */}
            {(job.company_profile || job.company_info || job.company) && (
              <RailCard>
                <CompanyPanel
                  name={job.company_info?.company_name || job.company}
                  logoUrl={job.logo_url}
                  fallbackLogoUrl={job.logo_fallback_url}
                  oneLiner={job.company_profile?.description ?? job.company_info?.short_desc ?? null}
                  headquarters={job.company_profile?.hq_country ?? job.company_info?.headquarters ?? null}
                  industry={companyIndustry}
                  employeeRange={job.company_profile?.size_band ?? null}
                  website={job.company_profile?.domain ? `https://${job.company_profile.domain}` : null}
                  careersHref={job.company_info?.careers_page ?? null}
                  openRoles={companyOpenRoles}
                  jobsHref={job.company ? `/jobs?company=${encodeURIComponent(job.company)}` : null}
                />
              </RailCard>
            )}

            <RailCard title={t('jobDetail.sponsorshipTitle')}>
              <SponsorshipPanel
                kind={cardV2.sponsorship.kind}
                basis={cardV2.sponsorship.basis}
                companyName={job.company}
              />
            </RailCard>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function JobDetailView({
  initialJob = null,
  initialRelatedJobs = [],
  initialCompanyOpenRoles = null,
}: {
  initialJob?: Record<string, unknown> | null;
  initialRelatedJobs?: RelatedJob[];
  initialCompanyOpenRoles?: number | null;
}) {
  // 决策 D2（12-07）：公开详情页开关打开时不套登录门禁；
  // 投递/收藏等动作仍然各自要求登录。
  const content = (
    <JobDetailContent
      initialJob={initialJob}
      initialRelatedJobs={initialRelatedJobs}
      initialCompanyOpenRoles={initialCompanyOpenRoles}
    />
  );
  if (isPublicJobDetailEnabled()) return content;
  return <AuthGuard>{content}</AuthGuard>;
}
