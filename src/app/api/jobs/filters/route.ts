import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient, getSupabaseCredentials, getSupabaseServiceRoleKey } from '@/storage/database/supabase-client';
import { requireJobAccess } from '@/lib/job-access';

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

type FilterFacets = {
  continents: ContinentFacet[];
  countries: CountryFacet[];
  unplaced: number;
  total: number;
  generated_at: string;
};

// Fixed display order: the markets this product actually targets first, then
// the rest of the world by volume.
const CONTINENT_ORDER = ['north_america', 'europe', 'asia', 'oceania', 'south_america', 'africa'];
const CONTINENT_LABELS: Record<string, string> = {
  north_america: '北美',
  south_america: '南美',
  europe: '欧洲',
  asia: '亚洲',
  africa: '非洲',
  oceania: '大洋洲',
};

let cached: { at: number; facets: FilterFacets } | null = null;

// Taxonomy country names are stored lowercase (they double as resolver tokens),
// so title-case them for display: "united states" -> "United States".
const NAME_MINOR_WORDS = new Set(['and', 'of', 'the', 'de', 'du', 'del']);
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

function unavailableFacets() {
  return NextResponse.json(
    { continents: [], countries: [], unplaced: 0, total: 0, generated_at: new Date().toISOString(), unavailable: true },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  );
}

export async function GET(request: NextRequest) {
  try {
    const denied = await requireJobAccess(request);
    if (denied) return denied;

    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return NextResponse.json(cached.facets, {
        headers: { 'Cache-Control': 'private, max-age=60' },
      });
    }

    const client = getSupabaseClient();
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

    const countries: CountryFacet[] = [];
    const byContinent = new Map<string, { jobs: number; countries: number }>();
    for (const row of rows) {
      const code = String(row.country_code || '').toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) continue;
      const jobs = Number(row.jobs) || 0;
      const continent = row.continent || '';
      countries.push({
        code,
        name: toDisplayName(row.country_name || code),
        continent,
        jobs,
      });
      const bucket = byContinent.get(continent) ?? { jobs: 0, countries: 0 };
      bucket.jobs += jobs;
      bucket.countries += 1;
      byContinent.set(continent, bucket);
    }
    countries.sort((a, b) => b.jobs - a.jobs || a.name.localeCompare(b.name));

    const continents: ContinentFacet[] = [...byContinent.entries()]
      .map(([value, bucket]) => ({
        value,
        label: CONTINENT_LABELS[value] || value,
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
      unplaced,
      total: placed + unplaced,
      generated_at: new Date().toISOString(),
    };
    cached = { at: Date.now(), facets };

    return NextResponse.json(facets, {
      headers: { 'Cache-Control': 'private, max-age=60' },
    });
  } catch (error) {
    console.error('Error building job filter facets:', error);
    return NextResponse.json({ error: '读取地区筛选项失败' }, { status: 500 });
  }
}
