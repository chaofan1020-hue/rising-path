/**
 * Single source of truth for country <-> currency expectations, bare-symbol
 * disambiguation (`$` / `¥`), salary sanity floors (blocking stipends and
 * truncated floors), and JD jurisdiction context scoring.
 *
 * Pure, deterministic, zero-AI. Shared by:
 *  - `salary-parse.ts` (band selection, bare `$`/`¥` resolution, sanity floors)
 *  - `job-text-extractor.ts` (country-aware multi-candidate JD extraction)
 *  - `jobs-feed.ts` & `job-derived-fields.ts` (ingest-time resolution + rescue)
 *  - `job-card-v2.ts` & `job-detail-intelligence.ts` (list hide / detail reference)
 */

/** Expected local currency codes per ISO-2 country code (primary first). */
export const COUNTRY_EXPECTED_CURRENCIES: Readonly<Record<string, readonly string[]>> = {
  US: ['USD'],
  PR: ['USD'],
  CA: ['CAD'],
  GB: ['GBP'],
  UK: ['GBP'],
  AU: ['AUD'],
  NZ: ['NZD'],
  SG: ['SGD'],
  HK: ['HKD'],
  TW: ['TWD'],
  JP: ['JPY'],
  KR: ['KRW'],
  CH: ['CHF'],
  SE: ['SEK'],
  NO: ['NOK'],
  DK: ['DKK'],
  PL: ['PLN', 'EUR'],
  CZ: ['CZK', 'EUR'],
  HU: ['HUF', 'EUR'],
  RO: ['RON', 'EUR'],
  BG: ['BGN', 'EUR'],
  IS: ['ISK', 'EUR'],
  CN: ['CNY', 'RMB'],
  IN: ['INR'],
  // Eurozone
  DE: ['EUR'],
  FR: ['EUR'],
  NL: ['EUR'],
  IE: ['EUR'],
  ES: ['EUR'],
  IT: ['EUR'],
  BE: ['EUR'],
  AT: ['EUR'],
  PT: ['EUR'],
  FI: ['EUR'],
  LU: ['EUR'],
  GR: ['EUR'],
  SK: ['EUR'],
  EE: ['EUR'],
  LV: ['EUR'],
  LT: ['EUR'],
  SI: ['EUR'],
  MT: ['EUR'],
  CY: ['EUR'],
  HR: ['EUR'],
  ME: ['EUR'],
};

/** Countries whose local currency uses a bare `$` symbol at ~0.6–1.0x USD scale.
 * HK/TW are intentionally excluded from bare-`$` inference because multinational
 * firms posting `$120,000-$180,000` in Hong Kong/Taiwan write USD figures while
 * local HKD/TWD postings use explicit `HK$`/`NT$`/`TWD` prefixes. */
export const BARE_DOLLAR_COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
  US: 'USD',
  PR: 'USD',
  CA: 'CAD',
  AU: 'AUD',
  NZ: 'NZD',
  SG: 'SGD',
};

/** Countries whose local currency uses the `¥` symbol without a prefix. */
export const BARE_YEN_COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
  JP: 'JPY',
  CN: 'CNY',
};

/**
 * Minimum plausible annual salary when the text EXPLICITLY states a yearly period
 * (e.g. "per year", "annually", "interval: per-year-salary"). Blocks learning/travel
 * stipends (`€1,000 annually`, `USD 2,000 per year`) and broken ATS entries
 * (`min: 20; max: 30; interval: per-year-salary`).
 */
export const CURRENCY_MIN_EXPLICIT_ANNUAL: Readonly<Record<string, number>> = {
  USD: 12_000,
  EUR: 10_000,
  GBP: 10_000,
  CAD: 15_000,
  AUD: 18_000,
  NZD: 18_000,
  CHF: 18_000,
  SGD: 14_000,
  HKD: 75_000,
  TWD: 220_000,
  JPY: 1_500_000,
  KRW: 16_000_000,
  SEK: 120_000,
  NOK: 120_000,
  DKK: 90_000,
  PLN: 36_000,
  CZK: 220_000,
  HUF: 2_500_000,
  RON: 30_000,
  CNY: 30_000,
  RMB: 30_000,
  INR: 180_000,
};

/**
 * Minimum plausible figure when NO period was stated (year assumed). Kept lower
 * than explicit annual so real monthly intern ranges posted without "/month"
 * (e.g. Microsoft `$5,690 - $11,210`) survive while `$1,000 - $2,000` bonuses do not.
 */
export const CURRENCY_MIN_GUESSED_ANNUAL: Readonly<Record<string, number>> = {
  USD: 2_500,
  EUR: 1_500,
  GBP: 2_000,
  CAD: 2_500,
  AUD: 2_500,
  NZD: 2_500,
  CHF: 2_500,
  SGD: 2_500,
  HKD: 12_000,
  TWD: 28_000,
  JPY: 150_000,
  KRW: 1_800_000,
  SEK: 20_000,
  NOK: 20_000,
  DKK: 15_000,
  PLN: 45_000,
  CZK: 25_000,
  HUF: 300_000,
  RON: 4_000,
  CNY: 5_000,
  RMB: 5_000,
};

/** Minimum plausible hourly rate per currency (blocks truncated `0.70 to $28.00`). */
export const CURRENCY_MIN_HOURLY: Readonly<Record<string, number>> = {
  USD: 5,
  EUR: 5,
  GBP: 5,
  CAD: 6,
  AUD: 8,
  NZD: 8,
  CHF: 8,
  SGD: 5,
  HKD: 30,
  TWD: 120,
  JPY: 800,
  KRW: 7_500,
  SEK: 60,
  NOK: 60,
  DKK: 50,
  PLN: 18,
  CZK: 100,
  HUF: 1_000,
  RON: 15,
  CNY: 15,
  RMB: 15,
};

export function normalizeCountryCode(raw: string | null | undefined): string | null {
  const clean = (raw ?? '').trim().toUpperCase();
  if (!clean) return null;
  if (clean === 'UK') return 'GB';
  return /^[A-Z]{2}$/.test(clean) ? clean : null;
}

export function expectedCurrenciesForCountry(countryCode: string | null | undefined): readonly string[] | null {
  const cc = normalizeCountryCode(countryCode);
  if (!cc) return null;
  return COUNTRY_EXPECTED_CURRENCIES[cc] ?? null;
}

export function primaryCurrencyForCountry(countryCode: string | null | undefined): string | null {
  const expected = expectedCurrenciesForCountry(countryCode);
  return expected && expected.length > 0 ? expected[0] : null;
}

/**
 * True when `currency` is valid for a job in `countryCode`, or when `countryCode`
 * is unknown / not in our currency table (never hides valid salaries blindly).
 */
export function isCurrencyCompatibleWithCountry(
  currency: string | null | undefined,
  countryCode: string | null | undefined,
): boolean {
  const cur = (currency ?? '').trim().toUpperCase();
  if (!cur) return true;
  const expected = expectedCurrenciesForCountry(countryCode);
  if (!expected) return true;
  return expected.includes(cur);
}

/**
 * Matches an explicitly stated currency code or qualified symbol (so bare `$` and
 * bare `¥` return false and may be disambiguated by `countryCode`).
 */
const QUALIFIED_CURRENCY_RE =
  /(?:\b(?:US|CA|AU|NZ|HK|NT|NTD|SG|S)\$|(?:^|[^A-Za-z])(?:C\$|A\$|S\$|HK\$|NT\$|NZ\$|CA\$|AU\$|US\$)|\b(?:USD|EUR|GBP|CAD|AUD|NZD|SGD|HKD|TWD|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|ISK|CNY|RMB|JPY|KRW|INR|MXN)\b|€|£|zł|円|日元|日圓|人民币|人民幣|美元|美金|欧元|英镑|英鎊|港币|港元|新币|新加坡元|加币|加元|澳币|澳元|新台幣|新台币|韩元|韓元|卢比|盧比)/i;

export function hasExplicitCurrencyMarker(text: string): boolean {
  return QUALIFIED_CURRENCY_RE.test(text);
}

/**
 * Disambiguate bare `$` (defaults to `USD`) and bare `¥` (defaults to `CNY`)
 * using the job's `countryCode`. Never overrides an explicitly stated currency.
 */
export function resolveCurrencyForCountry(
  detectedCurrency: string | null,
  rawText: string,
  countryCode: string | null | undefined,
): { currency: string | null; inferred: boolean } {
  if (!detectedCurrency) return { currency: null, inferred: false };
  const cc = normalizeCountryCode(countryCode);
  if (!cc) return { currency: detectedCurrency, inferred: false };
  if (hasExplicitCurrencyMarker(rawText)) {
    return { currency: detectedCurrency, inferred: false };
  }

  const upper = detectedCurrency.toUpperCase();
  if (upper === 'USD' && /\$/.test(rawText)) {
    const mapped = BARE_DOLLAR_COUNTRY_CURRENCY[cc];
    if (mapped && mapped !== 'USD') {
      return { currency: mapped, inferred: true };
    }
  }
  if ((upper === 'CNY' || upper === 'JPY') && /¥/.test(rawText) && !/万|萬/.test(rawText)) {
    const mapped = BARE_YEN_COUNTRY_CURRENCY[cc];
    if (mapped && mapped !== upper) {
      return { currency: mapped, inferred: true };
    }
  }
  return { currency: upper, inferred: false };
}

export function minExplicitAnnualForCurrency(currency: string | null | undefined): number {
  const upper = (currency ?? '').trim().toUpperCase();
  return CURRENCY_MIN_EXPLICIT_ANNUAL[upper] ?? 10_000;
}

export function minGuessedAnnualForCurrency(currency: string | null | undefined): number {
  const upper = (currency ?? '').trim().toUpperCase();
  return CURRENCY_MIN_GUESSED_ANNUAL[upper] ?? 2_000;
}

export function minHourlyForCurrency(currency: string | null | undefined): number {
  const upper = (currency ?? '').trim().toUpperCase();
  return CURRENCY_MIN_HOURLY[upper] ?? 5;
}

/* ------------------------------------------- lightweight region -> country */

const US_STATE_SET = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID',
  'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS',
  'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK',
  'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV',
  'WI', 'WY', 'DC',
]);

const CA_PROVINCE_SET = new Set([
  'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT',
]);

const COUNTRY_TEXT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:united\s+states(?:\s+of\s+america)?|u\.s\.a\.?|usa)\b/i, 'US'],
  [/\b(?:united\s+kingdom|great\s+britain|england|scotland|wales|northern\s+ireland|u\.k\.|gbr)\b/i, 'GB'],
  [/\b(?:canada|ontario|british\s+columbia|qu[eé]bec|alberta|manitoba|nova\s+scotia|new\s+brunswick|saskatchewan|toronto|montr[eé]al|vancouver|ottawa|calgary|edmonton|waterloo|mississauga)\b/i, 'CA'],
  [/\b(?:australia|new\s+south\s+wales|victoria|queensland|sydney|melbourne|brisbane|perth|adelaide|canberra)\b/i, 'AU'],
  [/\b(?:new\s+zealand|auckland|wellington|christchurch)\b/i, 'NZ'],
  [/\bsingapore\b/i, 'SG'],
  [/\b(?:hong\s+kong|kowloon)\b/i, 'HK'],
  [/\b(?:taiwan|taipei|hsinchu|taichung|kaohsiung)\b/i, 'TW'],
  [/\b(?:japan|tokyo|osaka|yokohama|kyoto|fukuoka|nagoya|kobe)\b/i, 'JP'],
  [/\b(?:south\s+korea|seoul|busan|incheon|pangyo)\b/i, 'KR'],
  [/\b(?:switzerland|schweiz|suisse|z[uü]rich|geneva|gen[eè]ve|basel|bern|lausanne|zug)\b/i, 'CH'],
  [/\b(?:germany|deutschland|berlin|munich|m[uü]nchen|hamburg|frankfurt|stuttgart|d[uü]sseldorf|cologne|k[oö]ln|oberhausen|heppenheim|paderborn)\b/i, 'DE'],
  [/\b(?:france|paris|lyon|marseille|toulouse|nantes|lille|bordeaux|strasbourg)\b/i, 'FR'],
  [/\b(?:netherlands|nederland|holland|amsterdam|rotterdam|utrecht|eindhoven|the\s+hague|den\s+haag|vianen|rijswijk|amstelveen)\b/i, 'NL'],
  [/\b(?:ireland|dublin|cork|galway|limerick)\b/i, 'IE'],
  [/\b(?:spain|espa[nñ]a|madrid|barcelona|valencia|malaga|seville|bilbao)\b/i, 'ES'],
  [/\b(?:italy|italia|milan|milano|rome|roma|turin|torino|bologna|florence)\b/i, 'IT'],
  [/\b(?:belgium|belgique|belgi[eë]|brussels|bruxelles|antwerp|ghent|leuven|rixensart)\b/i, 'BE'],
  [/\b(?:austria|[oö]sterreich|vienna|wien|graz|linz|salzburg)\b/i, 'AT'],
  [/\b(?:portugal|lisbon|lisboa|porto)\b/i, 'PT'],
  [/\b(?:finland|helsinki|espoo|tampere)\b/i, 'FI'],
  [/\b(?:luxembourg)\b/i, 'LU'],
  [/\b(?:sweden|sverige|stockholm|gothenburg|malm[oö])\b/i, 'SE'],
  [/\b(?:norway|norge|oslo|bergen|trondheim)\b/i, 'NO'],
  [/\b(?:denmark|danmark|copenhagen|k[oø]benhavn|aarhus)\b/i, 'DK'],
  [/\b(?:poland|polska|warsaw|warszawa|krak[oó]w|wroc[lł]aw|gda[nń]sk|pozna[nń])\b/i, 'PL'],
  [/\b(?:czechia|czech\s+republic|prague|praha|brno)\b/i, 'CZ'],
  [/\b(?:hungary|budapest)\b/i, 'HU'],
  [/\b(?:romania|bucharest|cluj)\b/i, 'RO'],
];

const US_MAJOR_CITY_RE =
  /\b(?:new\s+york|san\s+francisco|los\s+angeles|seattle|austin|boston|chicago|denver|atlanta|dallas|houston|miami|washington,?\s*d\.?c\.?|philadelphia|san\s+jose|san\s+diego|palo\s+alto|mountain\s+view|sunnyvale|menlo\s+park|cupertino|redmond|bellevue|princeton|wilmington|california|texas|massachusetts|virginia|illinois|new\s+jersey|pennsylvania|north\s+carolina|colorado|georgia|florida|ohio|michigan|minnesota|oregon|arizona|maryland|connecticut|utah|indiana|tennessee|wisconsin|missouri|nevada)\b/i;

/**
 * Lightweight ingest-time ISO-2 country inference from the primary location
 * segment (first `;`-separated office) plus optional raw country field.
 * Mirrors `public.job_country_code` semantics for the target markets while
 * handling `Canada, CA` / `ON, CA` / `GB, DE13` cleanly.
 */
export function inferCountryCodeFromLocation(
  location?: string | null,
  rawCountry?: string | null,
): string | null {
  const countryStr = (rawCountry ?? '').trim();
  const locStr = (location ?? '').trim();
  // Use the primary office segment before `;` (just like `job_country_code` / card display).
  const primaryLoc = locStr.split(/[;；]/)[0]?.trim() ?? '';

  // Check primary location first so multi-country rows like "New York, NY, USA; Dublin, Ireland"
  // resolve to the primary office (`US`), not a later office.
  const probeOrder = [primaryLoc, countryStr].filter(Boolean);
  for (const probe of probeOrder) {
    if (/^[A-Z]{2}$/.test(probe)) {
      const norm = normalizeCountryCode(probe);
      if (norm && COUNTRY_EXPECTED_CURRENCIES[norm]) return norm;
    }
    // UK postcode guard before US state codes (`Tutbury, GB, DE13 9LY`)
    if (/(?:^|[\s,])(?:GB|UK|GBR)(?:$|[\s,])/.test(probe)) return 'GB';

    // Explicit Canadian province + CA tail (`Goodwood, ON, CA` or `Moberly Lake, British Columbia, Canada, CA`)
    const tokens = probe.split(',').map((t) => t.trim()).filter(Boolean);
    const tail = tokens[tokens.length - 1] ?? '';
    if (/^ca$/i.test(tail) && tokens.slice(0, -1).some((t) => CA_PROVINCE_SET.has(t.toUpperCase()) || /\bcanada\b/i.test(t))) {
      return 'CA';
    }
    if (/^nl$/i.test(tail) && tokens.slice(0, -1).some((t) => /\bnetherlands|nederland|holland\b/i.test(t))) {
      return 'NL';
    }
    if (/^de$/i.test(tail) && tokens.slice(0, -1).some((t) => /\bgermany|deutschland\b/i.test(t))) {
      return 'DE';
    }

    for (const [pattern, cc] of COUNTRY_TEXT_PATTERNS) {
      if (pattern.test(probe)) {
        // Guard "Ontario, CA" (city in California) when explicit United States / USA is also present
        if (cc === 'CA' && /\b(?:united\s+states|usa)\b/i.test(probe) && !/\bcanada\b/i.test(probe)) {
          return 'US';
        }
        return cc;
      }
    }
    if (US_MAJOR_CITY_RE.test(probe)) return 'US';

    // Trailing 2-letter US state code (`Bellevue, WA`, `Denver, CO`, `Princeton, NJ`)
    if (US_STATE_SET.has(tail.toUpperCase()) && tail === tail.toUpperCase()) {
      return 'US';
    }
    if (tokens.length >= 2 && CA_PROVINCE_SET.has(tail.toUpperCase()) && tail === tail.toUpperCase()) {
      return 'CA';
    }
    // Explicit `(US)` / `(UK)` / `(DE)` / `(CA)` parentheticals
    const paren = /\(([A-Za-z]{2})\)/.exec(probe);
    if (paren) {
      const code = normalizeCountryCode(paren[1]);
      if (code && COUNTRY_EXPECTED_CURRENCIES[code]) return code;
    }
  }
  return null;
}

/* ------------------------------------------- JD jurisdiction context cues */

export interface CountryContextCue {
  countryCode: string;
  currency: string;
  pattern: RegExp;
}

/**
 * Jurisdiction/country markers that commonly preface a regional pay band inside
 * a multi-country JD (e.g., Google `Ireland: €94000`, `US: $124000`; Black Forest
 * Labs `EU €240,000` / `SF $275,000`; Salesforce `For Ontario-based roles` /
 * `In the United States`; Binance US `for all Canadian remote locations` / `for all U.S. remote locations`).
 */
export const JURISDICTION_CUES: ReadonlyArray<CountryContextCue> = [
  {
    countryCode: 'US',
    currency: 'USD',
    pattern:
      /(?:^|[\s(\[•\-|,;])(?:U\.S\.A?\.?|USA|United\s+States|US\s*(?:based|remote|only|roles?|positions?|locations?|candidates?|employees?|base|pay|salary|range|:|-)|San\s+Francisco|\bSF\b|New\s+York|\bNYC\b|California|Seattle|Austin|Boston|Chicago|Washington\s*,?\s*D\.?C\.?|Colorado|Connecticut|Maryland|Massachusetts|New\s+Jersey|Delaware|Texas|Virginia)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'CA',
    currency: 'CAD',
    pattern:
      /(?:^|[\s(\[•\-|,;])(?:Canada|Canadian|Ontario|British\s+Columbia|\bBC\b|Qu[eé]bec|Toronto|Vancouver|Montr[eé]al|Ottawa|Calgary|Edmonton|Charlottetown|Halifax)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'GB',
    currency: 'GBP',
    pattern:
      /(?:^|[\s(\[•\-|,;])(?:United\s+Kingdom|U\.K\.|UK\s*(?:based|remote|only|roles?|positions?|locations?|salary|range|:|-)|London|England|Scotland|Manchester|Edinburgh|Cambridge\s*,?\s*UK)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'IE',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Ireland|Irish|Dublin|Cork|Galway)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'DE',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Germany|Deutschland|Berlin|Munich|M[uü]nchen|Hamburg|Frankfurt|Freiburg|Stuttgart|D[uü]sseldorf)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'FR',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:France|French|Paris|Lyon|Toulouse)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'NL',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Netherlands|Dutch|Amsterdam|Rotterdam|Utrecht|Eindhoven)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'ES',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Spain|Madrid|Barcelona)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'IT',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Italy|Milan|Milano|Rome|Roma)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'BE',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Belgium|Brussels|Antwerp)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'AT',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Austria|Vienna|Wien)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'PT',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Portugal|Lisbon|Porto)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'EU',
    currency: 'EUR',
    pattern: /(?:^|[\s(\[•\-|,;])(?:EU|Europe|European|EMEA|Eurozone)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'CH',
    currency: 'CHF',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Switzerland|Swiss|Z[uü]rich|Geneva|Basel)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'AU',
    currency: 'AUD',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Australia|Australian|Sydney|Melbourne|Brisbane|Perth)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'NZ',
    currency: 'NZD',
    pattern: /(?:^|[\s(\[•\-|,;])(?:New\s+Zealand|Auckland|Wellington)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'SG',
    currency: 'SGD',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Singapore)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'JP',
    currency: 'JPY',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Japan|Tokyo|Osaka)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'HK',
    currency: 'HKD',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Hong\s+Kong)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'TW',
    currency: 'TWD',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Taiwan|Taipei|Hsinchu)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'PL',
    currency: 'PLN',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Poland|Warsaw|Krak[oó]w)(?=$|[\s:)\],.;/\-])/i,
  },
  {
    countryCode: 'SE',
    currency: 'SEK',
    pattern: /(?:^|[\s(\[•\-|,;])(?:Sweden|Stockholm|Gothenburg)(?=$|[\s:)\],.;/\-])/i,
  },
];

const EUROZONE_SET = new Set([
  'DE', 'FR', 'NL', 'IE', 'ES', 'IT', 'BE', 'AT', 'PT', 'FI', 'LU',
  'GR', 'SK', 'EE', 'LV', 'LT', 'SI', 'MT', 'CY', 'HR', 'ME',
]);

/**
 * Inspect the local snippet immediately surrounding a salary candidate and detect
 * whether it is explicitly scoped to a jurisdiction (e.g. `Ireland:`, `US:`, `SF`,
 * `For Ontario-based roles`, `for all U.S. remote locations`).
 * Returns the closest jurisdiction cue before the candidate (or right after it).
 */
export function detectLocalJurisdictionCue(
  beforeSnippet: string,
  afterSnippet: string,
): CountryContextCue | null {
  // Prefer the closest cue in `beforeSnippet` (last match before the number).
  let bestBefore: { cue: CountryContextCue; end: number } | null = null;
  for (const cue of JURISDICTION_CUES) {
    const flags = cue.pattern.flags.includes('g') ? cue.pattern.flags : `${cue.pattern.flags}g`;
    const re = new RegExp(cue.pattern.source, flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(beforeSnippet)) !== null) {
      const end = m.index + m[0].length;
      if (!bestBefore || end > bestBefore.end) {
        bestBefore = { cue, end };
      }
    }
  }
  if (bestBefore) return bestBefore.cue;

  // Fallback: immediate suffix like "for all Canadian remote locations" / "for U.S. roles"
  let bestAfter: { cue: CountryContextCue; index: number } | null = null;
  for (const cue of JURISDICTION_CUES) {
    const m = cue.pattern.exec(afterSnippet);
    if (m && (!bestAfter || m.index < bestAfter.index)) {
      bestAfter = { cue, index: m.index };
    }
  }
  return bestAfter ? bestAfter.cue : null;
}

export function doesCueMatchCountry(
  cue: CountryContextCue,
  targetCountryCode: string,
): boolean {
  const cc = normalizeCountryCode(targetCountryCode);
  if (!cc) return false;
  if (cue.countryCode === cc) return true;
  if (cue.countryCode === 'EU' && EUROZONE_SET.has(cc)) return true;
  return false;
}
