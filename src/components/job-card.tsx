'use client';

/**
 * The job card: the site's primary surface since 2026-12-02.
 *
 * Everything the seeker needs at a glance lives here; everything else lives on the
 * company's own posting, so the card's call to action is an outbound link rather
 * than an in-site detail page. Field formatting is delegated to src/lib/job-card.ts
 * so the "what to show" rules stay unit tested and out of JSX.
 */

import { Briefcase, Clock, ExternalLink, Heart, Loader2, MapPin, Plus, Check } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { JobCardModel, EmploymentKind, SponsorshipState } from '@/lib/job-card';
import { cn } from '@/lib/utils';

const EMPLOYMENT_LABEL: Record<EmploymentKind, { zh: string; en: string }> = {
  full_time: { zh: '全职', en: 'Full-time' },
  part_time: { zh: '兼职', en: 'Part-time' },
  contract: { zh: '合同', en: 'Contract' },
  internship: { zh: '实习', en: 'Internship' },
};

const SPONSOR_LABEL: Record<SponsorshipState, { zh: string; en: string }> = {
  yes: { zh: '可 Sponsor', en: 'Sponsors' },
  no: { zh: '不 Sponsor', en: 'No sponsorship' },
  unknown: { zh: 'Sponsor 未注明', en: 'Sponsorship n/a' },
};

function EmployerLogo({ company, logoUrl, fallbackUrl }: {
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
        className="h-8 w-8 shrink-0 rounded-lg border border-zinc-200 object-contain dark:border-zinc-800"
        loading="lazy"
      />
    );
  }
  return (
    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-xs font-semibold text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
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
  const sponsorshipText = SPONSOR_LABEL[sponsorship.state][en ? 'en' : 'zh'];

  return (
    <Card className={cn(
      'group relative flex h-full flex-col rounded-xl border-zinc-200 bg-white shadow-none transition-colors',
      'hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700',
      !isActive && 'opacity-60',
    )}>
      <CardContent className="flex flex-1 flex-col gap-2.5 p-3.5">
        {/* head: logo + title + company/location */}
        <div className="flex items-start gap-2.5">
          <EmployerLogo company={card.company} logoUrl={logoUrl} fallbackUrl={logoFallbackUrl} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold leading-tight tracking-tight text-zinc-900 dark:text-zinc-50">
              {card.title}
            </h3>
            <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
              <span className="truncate font-medium">{card.company}</span>
              {card.location && (
                <>
                  <span aria-hidden className="text-zinc-300 dark:text-zinc-600">·</span>
                  <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                  <span className="truncate">{card.location}</span>
                </>
              )}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {onFavorite && (
              <button
                type="button"
                onClick={onFavorite}
                disabled={favoriteLoading}
                aria-label={isFavorite ? (en ? 'Remove favourite' : '取消收藏') : (en ? 'Save job' : '收藏岗位')}
                className={cn(
                  'rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700',
                  'dark:hover:bg-zinc-800 dark:hover:text-zinc-200',
                  isFavorite && 'text-rose-500 hover:text-rose-600',
                )}
              >
                {favoriteLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Heart className={cn('h-3.5 w-3.5', isFavorite && 'fill-current')} />
                )}
              </button>
            )}
            {onAdd && isActive && (
              <button
                type="button"
                onClick={onAdd}
                disabled={adding || added}
                aria-label={added ? (en ? 'Added' : '已加入网申') : (en ? 'Add to applications' : '加入网申')}
                className={cn(
                  'rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700',
                  'dark:hover:bg-zinc-800 dark:hover:text-zinc-200',
                  added && 'text-emerald-600 dark:text-emerald-500',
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
          </div>
        </div>

        {/* the facts: sponsorship is always present, in three states */}
        <div className="flex flex-wrap items-center gap-1">
          <Badge
            variant="outline"
            className={cn(
              'rounded-md border px-1.5 py-0 text-[11px] font-medium',
              sponsorship.state === 'yes' && 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-400',
              sponsorship.state === 'no' && 'border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400',
              sponsorship.state === 'unknown' && 'border-dashed border-zinc-300 bg-transparent text-zinc-400 dark:border-zinc-700 dark:text-zinc-500',
            )}
            title={sponsorship.inferred
              ? (en ? 'Inferred from the posting text, not stated outright' : '由岗位正文推断，非原文明确声明')
              : undefined}
          >
            {sponsorshipText}
            {sponsorship.inferred && <span aria-hidden className="ml-0.5">~</span>}
          </Badge>

          {card.experience && (
            <Badge variant="outline" className="rounded-md border-zinc-200 px-1.5 py-0 text-[11px] font-normal text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
              {card.experience}
            </Badge>
          )}

          {card.employment && (
            <Badge variant="outline" className="rounded-md border-zinc-200 px-1.5 py-0 text-[11px] font-normal text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
              <Briefcase className="mr-0.5 h-2.5 w-2.5" aria-hidden />
              {EMPLOYMENT_LABEL[card.employment][en ? 'en' : 'zh']}
            </Badge>
          )}

          {card.posted && (
            <Badge variant="outline" className="rounded-md border-zinc-200 px-1.5 py-0 text-[11px] font-normal text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <Clock className="mr-0.5 h-2.5 w-2.5" aria-hidden />
              {card.posted}
            </Badge>
          )}
        </div>

        {/* skills: the only free-text row, capped at three */}
        {card.skills.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {card.skills.map((skill) => (
              <span
                key={skill}
                className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-300"
              >
                {skill}
              </span>
            ))}
          </div>
        )}

        {/* footer: salary if we actually know it, then the outbound link */}
        <div className="mt-auto flex items-end justify-between gap-2 pt-0.5">
          <span className={cn(
            'truncate text-xs font-medium',
            card.salary ? 'text-zinc-700 dark:text-zinc-200' : 'text-transparent select-none',
          )}>
            {card.salary ?? '—'}
          </span>
          {card.applyUrl ? (
            <Button
              asChild
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 rounded-md px-2 text-xs font-medium text-zinc-700 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
            >
              <a href={card.applyUrl} target="_blank" rel="noopener noreferrer">
                {en ? 'View posting' : '去官网'}
                <ExternalLink className="ml-1 h-3 w-3" aria-hidden />
              </a>
            </Button>
          ) : (
            <span className="text-[11px] text-zinc-400">{en ? 'No link' : '暂无链接'}</span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default JobCard;
