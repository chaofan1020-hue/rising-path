'use client';

/**
 * Employer mark: the logo tile used by the job cards and the detail page.
 *
 * Why this exists next to `CompanyLogo`: the old tile showed `object-contain`
 * artwork inside a padded 64px box, which makes a 32px favicon look small *and*
 * soft at the same time. This tile is tuned for the sizes we actually render
 * (40/48/64), keeps the artwork edge-to-edge with a proportional inset, fades in
 * on load instead of popping, and falls back to a monogram that never looks like
 * a broken image.
 *
 * Source quality is a data problem (see `company-logo.ts` + the benchmark doc);
 * this component only guarantees that whatever arrives is displayed at its best.
 */

import { useEffect, useState } from 'react';

import { cn } from '@/lib/utils';

const SIZE_CLASS = {
  sm: 'h-10 w-10 rounded-[10px] text-[12px]',
  md: 'h-12 w-12 rounded-xl text-[13px]',
  lg: 'h-16 w-16 rounded-2xl text-[17px]',
} as const;

const PADDING_CLASS = {
  sm: 'p-1',
  md: 'p-1.5',
  lg: 'p-2',
} as const;

const failedSources = new Set<string>();

function companyInitials(company: string): string {
  const value = (company ?? '').trim();
  if (!value) return '?';
  if (/[\u4e00-\u9fa5]/.test(value)) return value.slice(0, 2);
  const words = value.split(/[\s&/-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return value.slice(0, 2).toUpperCase();
}

export interface EmployerMarkProps {
  company: string;
  logoUrl?: string | null;
  fallbackUrl?: string | null;
  size?: keyof typeof SIZE_CLASS;
  className?: string;
  /** Above-the-fold tiles should not wait for the lazy queue. */
  priority?: boolean;
}

function initialStage(
  logoUrl?: string | null,
  fallbackUrl?: string | null,
): 'primary' | 'fallback' | 'none' {
  if (logoUrl && !failedSources.has(logoUrl)) return 'primary';
  if (fallbackUrl && !failedSources.has(fallbackUrl)) return 'fallback';
  return 'none';
}

export function EmployerMark({
  company,
  logoUrl,
  fallbackUrl,
  size = 'md',
  className,
  priority = false,
}: EmployerMarkProps) {
  const [stage, setStage] = useState<'primary' | 'fallback' | 'none'>(() => initialStage(logoUrl, fallbackUrl));
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setStage(initialStage(logoUrl, fallbackUrl));
  }, [logoUrl, fallbackUrl]);

  const source = stage === 'primary' ? logoUrl : stage === 'fallback' ? fallbackUrl : null;

  if (!source) {
    return (
      <div
        aria-hidden
        className={cn(
          'flex shrink-0 items-center justify-center border border-zinc-200/80 bg-zinc-100 font-semibold tracking-tight text-zinc-500 dark:border-white/10 dark:bg-white/10 dark:text-zinc-300',
          SIZE_CLASS[size],
          className,
        )}
      >
        {companyInitials(company)}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'relative shrink-0 overflow-hidden border border-zinc-200/80 bg-white dark:border-white/10 dark:bg-white/[0.06]',
        SIZE_CLASS[size],
        className,
      )}
    >
      {/* The wash underneath prevents a white flash between layout and decode. */}
      <span aria-hidden className={cn('absolute inset-0 bg-zinc-100/70 transition-opacity duration-200 dark:bg-white/10', loaded && 'opacity-0')} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={source}
        alt={`${company} logo`}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={() => {
          failedSources.add(source);
          setLoaded(false);
          if (stage === 'primary' && fallbackUrl) setStage('fallback');
          else setStage('none');
        }}
        className={cn(
          'relative h-full w-full object-contain transition-opacity duration-200',
          PADDING_CLASS[size],
          loaded ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  );
}

export default EmployerMark;
