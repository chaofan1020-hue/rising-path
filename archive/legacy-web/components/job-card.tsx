'use client';

/**
 * The job card row: the site's primary surface since 2026-12-02.
 *
 * Rows live inside one bordered panel separated by hairlines (see JobCardList),
 * so a page of postings reads as an editorial index rather than a stack of boxes.
 *
 * Colours come from the product's own theme tokens (`--card`, `--border`,
 * `--foreground`, `--muted`) instead of hard-coded greys, so the row inherits the
 * app's warm near-black text and warm hairline borders automatically. Hierarchy is
 * carried by type scale and weight, with exactly one strong accent: the solid
 * black "可 Sponsor" pill.
 *
 * The whole row is the primary action (open the company's own posting). Saving and
 * adding to applications are demoted to icons revealed on hover/focus.
 */

import { ArrowUpRight, Check, Heart, Loader2, Plus } from 'lucide-react';

import type { EmploymentKind, JobCardModel, SponsorshipState } from '@/lib/job-card';
import { cn } from '@/lib/utils';

const EMPLOYMENT_LABEL: Record<EmploymentKind, { zh: string; en: string }> = {
  full_time: { zh: '全职', en: 'Full-time' },
  part_time: { zh: '兼职', en: 'Part-time' },
  contract: { zh: '合同', en: 'Contract' },
  internship: { zh: '实习', en: 'Internship' },
};

const SPONSOR_LABEL: Record<SponsorshipState, { zh: string; en: string }> = {
  yes: { zh: '可 Sponsor', en: 'Sponsors' },
  no: { zh: '不 Sponsor', en: 'No sponsor' },
  unknown: { zh: 'Sponsor 未注明', en: 'Sponsor n/a' },
};

/**
 * Only real signals get a pill. "未注明" is ~96% of the catalogue, so giving it the
 * same body as the two informative states made every row one box heavier.
 */
const SPONSOR_TONE: Record<SponsorshipState, string> = {
  yes: 'bg-foreground text-background px-2 py-[3px] rounded-full font-medium',
  no: 'bg-muted text-muted-foreground px-2 py-[3px] rounded-full font-medium',
  unknown: 'text-muted-foreground',
};

function Dot() {
  return <span aria-hidden className="text-border">·</span>;
}

function EmployerMark({ company, logoUrl, fallbackUrl }: {
  company: string;
  logoUrl?: string | null;
  fallbackUrl?: string | null;
}) {
  const source = logoUrl || fallbackUrl;
  if (source) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={source}
        alt=""
        loading="lazy"
        className="h-9 w-9 shrink-0 rounded-lg bg-card object-contain ring-1 ring-border"
      />
    );
  }
  return (
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-[12px] font-semibold text-muted-foreground">
      {company.trim().slice(0, 1).toUpperCase() || '?'}
    </div>
  );
}

export interface JobCardProps {
  card: JobCardModel;
  locale?: string;
  logoUrl?: string | null;
  logoFallbackUrl?: string | null;
  isActive?: boolean;
  isFavorite?: boolean;
  favoriteLoading?: boolean;
  adding?: boolean;
  added?: boolean;
  onFavorite?: () => void;
  onAdd?: () => void;
}

export function JobCard({
  card,
  locale = 'zh',
  logoUrl,
  logoFallbackUrl,
  isActive = true,
  isFavorite = false,
  favoriteLoading = false,
  adding = false,
  added = false,
  onFavorite,
  onAdd,
}: JobCardProps) {
  const en = locale === 'en';
  const sponsorship = card.sponsorship;
  const salary = card.salary ?? null;
  // "USD 120k–235k/年" -> amount + unit, so the unit never competes with the number
  const slash = salary ? salary.lastIndexOf('/') : -1;
  const salaryAmount = salary && slash > 0 ? salary.slice(0, slash) : salary;
  const salaryUnit = salary && slash > 0 ? salary.slice(slash) : null;
  const facts = [
    card.experience,
    card.employment && EMPLOYMENT_LABEL[card.employment][en ? 'en' : 'zh'],
  ].filter((value): value is string => Boolean(value));

  return (
    <div
      className={cn(
        'group relative flex items-center gap-2.5 px-3.5 py-3 transition-colors duration-150 hover:bg-muted/50 sm:gap-3 sm:px-4 sm:py-3.5',
        !isActive && 'opacity-55',
      )}
    >
      {/* the one accent stroke, revealed on hover */}
      <span
        aria-hidden
        className="absolute left-0 top-1/2 h-8 w-[2px] -translate-y-1/2 rounded-full bg-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100"
      />

      <EmployerMark company={card.company} logoUrl={logoUrl} fallbackUrl={logoFallbackUrl} />

      <div className="min-w-0 flex-1">
        <h3 className="truncate text-[14.5px] font-semibold leading-tight tracking-[-0.011em] text-foreground sm:text-[15px]">
          {card.applyUrl ? (
            <a
              href={card.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:underline focus-visible:decoration-muted-foreground focus-visible:underline-offset-2"
            >
              {card.title}
            </a>
          ) : (
            card.title
          )}
        </h3>

        <p className="mt-1 flex min-w-0 items-center gap-1.5 truncate text-[12px] text-muted-foreground sm:text-[12.5px]">
          <span className="truncate font-medium text-foreground/85">{card.company}</span>
          {card.location && (
            <>
              <Dot />
              <span className="truncate">{card.location}</span>
            </>
          )}
          {facts.map((fact) => (
            <span key={fact} className="flex shrink-0 items-center gap-1.5">
              <Dot />
              <span className="tabular-nums">{fact}</span>
            </span>
          ))}
          {card.posted && (
            <span className="flex shrink-0 items-center gap-1.5">
              <Dot />
              <span className="tabular-nums">{card.posted}</span>
            </span>
          )}
        </p>

        <p className="mt-1.5 flex min-w-0 items-center gap-2 truncate text-[11.5px] leading-none">
          <span
            className={cn('shrink-0', SPONSOR_TONE[sponsorship.state])}
            title={sponsorship.inferred
              ? (en ? 'Inferred from the posting text' : '由岗位正文推断，非原文明确声明')
              : undefined}
          >
            {SPONSOR_LABEL[sponsorship.state][en ? 'en' : 'zh']}
            {sponsorship.inferred && '~'}
          </span>
          {card.skills.length > 0 && (
            <span className="truncate text-[12px] text-muted-foreground">{card.skills.join(' · ')}</span>
          )}
          {card.salary && (
            <span className="ml-auto shrink-0 text-[13px] font-semibold tabular-nums tracking-[-0.01em] text-foreground sm:hidden">
              {salaryAmount}
              {salaryUnit && <span className="text-[11px] font-normal text-muted-foreground">{salaryUnit}</span>}
            </span>
          )}
        </p>
      </div>

      {card.salary && (
        <div className="hidden shrink-0 items-baseline text-right sm:flex">
          <span className="text-[14px] font-semibold tabular-nums tracking-[-0.01em] text-foreground">
            {salaryAmount}
          </span>
          {salaryUnit && <span className="ml-0.5 text-[11px] font-normal text-muted-foreground">{salaryUnit}</span>}
        </div>
      )}

      {/* hover/focus affordances sit above the stretched link; on touch they stay visible */}
      <div className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity duration-150 md:opacity-0 md:focus-within:opacity-100 md:group-hover:opacity-100">
        {onFavorite && (
          <button
            type="button"
            onClick={onFavorite}
            disabled={favoriteLoading}
            aria-label={isFavorite ? (en ? 'Remove favourite' : '取消收藏') : (en ? 'Save job' : '收藏岗位')}
            className={cn(
              'rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
              isFavorite && 'text-foreground',
            )}
          >
            {favoriteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Heart className={cn('h-3.5 w-3.5', isFavorite && 'fill-current')} />}
          </button>
        )}
        {onAdd && isActive && (
          <button
            type="button"
            onClick={onAdd}
            disabled={adding || added}
            aria-label={added ? (en ? 'Added' : '已加入网申') : (en ? 'Add to applications' : '加入网申')}
            className={cn(
              'hidden rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:inline-flex',
              added && 'text-foreground',
            )}
          >
            {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : added ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>

      <span
        aria-hidden
        className={cn(
          'hidden h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-all duration-150 sm:flex',
          'group-hover:bg-foreground group-hover:text-background',
        )}
      >
        <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-px group-hover:-translate-y-px" />
      </span>
    </div>
  );
}

/**
 * The panel the rows sit in: one border for the whole index, hairlines between
 * entries. Keeps the page from turning into a wall of individual boxes.
 */
export function JobCardList({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('divide-y divide-border overflow-hidden rounded-xl border border-border bg-card', className)}>
      {children}
    </div>
  );
}

export default JobCard;
