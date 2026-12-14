'use client';

/**
 * Job card v2 — the refined posting card.
 *
 * The card answers, in the order a candidate asks them:
 *
 *   who is hiring (logo, company, freshness, sponsor signal)
 *   what is the job (title)
 *   how is it set up (location · work model · seniority · employment)
 *   what does the company do (one-liner)
 *   what kind of company is it (industry / size / funding)
 *
 * Layout follows the site's own language: a white rounded card on a light
 * canvas, the pay figure right-aligned as the second-strongest object on the
 * row, and the employer link kept separate from the card body so the refined
 * detail page always gets the click.
 */

import Link from 'next/link';
import { ArrowUpRight, Check, Heart, Loader2, Plus } from 'lucide-react';

import { EmployerMark } from '@/components/employer-mark';
import { formatEmploymentKind } from '@/lib/job-employment-kind';
import { formatJobLocation } from '@/lib/job-location';
import {
  formatRelativeTime,
  formatSalaryView,
  type JobCardV2Model,
  type SponsorKind,
} from '@/lib/job-card-v2';
import { useLanguage } from '@/lib/language-context';
import { cn } from '@/lib/utils';

const SPONSOR_TONE: Record<SponsorKind, string> = {
  explicit: 'bg-[#f8e9e2] text-[#4a2318] dark:bg-[#c46a4a]/20 dark:text-[#f0c7b8]',
  likely: 'bg-[#f8e9e2] text-[#4a2318] dark:bg-[#c46a4a]/20 dark:text-[#f0c7b8]',
  no: 'bg-[#f2f1ee] text-[#6f675c] dark:bg-white/10 dark:text-zinc-400',
  unknown: 'border border-[#e8e0d4] text-[#8b8378] dark:border-white/15 dark:text-zinc-500',
};

function Dot() {
  return <span aria-hidden className="text-zinc-300 dark:text-zinc-600">·</span>;
}

export interface JobCardV2Props {
  card: JobCardV2Model;
  isFavorite?: boolean;
  favoriteLoading?: boolean;
  adding?: boolean;
  added?: boolean;
  onFavorite?: () => void;
  onAdd?: () => void;
  /** First screenful: render eagerly so the list does not flash. */
  priority?: boolean;
}

export function JobCardV2({
  card,
  isFavorite = false,
  favoriteLoading = false,
  adding = false,
  added = false,
  onFavorite,
  onAdd,
  priority = false,
}: JobCardV2Props) {
  const { t, locale } = useLanguage();
  const salary = formatSalaryView(card.salary, locale);
  const posted = formatRelativeTime(card.postedAt, locale);
  const employment = formatEmploymentKind(card.employment, t);
  const workModel = card.location.workModel ? t(`jobCard.workModel.${card.location.workModel}`) : null;
  const level = card.level ? t(`jobCard.level.${card.level}`) : null;
  const formattedLocation = formatJobLocation(card.location.label, locale);
  const locationLabel = card.location.count
    ? t('jobCard.locationsCount', { count: card.location.count })
    : formattedLocation
      ? `${formattedLocation}${card.location.extra > 0 ? ` +${card.location.extra}` : ''}`
      : null;

  // Company chips are the richer signal, but most rows do not have them yet, so
  // fall back to the posting's own skills rather than showing an empty line.
  const companyChips = [
    ...card.company.industry.slice(0, 2),
    card.company.employeeRange,
    card.company.fundingStage,
  ].filter((value): value is string => Boolean(value));
  const skillChips = card.skills.slice(0, 3).map((skill) => skill.name);
  const chips = companyChips.length > 0 ? companyChips : skillChips;

  const sponsorHint = card.sponsorship.kind === 'likely' ? t('jobCard.sponsor.likelyHint') : undefined;

  return (
    <article
      className={cn(
        'group relative rounded-[18px] border border-[#efe7dc] bg-white p-4 transition-all duration-150',
        'hover:border-[#ddd2c1] hover:shadow-[0_1px_2px_rgba(36,26,16,0.05),0_18px_36px_-26px_rgba(36,26,16,0.5)]',
        'dark:border-white/10 dark:bg-white/[0.04] dark:hover:border-white/20',
        !card.isActive && 'opacity-55',
      )}
    >
      <div className="flex items-start gap-3.5">
        <EmployerMark
          company={card.company.name}
          logoUrl={card.company.logoUrl}
          fallbackUrl={card.company.logoFallbackUrl}
          size="md"
          priority={priority}
        />

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5 text-[12px] leading-tight">
            <span className="truncate font-semibold text-zinc-900 dark:text-white">{card.company.name}</span>
            {posted && (
              <>
                <Dot />
                <span className="shrink-0 whitespace-nowrap tabular-nums text-zinc-500 dark:text-zinc-400">{posted}</span>
              </>
            )}
            <span
              className={cn(
                'ml-0.5 shrink-0 rounded-full px-2 py-[3px] text-[10px] font-semibold leading-none',
                SPONSOR_TONE[card.sponsorship.kind],
              )}
              title={sponsorHint}
            >
              {t(`jobCard.sponsor.${card.sponsorship.kind}`)}
            </span>
          </div>

          <h3 className="mt-1.5 text-[16px] font-bold leading-snug tracking-[-0.015em] text-[#12100e] dark:text-white">
            <Link
              href={card.detailHref}
              className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:underline focus-visible:underline-offset-[3px]"
            >
              {card.title}
            </Link>
          </h3>

          <p className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] leading-tight text-zinc-500 dark:text-zinc-400">
            {locationLabel && <span className="truncate">{locationLabel}</span>}
            {workModel && <><Dot /><span className="shrink-0">{workModel}</span></>}
            {level && <><Dot /><span className="shrink-0">{level}</span></>}
            {employment && card.level !== 'intern' && <><Dot /><span className="shrink-0">{employment}</span></>}
          </p>

          {card.company.oneLiner && (
            <p className="mt-1.5 line-clamp-1 text-[12px] leading-tight text-zinc-500 dark:text-zinc-400">
              {card.company.oneLiner}
            </p>
          )}

          <span className="mt-1.5 block text-[13.5px] font-extrabold tabular-nums tracking-[-0.01em] text-zinc-950 sm:hidden dark:text-white">
            {salary ?? t('jobCard.salaryNotListed')}
          </span>

          {chips.length > 0 && (
            <div className="mt-2.5 flex min-w-0 items-center gap-1.5 overflow-hidden max-sm:flex-wrap max-sm:gap-y-1">
              {chips.map((chip) => (
                <span
                  key={chip}
                  className="shrink-0 whitespace-nowrap rounded-[7px] bg-[#f2f1ee] px-2 py-[4px] text-[11px] font-semibold leading-none text-[#4a4640] dark:bg-white/10 dark:text-zinc-300"
                >
                  {chip}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="hidden shrink-0 flex-col items-end gap-1.5 pl-2 sm:flex">
          <span
            className={cn(
              'whitespace-nowrap text-[14.5px] font-extrabold tabular-nums tracking-[-0.01em]',
              salary ? 'text-zinc-950 dark:text-white' : 'text-[12px] font-medium text-zinc-400 dark:text-zinc-500',
            )}
          >
            {salary ?? t('jobCard.salaryNotListed')}
          </span>

          <div className="flex items-center gap-0.5 opacity-100 transition-opacity duration-150 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
            {onFavorite && (
              <button
                type="button"
                onClick={onFavorite}
                disabled={favoriteLoading}
                aria-label={isFavorite ? t('jobDetail.unfavorite') : t('jobDetail.favorite')}
                className={cn(
                  'relative z-10 rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:hover:bg-white/10 dark:hover:text-white',
                  isFavorite && 'text-zinc-950 dark:text-white',
                )}
              >
                {favoriteLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Heart className={cn('h-3.5 w-3.5', isFavorite && 'fill-current')} />
                )}
              </button>
            )}
            {onAdd && card.isActive && (
              <button
                type="button"
                onClick={onAdd}
                disabled={adding || added}
                aria-label={added ? t('jobCard.addedToApply') : t('jobCard.addToApply')}
                className={cn(
                  'relative z-10 hidden rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-950 sm:inline-flex dark:hover:bg-white/10 dark:hover:text-white',
                  added && 'text-zinc-950 dark:text-white',
                )}
              >
                {adding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : added ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            {card.applyUrl && (
              <a
                href={card.applyUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('jobCard.openExternal')}
                title={t('jobCard.openExternal')}
                className="relative z-10 hidden h-7 w-7 items-center justify-center rounded-full bg-zinc-950 text-white transition-colors hover:bg-zinc-800 sm:flex dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

export function JobCardListV2({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('flex flex-col gap-2.5', className)}>{children}</div>;
}

export function JobCardSkeletonV2({ className }: { className?: string }) {
  return (
    <div
      className={cn('flex items-start gap-3.5 rounded-[20px] border border-zinc-200/80 bg-white p-4 dark:border-white/10 dark:bg-white/[0.04]', className)}
      aria-hidden
    >
      <div className="h-12 w-12 shrink-0 animate-pulse rounded-xl bg-zinc-100 dark:bg-white/10" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="h-3 w-32 animate-pulse rounded bg-zinc-100 dark:bg-white/10" />
        <div className="h-4 w-3/5 animate-pulse rounded bg-zinc-100 dark:bg-white/10" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-zinc-100 dark:bg-white/10" />
        <div className="h-3 w-2/5 animate-pulse rounded bg-zinc-100 dark:bg-white/10" />
      </div>
    </div>
  );
}

export default JobCardV2;
