'use client';

/**
 * Job surfaces, built to the benchmark's information architecture:
 *
 *   tabs → identity block → fact grid → summary → taxonomy chips →
 *   sectioned long copy → right rail of decision cards
 *
 * The structure is deliberately conventional (it is what people already know
 * from Jobright), while the material is Liorvix: warm paper canvas, near-black
 * ink, one terracotta accent, and Outfit only for the display line and money.
 */

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronDown, Globe, MapPin, ShieldCheck, Sparkles } from 'lucide-react';

import { EmployerMark } from '@/components/employer-mark';
import { useLanguage } from '@/lib/language-context';
import type { SponsorBasis, SponsorKind } from '@/lib/job-card-v2';
import type { SalaryBenchmark } from '@/lib/salary-benchmark';
import { cn } from '@/lib/utils';

export const PAPER = 'rounded-[20px] border border-[#efe7dc] bg-white dark:border-white/10 dark:bg-white/[0.04]';
export const PAPER_SHADOW = 'shadow-[0_1px_2px_rgba(36,26,16,0.05),0_20px_44px_-38px_rgba(36,26,16,0.55)]';
const MUTED = 'text-[#6f675c] dark:text-zinc-400';
const HAIRLINE = 'border-[#efe7dc] dark:border-white/10';

/* ------------------------------------------------------------------ paper */

/** The white document column: tabs on top, everything else stacked inside. */
export function JobPaper({ children, className }: { children: ReactNode; className?: string }) {
  return <article className={cn('overflow-hidden', PAPER, PAPER_SHADOW, className)}>{children}</article>;
}

/**
 * The tab strip that also carries the page's primary action, so applying never
 * requires scrolling back up.
 */
export function DetailTabs({
  items,
  actions,
}: {
  items: Array<{ label: string; href?: string; active?: boolean }>;
  actions?: ReactNode;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3 border-b px-5 sm:px-7', HAIRLINE)}>
      <nav className="-mb-px flex items-center gap-6">
        {items.map((item) =>
          item.href ? (
            <Link
              key={item.label}
              href={item.href}
              className={cn(
                'py-4 text-[14px] font-semibold transition-colors',
                MUTED,
                'hover:text-[#12100e] dark:hover:text-white',
              )}
            >
              {item.label}
            </Link>
          ) : (
            <span
              key={item.label}
              aria-current={item.active ? 'page' : undefined}
              className={cn(
                'border-b-[2.5px] py-4 text-[14px] font-semibold',
                item.active
                  ? 'border-[#12100e] text-[#12100e] dark:border-white dark:text-white'
                  : 'border-transparent ' + MUTED,
              )}
            >
              {item.label}
            </span>
          ),
        )}
      </nav>
      {actions && <div className="flex items-center gap-3 py-3">{actions}</div>}
    </div>
  );
}

/* ----------------------------------------------------------------- header */

export interface JobDetailHeaderProps {
  title: string;
  company: string;
  logoUrl?: string | null;
  fallbackLogoUrl?: string | null;
  postedLabel?: string | null;
  /** Plain lines, two-up: location, employment, work model, level, years … */
  facts: string[];
  sponsorship: { kind: SponsorKind; basis: SponsorBasis };
  /** Taxonomy and employer chips. */
  tags?: string[];
  /** Secondary highlighted chips (sponsorship, funding …). */
  highlights?: ReactNode;
  summary?: ReactNode;
  badges?: ReactNode;
}

export function JobDetailHeader({
  title,
  company,
  logoUrl,
  fallbackLogoUrl,
  postedLabel,
  facts,
  sponsorship,
  tags,
  highlights,
  summary,
  badges,
}: JobDetailHeaderProps) {
  const { t } = useLanguage();
  const sponsorHint = sponsorship.kind === 'likely' ? t('jobCard.sponsor.likelyHint') : undefined;

  return (
    <header className="px-5 pb-6 pt-6 sm:px-7">
      <div className="flex items-center gap-3">
        <EmployerMark company={company} logoUrl={logoUrl} fallbackUrl={fallbackLogoUrl} size="md" priority />
        <div className="min-w-0">
          <p className="truncate text-[14.5px] font-bold tracking-[-0.01em] text-[#12100e] dark:text-white">{company}</p>
          {postedLabel && <p className={cn('mt-0.5 text-[13px]', MUTED)}>{postedLabel}</p>}
        </div>
      </div>

      <h1 className="mt-4 text-[24px] font-extrabold leading-[1.22] tracking-[-0.024em] text-[#12100e] sm:text-[27px] dark:text-white">
        {title}
      </h1>

      {facts.length > 0 && (
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-[14px] leading-6 text-[#22252a] sm:gap-x-10 sm:text-[14.5px] dark:text-zinc-200">
          {facts.map((fact, index) => (
            <dd
              key={`${fact}-${index}`}
              className={cn('truncate', index === 0 && 'font-semibold text-[#12100e] dark:text-white')}
              title={fact}
            >
              {fact}
            </dd>
          ))}
        </dl>
      )}

      {sponsorship.kind !== 'unknown' && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span
            title={sponsorHint}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-[5px] text-[12.5px] font-semibold',
              sponsorship.kind === 'no'
                ? 'bg-[#f2f1ef] text-[#6f675c] dark:bg-white/10 dark:text-zinc-300'
                : 'bg-[#f8e9e2] text-[#4a2318] dark:bg-[#c46a4a]/20 dark:text-[#f0c7b8]',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                sponsorship.kind === 'no' ? 'bg-[#a39b8f]' : 'bg-[#c46a4a]',
              )}
            />
            {t(`jobCard.sponsor.${sponsorship.kind}`)}
          </span>
          {highlights}
        </div>
      )}

      {summary && <div className="mt-5 text-[15.5px] leading-[1.62] text-[#1b1d21] dark:text-zinc-200">{summary}</div>}

      {tags && tags.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {tags.map((tag) => (
            <span
              key={tag}
              className="rounded-[8px] bg-[#f2f1ee] px-2.5 py-[6px] text-[13px] font-semibold text-[#2a2d33] dark:bg-white/10 dark:text-zinc-200"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {badges && <div className="mt-4 flex flex-wrap items-center gap-2">{badges}</div>}
    </header>
  );
}

/* ---------------------------------------------------------------- sections */

export function DetailSection({
  title,
  subtitle,
  action,
  children,
  className,
}: {
  title: string;
  subtitle?: string | null;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('px-5 py-1 sm:px-7', className)}>
      <div className="flex items-baseline justify-between gap-4 pt-6">
        <h2 className="text-[21px] font-extrabold tracking-[-0.02em] text-[#12100e] sm:text-[22px] dark:text-white">
          {title}
          {subtitle ? <span className={cn('ml-2 text-[14px] font-semibold', MUTED)}>{subtitle}</span> : null}
        </h2>
        {action}
      </div>
      <div className="pb-5 pt-2">{children}</div>
    </section>
  );
}

export function DetailList({
  items,
  initial = 8,
  variant = 'dot',
}: {
  items: string[];
  initial?: number;
  variant?: 'dot' | 'check';
}) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const collapsible = items.length > initial;
  const visible = collapsible && !expanded ? items.slice(0, initial) : items;

  return (
    <div>
      <ul className="space-y-3">
        {visible.map((item, index) => (
          <li key={`${index}-${item.slice(0, 24)}`} className="flex items-start gap-3">
            <span
              aria-hidden
              className={cn(
                'mt-[9px] h-[5px] w-[5px] shrink-0 rounded-full',
                variant === 'check' ? 'bg-[#cfc6b8] dark:bg-zinc-600' : 'bg-[#b9bdc4]',
              )}
            />
            <span className="text-[15px] leading-[1.62] text-[#22252a] dark:text-zinc-300">{item}</span>
          </li>
        ))}
      </ul>
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className={cn(
            'mt-4 inline-flex items-center gap-1 text-[13px] font-semibold transition-colors hover:text-[#12100e] dark:hover:text-white',
            MUTED,
          )}
        >
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')} />
          {expanded ? t('jobDetail.collapse') : t('jobDetail.viewAllRequirements', { count: items.length })}
        </button>
      )}
    </div>
  );
}

export function SkillChips({ skills }: { skills: Array<{ name: string; must: boolean }> }) {
  const { t } = useLanguage();
  if (skills.length === 0) return null;
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      {skills.map((skill) => (
        <span
          key={skill.name}
          title={skill.must ? t('jobDetail.requirements') : t('jobDetail.niceToHave')}
          className={cn(
            'rounded-[8px] px-2.5 py-[6px] text-[13px] font-semibold',
            skill.must
              ? 'bg-[#12100e] text-white dark:bg-white dark:text-zinc-950'
              : 'bg-[#f2f1ee] text-[#2a2d33] dark:bg-white/10 dark:text-zinc-200',
          )}
        >
          {skill.name}
        </span>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------- at a glance */

export interface GlanceFact {
  label: string;
  value: string;
}

export function FactGrid({ facts }: { facts: GlanceFact[] }) {
  const visible = facts.filter((fact) => fact.value.trim().length > 0);
  if (visible.length === 0) return null;
  return (
    <dl className="grid gap-x-10 gap-y-4 sm:grid-cols-2">
      {visible.map((fact) => (
        <div key={fact.label} className="flex items-baseline justify-between gap-4 border-b border-[#f4eee5] pb-3 dark:border-white/10">
          <dt className={cn('shrink-0 text-[13.5px]', MUTED)}>{fact.label}</dt>
          <dd className="truncate text-right text-[14px] font-semibold text-[#12100e] dark:text-white" title={fact.value}>
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------- rail cards */

/** A decision card in the right rail: title, optional badge, body, actions. */
export function RailCard({
  title,
  badge,
  hint,
  children,
  className,
}: {
  title?: string;
  badge?: ReactNode;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(PAPER, PAPER_SHADOW, 'p-5', className)}>
      {(title || badge) && (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h3 className="text-[16.5px] font-extrabold tracking-[-0.015em] text-[#12100e] dark:text-white">{title}</h3>
            )}
            {hint && <p className={cn('mt-1 text-[13px] leading-snug', MUTED)}>{hint}</p>}
          </div>
          {badge}
        </div>
      )}
      {children}
    </div>
  );
}

export function FreeBadge() {
  return (
    <span className="shrink-0 rounded-[6px] bg-[#f8e9e2] px-2 py-[3px] text-[11px] font-extrabold tracking-[0.04em] text-[#4a2318] dark:bg-[#c46a4a]/20 dark:text-[#f0c7b8]">
      FREE
    </span>
  );
}

/* ---------------------------------------------------------------- company */

export interface CompanyPanelProps {
  name: string;
  logoUrl?: string | null;
  fallbackLogoUrl?: string | null;
  oneLiner?: string | null;
  headquarters?: string | null;
  industry?: string[];
  employeeRange?: string | null;
  fundingStage?: string | null;
  website?: string | null;
  careersHref?: string | null;
  openRoles?: number | null;
  jobsHref?: string | null;
}

export function CompanyPanel({
  name,
  logoUrl,
  fallbackLogoUrl,
  oneLiner,
  headquarters,
  industry,
  employeeRange,
  fundingStage,
  website,
  careersHref,
  openRoles,
  jobsHref,
}: CompanyPanelProps) {
  const { t } = useLanguage();
  const rows: Array<{ label: string; value: string }> = [];
  if (headquarters) rows.push({ label: t('jobDetail.headquarters'), value: headquarters });
  if (industry && industry.length > 0) rows.push({ label: t('jobDetail.industry'), value: industry.join(' · ') });
  if (employeeRange) rows.push({ label: t('jobDetail.companySize'), value: employeeRange });
  if (fundingStage) rows.push({ label: t('jobDetail.fundingStage'), value: fundingStage });

  return (
    <div>
      <div className="flex items-center gap-3">
        <EmployerMark company={name} logoUrl={logoUrl} fallbackUrl={fallbackLogoUrl} size="sm" />
        <div className="min-w-0">
          <p className="truncate text-[15px] font-bold tracking-[-0.01em] text-[#12100e] dark:text-white">{name}</p>
          {website && (
            <a
              href={website}
              target="_blank"
              rel="noopener noreferrer"
              className={cn('inline-flex items-center gap-1 text-[12.5px] hover:underline', MUTED)}
            >
              <Globe className="h-3 w-3" />
              {website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
            </a>
          )}
        </div>
      </div>

      {oneLiner && <p className={cn('mt-3 text-[13.5px] leading-relaxed', MUTED)}>{oneLiner}</p>}

      {rows.length > 0 && (
        <dl className="mt-4 border-t border-[#f4eee5] dark:border-white/10">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex items-baseline justify-between gap-4 border-b border-[#f4eee5] py-2.5 text-[13.5px] last:border-b-0 dark:border-white/10"
            >
              <dt className={cn('shrink-0', MUTED)}>{row.label}</dt>
              <dd className="truncate text-right font-semibold text-[#12100e] dark:text-white">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {typeof openRoles === 'number' && openRoles > 0 && (
        <p className={cn('mt-3 text-[13px]', MUTED)}>{t('jobDetail.companyOpenRoles', { count: openRoles })}</p>
      )}

      {(jobsHref || careersHref) && (
        <div className="mt-4 space-y-2">
          {jobsHref && (
            <Link
              href={jobsHref}
              className="flex h-11 items-center justify-center rounded-[10px] bg-[#12100e] px-4 text-[14px] font-bold text-white transition-colors hover:bg-[#241f1a] dark:bg-white dark:text-zinc-950"
            >
              {t('jobDetail.moreCompanyJobs', { company: name })}
            </Link>
          )}
          {careersHref && (
            <a
              href={careersHref}
              target="_blank"
              rel="noopener noreferrer"
              className={cn('flex items-center justify-center gap-1 text-[12.5px] font-semibold hover:underline', MUTED)}
            >
              {t('jobDetail.allCompanyJobs')}
              <ArrowUpRight className="h-3 w-3" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------- sponsorship */

export function SponsorshipPanel({
  kind,
  basis,
  companyName,
}: {
  kind: SponsorKind;
  basis: SponsorBasis;
  companyName: string;
}) {
  const { t } = useLanguage();
  return (
    <div>
      <div className="flex items-center gap-2">
        <ShieldCheck className={cn('h-4 w-4', kind === 'no' ? 'text-[#a39b8f]' : 'text-[#c46a4a]')} />
        <p className="text-[15px] font-bold text-[#12100e] dark:text-white">
          {kind === 'unknown' ? t('jobCard.sponsor.unknown') : t(`jobCard.sponsor.${kind}`)}
        </p>
      </div>
      {basis && kind !== 'unknown' && (
        <p className={cn('mt-1.5 text-[12.5px]', MUTED)}>
          {t('jobDetail.sponsorshipBasis')} ·{' '}
          {basis === 'jd' ? t('jobDetail.sponsorshipBasisJd') : t('jobDetail.sponsorshipBasisHistory')}
        </p>
      )}
      <p className={cn('mt-2 text-[11.5px] leading-relaxed', MUTED)}>
        {companyName} · {t('jobDetail.sponsorshipDisclaimer')}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ misc */

export function FactBadge({ children }: { children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold', HAIRLINE, MUTED)}>
      {children}
    </span>
  );
}

/**
 * Pay, when the posting publishes it. Rendered as the first fact of the header
 * by the routes; kept as a block for the sparse "no pay" state.
 */
export function SalarySummary({
  salaryLabel,
  employmentLabel,
  levelLabel,
  workModelLabel,
  locationLabel,
  children,
}: {
  salaryLabel: string | null;
  employmentLabel?: string | null;
  levelLabel?: string | null;
  workModelLabel?: string | null;
  locationLabel?: string | null;
  children?: ReactNode;
}) {
  const { t } = useLanguage();
  const meta = [locationLabel, workModelLabel, levelLabel, employmentLabel].filter(
    (value): value is string => Boolean(value),
  );

  return (
    <div>
      <p className={cn('text-[13px]', MUTED)}>{salaryLabel ? t('jobDetail.payLabel') : t('jobDetail.quickFacts')}</p>
      <p
        className={cn(
          'font-display mt-1 tabular-nums',
          salaryLabel
            ? 'text-[24px] font-bold leading-tight tracking-[-0.02em] text-[#12100e] dark:text-white'
            : 'text-[14.5px] font-semibold text-[#6f675c] dark:text-zinc-400',
        )}
      >
        {salaryLabel ?? t('jobCard.salaryNotListed')}
      </p>
      {meta.length > 0 && <p className={cn('mt-2 text-[13px] leading-relaxed', MUTED)}>{meta.join(' · ')}</p>}
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** A peer statistic, never this posting's pay. Carries its sample size. */
export function SalaryBenchmarkNote({ benchmark }: { benchmark: SalaryBenchmark }) {
  const { t, locale } = useLanguage();
  const numberLocale = locale === 'zh-TW' ? 'zh-TW' : locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const money = (value: number) =>
    new Intl.NumberFormat(numberLocale, {
      style: 'currency',
      currency: benchmark.currency,
      maximumFractionDigits: 0,
    }).format(value);

  return (
    <div className="rounded-[10px] border border-[#efe7dc] bg-[#fbf7f1] px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.06]">
      <p className={cn('text-[11px] font-bold uppercase tracking-[0.1em]', MUTED)}>
        {t('jobDetail.salaryBenchmarkTitle', { count: benchmark.sampleSize.toLocaleString(numberLocale) })}
      </p>
      <p className="mt-1 text-[13.5px] font-bold leading-snug tabular-nums text-[#12100e] dark:text-white">
        {t('jobDetail.salaryBenchmarkRange', {
          p25: money(benchmark.p25),
          p75: money(benchmark.p75),
          p50: money(benchmark.p50),
        })}
      </p>
      <p className={cn('mt-1 text-[11px] leading-relaxed', MUTED)}>{t('jobDetail.salaryBenchmarkNote')}</p>
    </div>
  );
}

export function SimilarJobsPanel({
  jobs,
  title,
}: {
  jobs: Array<{ id: number | string; title: string; location?: string | null; salary?: string | null }>;
  title?: string;
}) {
  const { t } = useLanguage();
  if (jobs.length === 0) return null;
  return (
    <div className="border-t border-[#f4eee5] first:border-t-0 dark:border-white/10">
      {jobs.map((job) => (
        <Link
          key={job.id}
          href={`/jobs/${job.id}`}
          className="group flex items-center justify-between gap-4 border-b border-[#f4eee5] py-3 last:border-b-0 dark:border-white/10"
        >
          <span className="min-w-0">
            <span className="block text-[14.5px] font-bold leading-snug tracking-[-0.01em] text-[#12100e] underline-offset-2 group-hover:underline dark:text-white">
              {job.title}
            </span>
            {job.location && (
              <span className={cn('mt-0.5 flex items-center gap-1 text-[12.5px]', MUTED)}>
                <MapPin className="h-3 w-3" />
                {job.location}
              </span>
            )}
          </span>
          {job.salary && <span className="shrink-0 text-[13.5px] font-extrabold tabular-nums text-[#12100e] dark:text-white">{job.salary}</span>}
        </Link>
      ))}
      <span className="sr-only">{title ?? t('jobDetail.similarJobs')}</span>
    </div>
  );
}

export function AiSummaryNote() {
  const { t } = useLanguage();
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-[6px] bg-[#f2f1ee] px-2 py-[3px] text-[11px] font-semibold', MUTED)}>
      <Sparkles className="h-2.5 w-2.5" />
      {t('jobDetail.summaryAi')}
    </span>
  );
}

/** Kept for callers that still wrap panels; same white material as RailCard. */
export function DetailPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('overflow-hidden', PAPER, PAPER_SHADOW, className)}>{children}</div>;
}
