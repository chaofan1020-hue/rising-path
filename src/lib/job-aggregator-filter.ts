/**
 * Direct-employer purity filter (E1-2 → Q1-1).
 *
 * Enforces D8 ("100% direct-employer only"):
 * - Hard-blocks known third-party job aggregators, blind recruiting
 *   marketplaces, staffing/headhunting agencies, nearshore bodyshops,
 *   crowd/gig/commission spam boards, and ATS sandbox test boards at:
 *     1. Feed ingest (`src/lib/jobs-feed.ts`)
 *     2. Public catalog read APIs (`/api/jobs`, `/api/jobs/[id]/similar`)
 *     3. Production purge tooling (`scripts/purge-aggregator-jobs.ts`)
 *
 * Every entry in the blocklist below was verified against live production
 * records (`companies` + `jobs_v3` sample postings) to ensure zero false
 * positives against real direct employers (for example, DICE FM
 * `greenhouse:dicefm-careers` is a direct ticketing employer and is NOT
 * blocked; only the `dice.com` job board is blocked).
 *
 * Rollback switches:
 * - `JOBS_BLOCK_AGGREGATORS=false` disables hard exclusion (ingest + API).
 * - `JOBS_DEMOTE_AGGREGATORS=false` disables legacy demotion in listing gate.
 */

export const DEMOTE_AGGREGATORS_FLAG = 'JOBS_DEMOTE_AGGREGATORS';
export const BLOCK_AGGREGATORS_FLAG = 'JOBS_BLOCK_AGGREGATORS';

/**
 * Exact normalized (lowercase, single-space) company names confirmed as
 * non-direct aggregators, staffing/recruiting agencies, gig/commission spam,
 * or ATS demo/sandbox boards.
 */
const AGGREGATOR_NAMES = new Set([
  // Third-party job aggregators, syndicators & blind recruiting marketplaces
  'jobgether',
  'towardjobs',
  'hrtechx',
  'cfo insights',
  'private equity insights',
  'clera',
  'third-party job posts',
  'lensa',
  'dice.com',
  'talent.com',
  'jooble',
  'adzuna',
  'recruit.net',

  // Staffing, recruiting, headhunting & outsourcing agencies (verified on live jobs)
  'ao garcia agency',
  'oos management corp',
  'oos management corp.',
  'oos management',
  'bluelight consulting',
  'liquid personnel',
  'cogent talent solutions',
  'hire hangar',
  'crisp recruit',
  'disher',
  'mthree recruiting portal',
  'mural group',
  'sitreps',
  'fuseglobal',
  'signal and strand',
  'designworks talent',
  'latamcent',
  'greenlight workforce solutions inc',
  'lavendo',
  'superior executive legal recruiting',
  'right side up',
  'verstela',
  'bullpen talent',
  'fitt talent partners',
  'wing assistant',
  'multiplymii',
  'bairesdev',
  'turing',
  'crossover',
  'sustainable talent',
  'attain talent',
  'bee talents',
  'the global talent co.',
  'the global talent co',
  'talent safari',
  'people culture talent',

  // Crowd/annotation gig platforms, commission-only spam & ATS sandbox boards
  'prolific academic',
  'tsmg',
  'destination knot',
  'meridial',
  'svetness personal training',
  'aisles & abroad',
  'outlier',
  'dataannotation',
  'alignerr',
  'remotasks',
  'mindrift',
  'lever implementation training environment',
]);

/**
 * Exact `ats:token` board keys verified as non-direct or demo boards.
 * Blocking by `source_key` catches a board even if its display name changes.
 */
const BLOCKED_SOURCE_KEYS = new Set([
  'lever:jobgether',
  'lever:aogarciaagency',
  'lever:tsmg',
  'lever:destinationknot',
  'lever:leverdemo-8',
  'lever:aisle_and_abroad',
  'lever:getwingapp',
  'lever:cogentanalytics',
  'lever:disher',
  'lever:superiorexecutiveandlegalrecruiting',
  'lever:rightsideup',
  'lever:usasurveyjob',
  'lever:bluelightconsulting',
  'greenhouse:oosmanagementcorp',
  'greenhouse:svetness',
  'greenhouse:privateequityinsights',
  'greenhouse:cfoinsights',
  'greenhouse:hrtechx',
  'greenhouse:agency',
  'greenhouse:liquidpersonnel',
  'greenhouse:crisprecruit',
  'greenhouse:mthreerecruitingportal',
  'greenhouse:sitrepsllc',
  'greenhouse:fuseglobalpartners',
  'greenhouse:signalandstrand',
  'greenhouse:verstela',
  'greenhouse:cloudbedsthirdpartyboard',
  'greenhouse:turing',
  'greenhouse:prolificacademicltd',
  'greenhouse:sustainabletalent',
  'greenhouse:attaintalent',
  'lever:bee-talents',
  'ashby:clera',
  'ashby:hirehangar',
  'ashby:themuralgroup',
  'ashby:designworkstalent',
  'ashby:latamcent',
  'ashby:greenlight-workforce-solutions',
  'ashby:lavendo',
  'ashby:bullpen-talent',
  'ashby:fitt',
  'ashby:multiplymii',
  'ashby:the-global-talent-co',
  'ashby:talentsafari',
  'ashby:people-culture-talent',
]);

/**
 * Non-direct aggregator/staffing hostnames that must never be treated as
 * direct employer career sites.
 */
const BLOCKED_AGGREGATOR_HOSTS = new Set([
  'jobgether.com',
  'towardjobs.com',
  'hrtechx.com',
  'lensa.com',
  'dice.com',
  'talent.com',
  'jooble.org',
  'adzuna.com',
  'adzuna.co.uk',
  'recruit.net',
  'bairesdev.com',
  'crossover.com',
  'outlier.ai',
  'dataannotation.tech',
  'alignerr.com',
  'remotasks.com',
  'aogarciaagency.com',
  'tsmg.io',
  'svetness.com',
  'liquidpersonnel.com',
  'privateequityinsights.com',
  'meridial.com',
  'hirehangar.com',
  'crisprecruit.com',
  'themuralgroup.com',
  'latamcent.com',
  'verstela.com',
  'bullpentalent.com',
  'designworkstalent.com',
  'fuseglobal.com',
  'signalandstrand.com',
  'multiplymii.com',
]);

/**
 * Exact display names of the highest-volume blocked entities in `jobs_v3`
 * (~40k+ active rows pre-purge). Used by `/api/jobs` SQL `not.in` filtering
 * so blocked spam never crowds out a page before TypeScript filtering runs.
 */
export const TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES: readonly string[] = [
  'OOS Management Corp.',
  'OOS Management Corp',
  'Svetness Personal Training',
  'TSMG',
  'AO Garcia Agency',
  'Jobgether',
  'Private Equity Insights',
  'Liquid Personnel',
  'CFO Insights',
  'HRtechX',
  'TowardJobs',
  'Bluelight Consulting',
  'Clera',
  'Meridial',
  'Destination Knot',
  'Lever Implementation Training Environment',
  'Wing Assistant',
  'Aisles & Abroad',
  'Third-Party Job Posts',
  'Hire Hangar',
  'Cogent Talent Solutions',
  'Crisp Recruit',
  'Disher',
  'mthree Recruiting Portal',
  'Mural Group',
  'Sitreps',
  'Turing',
  'FuseGlobal',
  'Signal and Strand',
  'Designworks Talent',
  'Latamcent',
  'GreenLight Workforce Solutions Inc',
  'Lavendo',
  'Superior Executive Legal Recruiting',
  'Right Side Up',
  'Verstela',
  'Bullpen Talent',
  'Fitt Talent Partners',
  'Prolific Academic',
  'Multiplymii',
  'Sustainable Talent',
  'Attain Talent',
  'Bee Talents',
  'The Global Talent Co.',
  'Talent Safari',
  'People Culture Talent',
];

export interface AggregatorSourceInput {
  company?: string | null;
  sourceKey?: string | null;
  sourceUrl?: string | null;
  jobUrl?: string | null;
  applyUrl?: string | null;
}

function isEnabledByDefault(
  flag: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[flag] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function demoteAggregatorsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isEnabledByDefault(DEMOTE_AGGREGATORS_FLAG, env);
}

export function blockAggregatorsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isEnabledByDefault(BLOCK_AGGREGATORS_FLAG, env);
}

export function normalizeCompanyBlockKey(company: string | null | undefined): string {
  return (company ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isKnownAggregatorOrSpamCompany(company: string | null | undefined): boolean {
  const key = normalizeCompanyBlockKey(company);
  if (!key) return false;
  return AGGREGATOR_NAMES.has(key);
}

export function isBlockedAggregatorSourceKey(sourceKey: string | null | undefined): boolean {
  const key = (sourceKey ?? '').trim().toLowerCase();
  if (!key) return false;
  return BLOCKED_SOURCE_KEYS.has(key);
}

function extractAtsKeyFromUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  const slug = segments[0].toLowerCase();
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    return `lever:${slug}`;
  }
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io' || host === 'job-boards.eu.greenhouse.io') {
    if (slug === 'embed') {
      const board = (url.searchParams.get('for') ?? '').trim().toLowerCase();
      return board ? `greenhouse:${board}` : null;
    }
    return `greenhouse:${slug}`;
  }
  if (host === 'jobs.ashbyhq.com') {
    return `ashby:${slug}`;
  }
  return null;
}

export function isBlockedAggregatorUrl(rawUrl: string | null | undefined): boolean {
  const text = (rawUrl ?? '').trim();
  if (!text) return false;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (BLOCKED_AGGREGATOR_HOSTS.has(host)) return true;
  for (const blockedHost of BLOCKED_AGGREGATOR_HOSTS) {
    if (host.endsWith(`.${blockedHost}`)) return true;
  }
  const derivedKey = extractAtsKeyFromUrl(parsed);
  if (derivedKey && BLOCKED_SOURCE_KEYS.has(derivedKey)) return true;
  return false;
}

/**
 * Unified direct-employer gate check: returns true if the job originates from
 * a known aggregator, staffing/recruiting agency, commission/gig spammer, or
 * ATS demo board based on company name, ATS source key, or URL.
 */
export function isBlockedAggregatorSource(input: AggregatorSourceInput): boolean {
  if (isKnownAggregatorOrSpamCompany(input.company)) return true;
  if (isBlockedAggregatorSourceKey(input.sourceKey)) return true;
  if (isBlockedAggregatorUrl(input.sourceUrl)) return true;
  if (isBlockedAggregatorUrl(input.jobUrl)) return true;
  if (isBlockedAggregatorUrl(input.applyUrl)) return true;
  return false;
}

/**
 * Formats `TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES` for PostgREST `.not('company', 'in', value)`.
 */
export function postgrestNotInBlockedAggregatorsValue(): string {
  const quoted = TOP_VOLUME_AGGREGATOR_DISPLAY_NAMES.map(
    (name) => `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`,
  );
  return `(${quoted.join(',')})`;
}

export function getBlockedAggregatorCompanyNames(): string[] {
  return [...AGGREGATOR_NAMES].sort();
}

export function getBlockedAggregatorSourceKeys(): string[] {
  return [...BLOCKED_SOURCE_KEYS].sort();
}
