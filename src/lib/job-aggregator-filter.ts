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
export const BLOCK_LOCAL_SERVICE_FLAG = 'JOBS_BLOCK_LOCAL_SERVICE';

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
  'merge api integration sandbox',
  'linkedin partner sandbox - rsc testing',
  'agoda sandbox',
  'thoughtworks_new',
  'optiver private',
  'sweetgreen store + field leadership - internal',
  'vital farms - current crew members',
  'umt - internal',
  'dfo referrals',
  'gitlab prospects',
  'internship list',
  'interview engineering',
  'recruitis',
  'scismic',
  'aputeam',
  'candidaturas direcionadas',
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
  'greenhouse:mergeapiintegrationsandbox',
  // Stage U4-5 audited sandbox / internal-only / referral / staffing / aggregator boards
  'greenhouse:abc',
  'greenhouse:agodasandbox',
  'lever:linkedin',
  'greenhouse:optiverprivate',
  'lever:sigma-squared',
  'greenhouse:sgfieldinternal',
  'greenhouse:vitalfarmsinternalcrew',
  'greenhouse:umt',
  'greenhouse:dforeferrals',
  'greenhouse:4lu44n1n37w012k',
  'greenhouse:gitlabcrm',
  'greenhouse:internshiplist2000',
  'greenhouse:interviewengineering',
  'greenhouse:recruitis',
  'lever:scismic',
  'recruitee:werkenviaforp',
  'teamtailor:aputeam',
  'greenhouse:candidaturasdirecionadasxpinc',
  // Stage U5-4 audited internal-only duplicate board (public greenhouse:coupang stays live)
  'greenhouse:coupanginternal',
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
  'Merge API Integration Sandbox',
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

export function blockLocalServiceEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isEnabledByDefault(BLOCK_LOCAL_SERVICE_FLAG, env);
}

/**
 * D12 audited non-white-collar / hyper-local service boards (home health aides,
 * veterinary chains, dental clinics, roofing/plumbing/HVAC, car washes,
 * self-storage, K-12 school districts, churches, local clinics, cannabis retail,
 * commercial cleaning, fitness chains).
 * Every entry was verified on live production rows; medtech/biotech/pharma/SaaS
 * (e.g. LightForce Orthodontics, Stryker, Medtronic) are strictly preserved.
 */
const LOCAL_SERVICE_SOURCE_KEYS = new Set([
  'greenhouse:bayada',
  'greenhouse:eosfitness',
  'greenhouse:veterinaryemergencygroupst',
  'greenhouse:westernveterinarypartnersllc',
  'greenhouse:guidepostmontessori',
  'greenhouse:benchmarkpt',
  'greenhouse:veterinarypracticepartners',
  'lever:21hhs',
  'greenhouse:dental365',
  'greenhouse:lakefieldveterinarygroup',
  'greenhouse:crestwoodcareers',
  'lever:momentshospice-2',
  'lever:givinghhc',
  'greenhouse:cityoffortworth',
  'greenhouse:veritasvetpartners',
  'greenhouse:elitedentalpartnersllc',
  'greenhouse:successacademycharterschool',
  'greenhouse:luminaryhospice',
  'ashby:small-door-veterinary',
  'lever:highbarhealth',
  'greenhouse:phynetdermatology',
  'lever:lansingschools',
  'lever:lunaphysicaltherapy',
  'lever:springoakliving',
  'greenhouse:athomehealth',
  'lever:bonedry',
  'teamtailor:bluestorm',
  'greenhouse:zetacharterschools',
  'lever:happyhiller',
  'greenhouse:kolmacintegratedbehavioralhealth',
  'lever:appletreedental',
  'ashby:apple-roofing',
  'greenhouse:storycannabis',
  'lever:p3vetpartners',
  'lever:apexaba',
  'lever:carolinacenterforaba',
  'greenhouse:sudstop',
  'lever:bloomwellcare',
  'greenhouse:choosebettercare',
  'greenhouse:mcs',
  'greenhouse:optimadermatologycareers',
  'lever:life',
  'greenhouse:3mgroofing',
  'greenhouse:leadingedgespecializeddentistry',
  'greenhouse:frontierdermatologyprovidercareers',
  'greenhouse:pcdm',
  'greenhouse:hvacrntl',
  'teamtailor:tahoetruckeeusd',
  'lever:kippsocal',
  'greenhouse:dentalook',
  'greenhouse:bassabatherapy',
  'greenhouse:democracypreppublicschools',
  'greenhouse:respirehomecareservices',
  'greenhouse:physiciansandproviders',
  'greenhouse:brookecharterschools',
  'greenhouse:storespace',
  'lever:lcbcchurch',
  'breezy:dovelewis-veterinary-emergency-and-specialty-hospital',
  'greenhouse:elite',
  'breezy:practice-positions',
  'teamtailor:clydemunrodentalgroup',
  'greenhouse:neda',
  'greenhouse:junoveterinary',
  'lever:nolapublicschools',
  'greenhouse:platinumdermphysicians',
  'greenhouse:charliehealthbehavioralhealthoperations',
  'greenhouse:eastern-pennsylvania-veterinary-medical-center',
  'greenhouse:lighthousebehavioralhealthsolutions',
  'greenhouse:lex',
  'greenhouse:obrienveterinarygroup',
  'teamtailor:doverparkhospice-1726647805',
  'breezy:waves-express-car-wash',
  'lever:teambuilders',
  'teamtailor:jobsinfitness',
  'greenhouse:vcsg',
  'greenhouse:vivvi',
  'recruitee:tierklinikoberhaching',
  'greenhouse:totalbond',
  'teamtailor:roycedentalgroup',
  'lever:freedomprep',
  'breezy:city-of-gulfport',
  'breezy:empyrean-hospice',
  'greenhouse:geniussportssn',
  'greenhouse:seafireresortltd',
  'breezy:storage-scholars',
  'greenhouse:arizonaliverhealth',
  'greenhouse:otterbein',
  'greenhouse:strategichr',
  // Stage U4-4 audited hourly retail / autism clinic / cannabis / field-trade boards
  'lever:boxlunch',
  'greenhouse:centriaautism',
  'lever:insomniacookies',
  'greenhouse:aloyoga',
  'greenhouse:dhpace',
  'greenhouse:ecpcareers',
  'greenhouse:vitalcaringgroup',
  'greenhouse:allcareers',
  'ashby:alpacahealth',
  'greenhouse:curaleaf',
  'greenhouse:lifeskillsautismacademy',
  'greenhouse:pearceservices',
  'recruitee:yellowstone',
  'lever:sila',
  'greenhouse:optimalcare-evergreen',
  'teamtailor:boylesports',
  // Stage U4-5 audited low-value local-service / hourly / clinic / pet / security / dealership / K-12 boards
  'greenhouse:n2alljobs',
  'greenhouse:charleshurst',
  'lever:carelinks-aba',
  'recruitee:stjansdal',
  'greenhouse:thejanepauleycommunityhealthcenterinc',
  'greenhouse:heartpaw',
  'greenhouse:corviascorporateservicesllc',
  'greenhouse:absolutesecurityintl',
  'greenhouse:animalmedicalcenter',
  'greenhouse:fletcherjonesautomotivegroup',
  'greenhouse:fletcherjonesishiringmechanicsandtechnicians',
  'greenhouse:aacpnw',
  'greenhouse:nobleanesthesiapartners',
  'greenhouse:opm',
  'greenhouse:lumbermens',
  'greenhouse:firsthand',
  'greenhouse:alveole-partnerships',
  'greenhouse:hellotend',
  'recruitee:hugopfohegmbh',
  'greenhouse:peachy',
  'greenhouse:matherintysons',
  'greenhouse:thematherevanston',
  'lever:max-ssm',
  'greenhouse:ackermanngroup',
  'teamtailor:face2face-norge',
  'teamtailor:face2face-sverige',
  'teamtailor:saps',
  'greenhouse:gavindebeckerassociatesindeed',
  'greenhouse:timeproofusa',
  'lever:pphp',
  'recruitee:eyewatchsecuritygroupbv',
  'ashby:traction-wellness-group',
  'greenhouse:shinolaretail',
  'teamtailor:totalenvironmentalcomplianceltd',
  'greenhouse:jjdk',
  'greenhouse:jjnl',
  'greenhouse:knightdivisiontactical',
  'lever:challengecharterschools',
  'greenhouse:teammate',
  'greenhouse:tghseniorcenter',
  'greenhouse:elleanursing',
  'teamtailor:tandgglobal',
  'greenhouse:momentic',
  'greenhouse:10beauty',
  'greenhouse:stannesbelfieldschool',
  'teamtailor:scaldabv',
  'greenhouse:cotenyc',
  'greenhouse:sohohousecaterer',
  'greenhouse:aputah',
  'greenhouse:districtofcolumbiainternationalschool',
  'teamtailor:compassgroupkonsern-1748245318',
  'teamtailor:gepardmedianew',
  'greenhouse:gge-asia',
  'greenhouse:sunrise',
  'greenhouse:thinkacademymy',
  'teamtailor:emillundgren',
  'greenhouse:connectedcannabis',
  'breezy:bald-head-island-club',
  'teamtailor:communitycaretrust',
  // Stage U5-4 audited non-white-collar caregiver / clinical / locum / retail-store / security / K-12 boards
  'greenhouse:pulse',
  'greenhouse:urpt',
  'greenhouse:ouihelp',
  'lever:vohra',
  'lever:lifestance',
  'greenhouse:skilledwoundcare',
  'greenhouse:accelschools',
  'greenhouse:plscareers',
  'lever:gopuff',
  'greenhouse:jdsportsfr',
  'teamtailor:anicuraglobal',
  'greenhouse:convenientmd',
  'greenhouse:onemedical',
  'greenhouse:luminishealth',
  'greenhouse:blueskytelepsych',
  'lever:cscgeneration-2',
  'greenhouse:marksman',
  'greenhouse:waldensecurity',
  'greenhouse:thesciongroupllc',
  'lever:solidcore',
  'lever:buckmason',
  'lever:menta',
  'greenhouse:toojaysdeli',
  'greenhouse:housebuyersofamerica',
]);

const LOCAL_SERVICE_NAME_ALLOWLIST = new Set([
  'lightforce orthodontics',
  'genius sports',
  'apple',
]);

const LOCAL_SERVICE_NAME_PATTERN = /\b(?:veterinary|vet\s+partners|vet\s+group|animal\s+hospital|home\s+health\s+care|home\s+health\s+services|home\s+care|homecare|hospice|senior\s+living|assisted\s+living|skilled\s+nursing|dental\s+partners|dental\s+group|dental\s+management|dentistry|dental365|dentalook|roofing|plumbing|hvac\s+rntl|heating,?\s+cooling|car\s+wash|self\s+storage|school\s+district|public\s+schools|charter\s+schools|unified\s+school|city\s+of\s+[a-z]+|county\s+of\s+[a-z]+|church|aba\s+therapy|autism\s+therapy|centria\s+autism|life\s+skills\s+autism|physical\s+therapy|behavioral\s+health|dermatology|cannabis|curaleaf|montessori|early\s+learning|eos\s+fitness|jobs\s+in\.\s*fitness|commercial\s*&\s*office\s*cleaning|tierärztliche\s+klinik|tierklinik|boxlunch|hot\s+topic|insomnia\s+cookies|alo\s+yoga|dh\s+pace|eyecare\s+partners|vitalcaring|cortica\s*-\s*neurodevelopmental|alpaca\s+health|pearce\s+services|yellowstone\s+local|sila\s+services|optimal\s+care\s*-\s*evergreen|boyle\s+sports)\b/i;

export function isNonWhiteCollarLocalServiceCompany(company: string | null | undefined): boolean {
  const key = normalizeCompanyBlockKey(company);
  if (!key || LOCAL_SERVICE_NAME_ALLOWLIST.has(key)) return false;
  return LOCAL_SERVICE_NAME_PATTERN.test(key);
}

export function isBlockedLocalServiceSourceKey(sourceKey: string | null | undefined): boolean {
  const key = (sourceKey ?? '').trim().toLowerCase();
  if (!key) return false;
  return LOCAL_SERVICE_SOURCE_KEYS.has(key);
}

export function getBlockedLocalServiceSourceKeys(): string[] {
  return [...LOCAL_SERVICE_SOURCE_KEYS].sort();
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
export function isBlockedAggregatorSource(
  input: AggregatorSourceInput,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (isKnownAggregatorOrSpamCompany(input.company)) return true;
  if (isBlockedAggregatorSourceKey(input.sourceKey)) return true;
  if (isBlockedAggregatorUrl(input.sourceUrl)) return true;
  if (isBlockedAggregatorUrl(input.jobUrl)) return true;
  if (isBlockedAggregatorUrl(input.applyUrl)) return true;
  if (blockLocalServiceEnabled(env)) {
    if (isBlockedLocalServiceSourceKey(input.sourceKey)) return true;
    if (isNonWhiteCollarLocalServiceCompany(input.company)) return true;
  }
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
