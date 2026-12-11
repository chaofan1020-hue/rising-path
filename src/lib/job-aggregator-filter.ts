/**
 * Aggregator, third-party job-board, and high-volume non-direct staffing/agency
 * filter (E1-2). Used to steadily demote non-direct spam rows below direct
 * employers in default listing feeds while still allowing explicit search.
 *
 * Rollback: set `JOBS_DEMOTE_AGGREGATORS=false`.
 */

export const DEMOTE_AGGREGATORS_FLAG = 'JOBS_DEMOTE_AGGREGATORS';

const AGGREGATOR_NAMES = new Set([
  'jobgether',
  'towardjobs',
  'hrtechx',
  'cfo insights',
  'private equity insights',
  'ao garcia agency',
  'oos management corp',
  'oos management corp.',
  'oos management',
  'tsmg',
  'destination knot',
  'meridial',
  'bluelight consulting',
  'svetness personal training',
  'lensa',
  'dice',
  'ziprecruiter',
  'talent.com',
  'jooble',
  'adzuna',
  'recruit.net',
  'bairesdev',
  'turing',
  'crossover',
  'outlier',
  'dataannotation',
  'alignerr',
]);

export function demoteAggregatorsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[DEMOTE_AGGREGATORS_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function isKnownAggregatorOrSpamCompany(company: string | null | undefined): boolean {
  const key = (company ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) return false;
  return AGGREGATOR_NAMES.has(key);
}
