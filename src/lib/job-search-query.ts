/**
 * Apply the filter contract (job-filter-params) to a PostgREST query.
 *
 * Kept separate from the route so the translation is testable without a database
 * and so the legacy `/api/jobs` handler only has to call one function once
 * migration 0173 is live. Nothing here knows about jobs_v3 vs jobs_search_v1 —
 * callers pass the table/view they are allowed to read.
 */

import type { FilterDescriptor, JobFilters } from '@/lib/job-filter-params';
import { toFilterDescriptors } from '@/lib/job-filter-params';

/** The subset of the supabase-js builder we rely on. */
export interface JobQueryBuilder {
  eq(column: string, value: unknown): JobQueryBuilder;
  in(column: string, values: readonly unknown[]): JobQueryBuilder;
  overlaps?(column: string, values: readonly unknown[]): JobQueryBuilder;
  contains?(column: string, values: readonly unknown[]): JobQueryBuilder;
  is?(column: string, value: null): JobQueryBuilder;
  not?(column: string, operator: string, value: unknown): JobQueryBuilder;
  gte(column: string, value: unknown): JobQueryBuilder;
  lte?(column: string, value: unknown): JobQueryBuilder;
  or(filters: string): JobQueryBuilder;
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): JobQueryBuilder;
  range(from: number, to: number): JobQueryBuilder;
}

/** PostgREST treats `,` `(` `)` and `%` as syntax inside `or(...)`. */
export function escapePostgrestValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/[(),]/g, (character) => `\\${character}`)
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export function descriptorToPostgrest(descriptor: FilterDescriptor): string | null {
  switch (descriptor.op) {
    case 'text': {
      const term = escapePostgrestValue(descriptor.value);
      return descriptor.columns.map((column) => `${column}.ilike.%${term}%`).join(',');
    }
    case 'is_null':
      return `${descriptor.column}.is.null`;
    case 'in_or_null': {
      const values = descriptor.values.map(escapePostgrestValue).join(',');
      return `${descriptor.column}.in.(${values}),${descriptor.column}.is.null`;
    }
    default:
      return null;
  }
}

/**
 * Mutates nothing: returns the same builder with predicates applied, so callers
 * can keep composing (`count`, `select`, …).
 *
 * Sorting: `posted_at desc nulls last, id desc` mirrors the S0 baseline. The
 * `id desc` tiebreak matters — a page boundary that falls inside one timestamp
 * would otherwise repeat or skip rows.
 */
export function applyJobFilters<T extends JobQueryBuilder>(
  query: T,
  filters: JobFilters,
  now: Date = new Date(),
): T {
  let next: JobQueryBuilder = query;

  for (const descriptor of toFilterDescriptors(filters, now)) {
    if (descriptor.op === 'in') {
      next = next.in(descriptor.column, descriptor.values);
    } else if (descriptor.op === 'overlaps') {
      next = typeof next.overlaps === 'function' ? next.overlaps(descriptor.column, descriptor.values) : next;
    } else if (descriptor.op === 'contains') {
      next = typeof next.contains === 'function' ? next.contains(descriptor.column, descriptor.values) : next;
    } else if (descriptor.op === 'is_null') {
      next = typeof next.is === 'function' ? next.is(descriptor.column, null) : next.or(`${descriptor.column}.is.null`);
    } else if (descriptor.op === 'not_null') {
      next = typeof next.not === 'function'
        ? next.not(descriptor.column, 'is', null)
        : next.or(`${descriptor.column}.not.is.null`);
    } else if (descriptor.op === 'eq') {
      next = next.eq(descriptor.column, descriptor.value);
    } else if (descriptor.op === 'gte') {
      next = next.gte(descriptor.column, descriptor.value);
    } else if (descriptor.op === 'lte') {
      next = typeof next.lte === 'function' ? next.lte(descriptor.column, descriptor.value) : next;
    } else {
      const clause = descriptorToPostgrest(descriptor);
      if (clause) next = next.or(clause);
    }
  }

  next = next.order('posted_at', { ascending: false, nullsFirst: false });
  next = next.order('id', { ascending: false });

  const from = (Math.max(1, filters.page) - 1) * filters.limit;
  return next.range(from, from + filters.limit - 1) as T;
}
