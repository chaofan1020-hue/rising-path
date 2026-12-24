import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient, getSupabaseCredentials, getSupabaseServiceRoleKey } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';
import { enforceGuestJobRateLimit, isGuestJobBrowseEnabled } from '@/lib/guest-job-access';
import { pickLocale, resolveRequestLocale, type AppLocale } from '@/lib/request-locale';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// The facet list only changes as the catalog grows, so a warm process can serve
// it for minutes. Counts are deliberately approximate between refreshes; the
// listing itself always re-counts on the server.
const CACHE_TTL_MS = 10 * 60 * 1000;
// A facet picker is not worth hanging a request on: if the aggregate function
// is slow, fall through to the precomputed counts below.
const RPC_TIMEOUT_MS = 8000;

type ContinentFacet = {
  value: string;
  label: string;
  jobs: number;
  countries: number;
};

type CountryFacet = {
  code: string;
  name: string;
  continent: string;
  jobs: number;
};

/**
 * One state / province option of the search filter. `token` is what
 * `GET /api/jobs?state=<country>:<token>` matches against `region`.
 */
type SubdivisionFacet = {
  country: string;
  token: string;
  name: string;
};

type FilterFacets = {
  continents: ContinentFacet[];
  countries: CountryFacet[];
  subdivisions: SubdivisionFacet[];
  unplaced: number;
  total: number;
  generated_at: string;
};

// Fixed display order: the markets this product actually targets first, then
// the rest of the world by volume.
const CONTINENT_ORDER = ['north_america', 'europe', 'asia', 'oceania', 'south_america', 'africa'];
const CONTINENT_LABELS: Record<AppLocale, Record<string, string>> = {
  en: {
    north_america: 'North America',
    south_america: 'South America',
    europe: 'Europe',
    asia: 'Asia',
    africa: 'Africa',
    oceania: 'Oceania',
  },
  'zh-TW': {
    north_america: '北美',
    south_america: '南美',
    europe: '歐洲',
    asia: '亞洲',
    africa: '非洲',
    oceania: '大洋洲',
  },
  'zh-CN': {
    north_america: '北美',
    south_america: '南美',
    europe: '欧洲',
    asia: '亚洲',
    africa: '非洲',
    oceania: '大洋洲',
  },
};

function localizeFacets(facets: FilterFacets, locale: AppLocale): FilterFacets {
  const labels = CONTINENT_LABELS[locale] || CONTINENT_LABELS.en;
  return {
    ...facets,
    continents: facets.continents.map((continent) => ({
      ...continent,
      label: labels[continent.value] || continent.value,
    })),
  };
}

let cached: { at: number; facets: FilterFacets } | null = null;

// Taxonomy country names are stored lowercase (they double as resolver tokens),
// so title-case them for display: "united states" -> "United States".
const NAME_MINOR_WORDS = new Set(['and', 'of', 'the', 'de', 'du', 'del']);
function normalizeContinentKey(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function toDisplayName(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) => (
      index > 0 && NAME_MINOR_WORDS.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1)
    ))
    .join(' ');
}

type CountRow = { continent: string | null; country_code: string | null; country_name: string | null; jobs: number | string };

function isMissingAggregate(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST202'
    || error.code === '42883'
    || /could not find the function|does not exist/i.test(error.message || '');
}

/**
 * Call a stable SQL function over the REST API with GET.
 *
 * supabase-js only exposes `rpc()` as a POST, and a read-only gateway in front
 * of PostgREST is allowed to reject POST as "a write". PostgREST answers GET on
 * read-only functions, so facets stop 500-ing through a read-only proxy while
 * still coming from the exact aggregate (not a stale snapshot).
 */
async function readAggregate<T>(fn: string): Promise<T> {
  const { url, anonKey } = getSupabaseCredentials();
  const key = getSupabaseServiceRoleKey() ?? anonKey;
  const response = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
    method: 'GET',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) {
    // Keep the status and PostgREST's code/message in one string so the caller
    // can still tell "function missing" apart from a real failure.
    throw new Error(`RPC ${fn} failed with ${response.status}: ${body.slice(0, 300)}`);
  }
  return JSON.parse(body) as T;
}

type FacetFallback = { rows: CountRow[]; unplaced: number };

/**
 * Last-resort source: the counts `refresh_job_facets()` precomputes after every
 * sync (`job_facet_counts`), joined in memory with the country taxonomy. They
 * are the same catalogue (jobs_search_v1) but can lag the newest sync, which is
 * acceptable for a picker that is itself cached for 10 minutes.
 */
async function readPrecomputedCountryFacets(
  client: ReturnType<typeof getSupabaseClient>,
): Promise<FacetFallback | null> {
  const [counts, taxonomy] = await Promise.all([
    client.from('job_facet_counts').select('value,jobs').eq('dimension', 'country'),
    client.from('job_country_taxonomy').select('country_code,country_name,continent').eq('kind', 'country_iso'),
  ]);

  if (counts.error) {
    console.error('Job filter facets: job_facet_counts fallback failed', counts.error);
    return null;
  }

  const names = new Map<string, { name: string; continent: string }>();
  if (taxonomy.error) {
    // Names are decoration only: without them the picker still works with ISO
    // codes instead of blank rows.
    console.warn('Job filter facets: country taxonomy unavailable', taxonomy.error.message);
  } else {
    for (const row of (taxonomy.data ?? []) as Array<{
      country_code: string | null;
      country_name: string | null;
      continent: string | null;
    }>) {
      const code = String(row.country_code || '').toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) continue;
      names.set(code, { name: row.country_name || code, continent: row.continent || '' });
    }
  }

  const rows: CountRow[] = [];
  let unplaced = 0;
  for (const row of (counts.data ?? []) as Array<{ value: string | null; jobs: number | string }>) {
    const code = String(row.value || '').toUpperCase();
    const jobs = Number(row.jobs) || 0;
    if (!/^[A-Z]{2}$/.test(code)) {
      // The facet table buckets every row without a country under 'unknown'.
      unplaced += jobs;
      continue;
    }
    const meta = names.get(code);
    rows.push({
      continent: meta?.continent || '',
      country_code: code,
      country_name: meta?.name || code,
      jobs,
    });
  }

  // An empty table means refresh_job_facets() has not run yet; that is not a
  // usable facet source, so let the caller report "unavailable".
  return rows.length > 0 ? { rows, unplaced } : null;
}

/** Upper bound on the subdivision options returned to the picker. */
const MAX_SUBDIVISIONS = 500;

/**
 * State / province shortlist for the search filter.
 *
 * Derived from the country taxonomy's `state` rows: only `priority = 4` is
 * usable here, because those are the full-name tokens ("alberta,ca"). The
 * priority-5 rows are bare 2-letter codes ("in,us" is Indiana, `in` is also
 * India's ISO code), which would be ambiguous as a subdivision label.
 *
 * A failure is not fatal: the facet payload keeps working without a
 * subdivision rail, so this returns an empty list instead of throwing.
 */
async function readSubdivisions(
  client: ReturnType<typeof getSupabaseClient>,
): Promise<SubdivisionFacet[]> {
  try {
    const { data, error } = await client
      .from('job_country_taxonomy')
      .select('token,country_code')
      .eq('kind', 'state')
      .eq('priority', 4)
      .order('country_code', { ascending: true })
      .order('token', { ascending: true })
      .limit(MAX_SUBDIVISIONS);
    if (error) {
      console.warn('Job filter facets: subdivision taxonomy unavailable', error.message);
      return [];
    }

    const out: SubdivisionFacet[] = [];
    const seen = new Set<string>();
    for (const row of (data ?? []) as Array<{ token: string | null; country_code: string | null }>) {
      const country = String(row.country_code || '').toUpperCase();
      if (!/^[A-Z]{2}$/.test(country)) continue;
      // "alberta,ca" -> "alberta"; the suffix is the ISO code already carried
      // by `country`.
      const token = String(row.token || '').split(',')[0].trim().toLowerCase();
      if (!/^[a-z][a-z .'-]{1,59}$/.test(token)) continue;
      const key = `${country}:${token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ country, token, name: toDisplayName(token) });
    }
    out.sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
    return out;
  } catch (error) {
    console.warn('Job filter facets: subdivision taxonomy read failed', error);
    return [];
  }
}

function unavailableFacets() {
  return NextResponse.json(
    { continents: [], countries: [], subdivisions: [], unplaced: 0, total: 0, generated_at: new Date().toISOString(), unavailable: true },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  );
}

export async function GET(request: NextRequest) {
  const locale = resolveRequestLocale(request, request.nextUrl.searchParams.get('locale'));
  try {
    const denied = await requireJobAccess(request);
    if (denied) {
      if (!isGuestJobBrowseEnabled()) return denied;
      const limited = await enforceGuestJobRateLimit(request, 'facets');
      if (limited) return limited;
    }

    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return NextResponse.json(localizeFacets(cached.facets, locale), {
        headers: { 'Cache-Control': 'private, max-age=60', Vary: 'x-liorvix-locale, Cookie' },
      });
    }

    const client = getSupabaseClient();
    // Starts with the country aggregate instead of after it: the subdivision
    // rail is one small indexed read and should not add a second round trip to
    // a cold facet request.
    const subdivisionsPromise = readSubdivisions(client);
    let rows: CountRow[];
    let unplaced: number;
    try {
      const [countsRows, unplacedCount] = await Promise.all([
        readAggregate<CountRow[]>('job_country_filter_counts'),
        readAggregate<number>('job_unplaced_count'),
      ]);
      rows = countsRows;
      unplaced = Number(unplacedCount) || 0;
    } catch (rpcError) {
      const fallback = await readPrecomputedCountryFacets(client);
      if (!fallback) {
        // Rolling deploy ahead of migration 0162 (or a read-switch rollback):
        // the picker simply shows no facets yet, the listing keeps working.
        if (isMissingAggregate(rpcError as { code?: string; message?: string })) {
          return unavailableFacets();
        }
        throw rpcError;
      }
      console.warn('Job filter facets: aggregate RPC unavailable, serving precomputed counts', {
        message: rpcError instanceof Error ? rpcError.message.slice(0, 200) : String(rpcError),
      });
      rows = fallback.rows;
      unplaced = fallback.unplaced;
    }

    const byCountry = new Map<string, CountryFacet>();
    for (const row of rows) {
      const code = String(row.country_code || '').toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) continue;
      const jobs = Number(row.jobs) || 0;
      const continent = normalizeContinentKey(row.continent);
      const existing = byCountry.get(code);
      if (existing) {
        existing.jobs += jobs;
        if (!existing.continent && continent) existing.continent = continent;
        if (existing.name === code && row.country_name) {
          existing.name = toDisplayName(row.country_name);
        }
      } else {
        byCountry.set(code, {
          code,
          name: toDisplayName(row.country_name || code),
          continent,
          jobs,
        });
      }
    }
    const countries = [...byCountry.values()]
      .sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name));

    const byContinent = new Map<string, { jobs: number; countries: number }>();
    for (const country of countries) {
      const bucket = byContinent.get(country.continent) ?? { jobs: 0, countries: 0 };
      bucket.jobs += country.jobs;
      bucket.countries += 1;
      byContinent.set(country.continent, bucket);
    }

    const continents: ContinentFacet[] = [...byContinent.entries()]
      .map(([value, bucket]) => ({
        value,
        label: CONTINENT_LABELS.en[value] || value,
        jobs: bucket.jobs,
        countries: bucket.countries,
      }))
      .sort((a, b) => {
        const aIndex = CONTINENT_ORDER.indexOf(a.value);
        const bIndex = CONTINENT_ORDER.indexOf(b.value);
        if (aIndex !== bIndex) {
          if (aIndex === -1) return 1;
          if (bIndex === -1) return -1;
          return aIndex - bIndex;
        }
        return b.jobs - a.jobs;
      });

    const placed = countries.reduce((sum, country) => sum + country.jobs, 0);
    const facets: FilterFacets = {
      continents,
      countries,
      subdivisions: await subdivisionsPromise,
      unplaced,
      total: placed + unplaced,
      generated_at: new Date().toISOString(),
    };
    cached = { at: Date.now(), facets };

    return NextResponse.json(localizeFacets(facets, locale), {
      headers: { 'Cache-Control': 'private, max-age=60', Vary: 'x-liorvix-locale, Cookie' },
    });
  } catch (error) {
    console.error('Error building job filter facets:', error);
    return NextResponse.json(
      {
        error: pickLocale(locale, {
          en: 'Failed to load location filters',
          'zh-TW': '讀取地區篩選項失敗',
          'zh-CN': '读取地区筛选项失败',
        }),
      },
      { status: 500 },
    );
  }
}
