'use client';

/**
 * Browse shell for the job catalogue: category rail + inline filter bar.
 *
 * Both pieces come from the benchmark (see docs/job-filter-benchmark.md): the
 * rail is the low-frequency "which kind of job", the bar is the high-frequency
 * "narrow these results". Both write into the same filter state and the shell
 * stays dumb — it renders what it is given and reports intent.
 */

import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export const RAIL_CARD =
  'rounded-[18px] border border-[#efe7dc] bg-white shadow-[0_1px_2px_rgba(36,26,16,0.04)] dark:border-white/10 dark:bg-white/[0.04]';

/* ------------------------------------------------------------------- rail */

export interface BrowseItem {
  key: string;
  label: string;
  /** Only render a count when the caller actually knows it. */
  count?: number | null;
}

export interface BrowseGroup {
  key: string;
  label: string;
  items: BrowseItem[];
}

export function BrowseRail({
  railTitle,
  railSubtitle,
  groups,
  activeKey,
  onSelect,
  footer,
}: {
  railTitle: string;
  railSubtitle?: string;
  groups: BrowseGroup[];
  activeKey: string;
  onSelect: (groupKey: string, itemKey: string) => void;
  footer?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  return (
    <div className={cn(RAIL_CARD, 'p-4')}>
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-1 h-4 w-[3px] shrink-0 rounded-full bg-[#12100e] dark:bg-white" />
        <div>
          <p className="text-[15.5px] font-extrabold tracking-[-0.015em] text-[#12100e] dark:text-white">{railTitle}</p>
          {railSubtitle && <p className="mt-0.5 text-[12.5px] text-[#8b8378] dark:text-zinc-500">{railSubtitle}</p>}
        </div>
      </div>

      <div className="mt-3 space-y-3">
        {groups.map((group) => {
          const open = !collapsed[group.key];
          return (
            <div key={group.key}>
              <button
                type="button"
                onClick={() => setCollapsed((prev) => ({ ...prev, [group.key]: open }))}
                aria-expanded={open}
                className="flex w-full items-center justify-between gap-2 py-1 text-left text-[13px] font-bold text-[#3b3f46] transition-colors hover:text-[#12100e] dark:text-zinc-200"
              >
                {group.label}
                <ChevronDown className={cn('h-3.5 w-3.5 text-[#8b8378] transition-transform', !open && '-rotate-90')} />
              </button>

              {open && (
                <ul className="mt-1 space-y-[3px]">
                  {group.items.map((item) => {
                    const active = item.key === activeKey;
                    return (
                      <li key={item.key}>
                        <button
                          type="button"
                          onClick={() => onSelect(group.key, item.key)}
                          aria-current={active ? 'true' : undefined}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-[7px] py-1.5 pl-2.5 pr-2 text-left text-[13px] transition-colors',
                            active
                              ? 'bg-[#f7efe7] font-bold text-[#12100e] dark:bg-white/10 dark:text-white'
                              : 'text-[#6f675c] hover:bg-[#faf7f2] hover:text-[#12100e] dark:text-zinc-400 dark:hover:bg-white/5',
                          )}
                        >
                          <span className="truncate">{item.label}</span>
                          {typeof item.count === 'number' && (
                            <span className="shrink-0 text-[11.5px] tabular-nums text-[#a39b8f] dark:text-zinc-500">
                              {item.count}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      {footer && <div className="mt-4 border-t border-[#f0eae1] pt-3 dark:border-white/10">{footer}</div>}
    </div>
  );
}

/* -------------------------------------------------------------- filter bar */

export interface FilterOption {
  value: string;
  label: string;
  count?: number | null;
}

/** One dropdown pill in the bar. Immediate-apply: selecting closes and commits. */
export function FilterSelect({
  label,
  value,
  options,
  onChange,
  anyLabel,
  width = 'w-[168px]',
  multi = false,
  selected = [],
  onToggle,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
  anyLabel: string;
  width?: string;
  multi?: boolean;
  selected?: string[];
  onToggle?: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = multi
    ? selected.length === 0
      ? anyLabel
      : selected.length === 1
        ? options.find((option) => option.value === selected[0])?.label ?? selected[0]
        : `${selected.length} selected`
    : value
      ? options.find((option) => option.value === value)?.label ?? value
      : anyLabel;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex h-10 items-center justify-between gap-2 rounded-[10px] border border-[#e6ddcf] bg-white px-3 text-left text-[13px] transition-colors hover:border-[#d6c9b6] dark:border-white/15 dark:bg-white/[0.04]',
            width,
            value || selected.length > 0 ? 'font-semibold text-[#12100e] dark:text-white' : 'font-medium text-[#6f675c] dark:text-zinc-400',
          )}
        >
          <span className="truncate">{current === anyLabel ? label : current}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#8b8378]" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[240px] rounded-[12px] border-[#efe7dc] p-1.5">
        <ul className="max-h-[300px] overflow-y-auto">
          {!multi && (
            <li>
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
                className={cn(
                  'flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[13px]',
                  !value ? 'bg-[#f7efe7] font-semibold text-[#12100e]' : 'text-[#3b3f46] hover:bg-[#faf7f2]',
                )}
              >
                {anyLabel}
                {!value && <Check className="h-3.5 w-3.5" />}
              </button>
            </li>
          )}
          {options.map((option) => {
            const active = multi ? selected.includes(option.value) : value === option.value;
            return (
              <li key={option.value}>
                <button
                  type="button"
                  onClick={() => {
                    if (multi) {
                      onToggle?.(option.value);
                    } else {
                      onChange(option.value);
                      setOpen(false);
                    }
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-2 text-left text-[13px]',
                    active ? 'bg-[#f7efe7] font-semibold text-[#12100e]' : 'text-[#3b3f46] hover:bg-[#faf7f2]',
                  )}
                >
                  <span className="truncate">{option.label}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {typeof option.count === 'number' && (
                      <span className="text-[11.5px] tabular-nums text-[#a39b8f]">{option.count.toLocaleString('en-US')}</span>
                    )}
                    {active && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export interface ActiveFilter {
  id: string;
  label: string;
  onRemove: () => void;
}

export function ActiveFilterChips({
  filters,
  onClearAll,
  clearAllLabel = 'Clear all',
  removeFilterLabel,
}: {
  filters: ActiveFilter[];
  onClearAll: () => void;
  /** Localised "Clear all"; callers pass the translated label. */
  clearAllLabel?: string;
  /** Prefix for the per-chip accessible name, e.g. "移除筛选". */
  removeFilterLabel?: string;
}) {
  if (filters.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {filters.map((filter) => (
        <button
          key={filter.id}
          type="button"
          onClick={filter.onRemove}
          aria-label={removeFilterLabel ? `${removeFilterLabel} ${filter.label}` : filter.label}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#e6ddcf] bg-white px-2.5 text-[12px] font-medium text-[#3b3f46] transition-colors hover:border-[#d6c9b6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c46a4a]/40 dark:border-white/15 dark:bg-white/[0.06] dark:text-zinc-200"
        >
          {filter.label}
          <X className="h-3 w-3 text-[#8b8378]" />
        </button>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="text-[12px] font-semibold text-[#8b8378] underline-offset-2 hover:text-[#12100e] hover:underline dark:hover:text-white"
      >
        {clearAllLabel}
      </button>
    </div>
  );
}

export function JobsSearchInput({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
}) {
  return (
    <div className={cn('relative min-w-0 flex-1', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#a39b8f]" />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-10 rounded-[10px] border-[#e6ddcf] bg-white pl-9 text-[13.5px] placeholder:text-[#a39b8f] focus-visible:ring-[#c46a4a]/30 dark:border-white/15 dark:bg-white/[0.04]"
      />
    </div>
  );
}

export function ResultsCount({
  count,
  noun,
  loading,
  right,
}: {
  count: number;
  noun: string;
  loading?: boolean;
  right?: ReactNode;
}) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <p className="text-[13.5px] text-[#6f675c] dark:text-zinc-400">
        {loading ? (
          <span className="inline-block h-3.5 w-24 animate-pulse rounded bg-[#ece5db]" />
        ) : (
          <>
            <span className="text-[15px] font-extrabold tabular-nums text-[#12100e] dark:text-white">
              {count.toLocaleString()}
            </span>{' '}
            {noun}
          </>
        )}
      </p>
      {right}
    </div>
  );
}
