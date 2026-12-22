import { isTargetRegion } from '@/lib/job-region-scope';
import { isX2TargetRegion } from './career-detector';
import type { RobotsCheck } from './robots';

export type Vendor =
  | 'greenhouse'
  | 'ashby'
  | 'lever'
  | 'workday'
  | 'smartrecruiters'
  | 'oracle_hcm'
  | 'jibe'
  | 'eightfold';

export interface ParsedJob {
  id: string;
  title: string;
  url: string | null;
  location: string | null;
  department: string | null;
  updatedAt: string | null;
  postedAt: string | null;
}

export interface ParsedBoard {
  jobs: ParsedJob[];
  total: number;
}

export type ProbeStatus = 'active' | 'quarantined' | 'error';

export interface ProbeResult {
  vendor: Vendor;
  token: string;
  status: ProbeStatus;
  reason: string;
  httpStatus: number | null;
  postingCount: number;
  postingCountIsLowerBound: boolean;
  sampleCount: number;
  targetCount: number;
  targetRatio: number;
  robots: RobotsCheck | null;
  sample: Array<{ id: string; title: string; url: string | null; location: string | null; targetRegion: boolean }>;
  error: string | null;
  durationMs: number;
  fetchedAt: string;
  listOnly: true;
}

export const VENDOR_RATE_LIMIT_MS: Record<Vendor, number> = {
  greenhouse: 200,
  ashby: 500,
  lever: 1000,
  workday: 400,
  smartrecruiters: 300,
  oracle_hcm: 500,
  jibe: 500,
  eightfold: 500,
};

const SUPPORTED_VENDORS = new Set<string>([
  'greenhouse',
  'ashby',
  'lever',
  'workday',
  'smartrecruiters',
  'oracle_hcm',
  'jibe',
  'eightfold',
]);

export function isVendor(value: string): value is Vendor {
  return SUPPORTED_VENDORS.has(value);
}

/**
 * Build canonical probe API URL for a vendor + token.
 * Token conventions:
 *  - greenhouse / ashby / lever / smartrecruiters: `<slug>`
 *  - workday: `<tenant>.<wdN>/<site>` (e.g. `asml.wd3/asmlext1`)
 *  - oracle_hcm: `<host>/<siteNumber>` (e.g. `iawmqy.fa.ocs.oraclecloud.com/CX_1`)
 *  - jibe: `<host>` (e.g. `careers.amd.com`)
 *  - eightfold: `<host>|<domain>` or `<tenant>` (e.g. `careers.qualcomm.com|qualcomm.com`)
 */
export function apiUrlFor(vendor: Vendor, token: string): string {
  if (vendor === 'greenhouse') {
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=false&per_page=100`;
  }
  if (vendor === 'ashby') {
    return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`;
  }
  if (vendor === 'lever') {
    return `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json&limit=25`;
  }
  if (vendor === 'smartrecruiters') {
    return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=50`;
  }
  if (vendor === 'workday') {
    const [hostPart, site = 'External'] = token.split('/');
    const fullHost = hostPart.includes('myworkdayjobs.com') ? hostPart : `${hostPart}.myworkdayjobs.com`;
    const tenant = fullHost.split('.')[0];
    return `https://${fullHost}/wday/cxs/${encodeURIComponent(tenant)}/${encodeURIComponent(site)}/jobs`;
  }
  if (vendor === 'oracle_hcm') {
    const [hostPart, site = 'CX_1'] = token.split('/');
    const fullHost = hostPart.includes('.') ? hostPart : `${hostPart}.fa.ocs.oraclecloud.com`;
    return `https://${fullHost}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${encodeURIComponent(site)},facetsList=LOCATIONS,limit=25,offset=0`;
  }
  if (vendor === 'jibe') {
    const host = token.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    return `https://${host}/api/jobs?page=1&limit=25`;
  }
  // eightfold
  const [hostPart, explicitDomain] = token.split('|');
  const fullHost = hostPart.includes('.') ? hostPart : `${hostPart}.eightfold.ai`;
  const domain = explicitDomain || fullHost.replace(/^(?:careers|jobs)\./, '').replace(/\.eightfold\.ai$/, '.com');
  return `https://${fullHost}/api/pcsx/search?domain=${encodeURIComponent(domain)}&num=20&start=0`;
}

export function apiRequestInitFor(vendor: Vendor): RequestInit {
  if (vendor === 'workday') {
    return {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: '' }),
    };
  }
  return {
    method: 'GET',
    headers: { accept: 'application/json,text/plain,*/*' },
  };
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function epochToIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 10_000_000_000 ? value : value * 1000;
    return new Date(ms).toISOString();
  }
  const text = asString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? text : new Date(parsed).toISOString();
}

function pickLocation(value: unknown): string | null {
  if (typeof value === 'string') return asString(value);
  const record = asRecord(value);
  if (!record) return null;
  const parts = [asString(record.city), asString(record.region) ?? asString(record.state), asString(record.country)].filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  return asString(record.fullLocation) ?? asString(record.name) ?? asString(record.locationName) ?? asString(record.locationStr);
}

export function parseProviderPayload(vendor: Vendor, payload: unknown, token: string): ParsedBoard {
  if (vendor === 'greenhouse') {
    const root = asRecord(payload);
    const jobs = root?.jobs;
    if (!Array.isArray(jobs)) throw new Error('greenhouse: jobs is not an array');
    const meta = asRecord(root?.meta);
    return {
      total: typeof meta?.total === 'number' ? meta.total : jobs.length,
      jobs: jobs.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('greenhouse: job is not an object');
        const location = asRecord(job.location);
        return {
          id: String(job.id ?? job.absolute_url ?? ''),
          title: asString(job.title) ?? '',
          url: asString(job.absolute_url),
          location: asString(location?.name) ?? pickLocation(job.location),
          department: asString(job.department),
          updatedAt: epochToIso(job.updated_at),
          postedAt: epochToIso(job.updated_at),
        };
      }),
    };
  }

  if (vendor === 'ashby') {
    const root = asRecord(payload);
    const jobs = root?.jobs;
    if (!Array.isArray(jobs)) throw new Error('ashby: jobs is not an array');
    return {
      total: jobs.length,
      jobs: jobs.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('ashby: job is not an object');
        return {
          id: String(job.id ?? job.jobUrl ?? ''),
          title: asString(job.title) ?? '',
          url: asString(job.jobUrl) ?? asString(job.applyUrl) ?? `https://jobs.ashbyhq.com/${encodeURIComponent(token)}/${encodeURIComponent(String(job.id ?? ''))}`,
          location: pickLocation(job.location) ?? asString(job.locationName),
          department: asString(job.department) ?? asString(job.team),
          updatedAt: epochToIso(job.updatedAt ?? job.publishedAt),
          postedAt: epochToIso(job.publishedAt),
        };
      }),
    };
  }

  if (vendor === 'lever') {
    if (!Array.isArray(payload)) throw new Error('lever: payload is not an array');
    return {
      total: payload.length,
      jobs: payload.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('lever: posting is not an object');
        const categories = asRecord(job.categories);
        return {
          id: String(job.id ?? job.hostedUrl ?? ''),
          title: asString(job.text) ?? asString(job.title) ?? '',
          url: asString(job.hostedUrl) ?? asString(job.applyUrl),
          location: pickLocation(categories?.location) ?? asString(job.location),
          department: asString(categories?.department) ?? asString(categories?.team),
          updatedAt: epochToIso(job.updatedAt ?? job.createdAt),
          postedAt: epochToIso(job.createdAt),
        };
      }),
    };
  }

  if (vendor === 'workday') {
    const root = asRecord(payload);
    const postings = root?.jobPostings;
    if (!Array.isArray(postings)) throw new Error('workday: jobPostings is not an array');
    const [hostPart, site = 'External'] = token.split('/');
    const fullHost = hostPart.includes('myworkdayjobs.com') ? hostPart : `${hostPart}.myworkdayjobs.com`;
    return {
      total: typeof root?.total === 'number' ? root.total : postings.length,
      jobs: postings.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('workday: jobPosting is not an object');
        const externalPath = asString(job.externalPath);
        const bulletFields = Array.isArray(job.bulletFields) ? job.bulletFields.map(String) : [];
        return {
          id: bulletFields[0] || externalPath || asString(job.title) || '',
          title: asString(job.title) ?? '',
          url: externalPath ? `https://${fullHost}/${site}${externalPath}` : null,
          location: asString(job.locationsText),
          department: null,
          updatedAt: asString(job.postedOn),
          postedAt: asString(job.postedOn),
        };
      }),
    };
  }

  if (vendor === 'smartrecruiters') {
    const root = asRecord(payload);
    const content = root?.content;
    if (!Array.isArray(content)) throw new Error('smartrecruiters: content is not an array');
    return {
      total: typeof root?.totalFound === 'number' ? root.totalFound : content.length,
      jobs: content.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('smartrecruiters: item is not an object');
        const dept = asRecord(job.department);
        const id = String(job.id ?? job.uuid ?? '');
        return {
          id,
          title: asString(job.name) ?? asString(job.title) ?? '',
          url: id ? `https://jobs.smartrecruiters.com/${encodeURIComponent(token)}/${encodeURIComponent(id)}` : null,
          location: pickLocation(job.location),
          department: asString(dept?.label),
          updatedAt: epochToIso(job.releasedDate),
          postedAt: epochToIso(job.releasedDate),
        };
      }),
    };
  }

  if (vendor === 'oracle_hcm') {
    const root = asRecord(payload);
    const items = Array.isArray(root?.items) ? root.items : [];
    const first = asRecord(items[0]);
    const list = first?.requisitionList;
    if (!Array.isArray(list)) throw new Error('oracle_hcm: requisitionList is not an array');
    const [hostPart, site = 'CX_1'] = token.split('/');
    const fullHost = hostPart.includes('.') ? hostPart : `${hostPart}.fa.ocs.oraclecloud.com`;
    const total = typeof first?.TotalJobsCount === 'number' ? first.TotalJobsCount : list.length;
    return {
      total,
      jobs: list.map((item) => {
        const job = asRecord(item);
        if (!job) throw new Error('oracle_hcm: requisition is not an object');
        const id = String(job.Id ?? job.RequisitionNumber ?? '');
        return {
          id,
          title: asString(job.Title) ?? '',
          url: id ? `https://${fullHost}/hcmUI/CandidateExperience/en/sites/${encodeURIComponent(site)}/job/${encodeURIComponent(id)}` : null,
          location: asString(job.PrimaryLocation),
          department: asString(job.Organization) ?? asString(job.JobFamily),
          updatedAt: epochToIso(job.PostedDate),
          postedAt: epochToIso(job.PostedDate),
        };
      }),
    };
  }

  if (vendor === 'jibe') {
    const root = asRecord(payload);
    const jobs = root?.jobs;
    if (!Array.isArray(jobs)) throw new Error('jibe: jobs is not an array');
    return {
      total: typeof root?.totalCount === 'number' ? root.totalCount : jobs.length,
      jobs: jobs.map((item) => {
        const wrapper = asRecord(item);
        const job = asRecord(wrapper?.data) ?? wrapper;
        if (!job) throw new Error('jibe: job is not an object');
        const locs = [asString(job.city), asString(job.state), asString(job.country)].filter(Boolean);
        return {
          id: String(job.req_id ?? job.slug ?? job.id ?? ''),
          title: asString(job.title) ?? '',
          url: asString(job.meta_data && asRecord(job.meta_data)?.canonical_url) ?? asString(job.apply_url),
          location: asString(job.full_location) ?? (locs.length ? locs.join(', ') : asString(job.location_name)),
          department: asString(job.department) ?? (Array.isArray(job.categories) ? asString(asRecord(job.categories[0])?.name) : null),
          updatedAt: epochToIso(job.update_date ?? job.posted_date),
          postedAt: epochToIso(job.posted_date ?? job.create_date),
        };
      }),
    };
  }

  // eightfold
  const root = asRecord(payload);
  const data = asRecord(root?.data);
  const positions = data?.positions ?? root?.positions;
  if (!Array.isArray(positions)) throw new Error('eightfold: positions is not an array');
  const total = typeof data?.count === 'number' ? data.count : typeof root?.count === 'number' ? root.count : positions.length;
  return {
    total,
    jobs: positions.map((item) => {
      const job = asRecord(item);
      if (!job) throw new Error('eightfold: position is not an object');
      const locations = Array.isArray(job.locations) ? job.locations.filter((x): x is string => typeof x === 'string') : [];
      return {
        id: String(job.id ?? job.displayJobId ?? ''),
        title: asString(job.name) ?? asString(job.title) ?? '',
        url: asString(job.canonicalPositionUrl) ?? asString(job.positionUrl),
        location: locations[0] ?? asString(job.location),
        department: asString(job.department),
        updatedAt: epochToIso(job.t_update ?? job.postedTs),
        postedAt: epochToIso(job.postedTs ?? job.t_create),
      };
    }),
  };
}

export function summarizeBoard(
  vendor: Vendor,
  token: string,
  parsed: ParsedBoard,
  httpStatus: number,
  robots: RobotsCheck | null,
  options?: { regionScope?: 'legacy' | 'x2' },
): ProbeResult {
  const regionCheck = options?.regionScope === 'x2' ? isX2TargetRegion : isTargetRegion;
  const targetJobs = parsed.jobs.filter((job) => regionCheck(job.location));
  const sample = parsed.jobs.slice(0, 5).map((job) => ({
    id: job.id,
    title: job.title.slice(0, 160),
    url: job.url,
    location: job.location,
    targetRegion: regionCheck(job.location),
  }));

  let status: ProbeStatus = 'active';
  let reason = 'ok';
  if (parsed.total === 0 || parsed.jobs.length === 0) {
    status = 'quarantined';
    reason = 'empty_board';
  } else if (targetJobs.length === 0) {
    status = 'quarantined';
    reason = 'no_target_region_in_sample';
  }

  return {
    vendor,
    token,
    status,
    reason,
    httpStatus,
    postingCount: parsed.total,
    postingCountIsLowerBound: vendor === 'lever',
    sampleCount: parsed.jobs.length,
    targetCount: targetJobs.length,
    targetRatio: parsed.jobs.length ? Math.round((targetJobs.length / parsed.jobs.length) * 10000) / 10000 : 0,
    robots,
    sample,
    error: null,
    durationMs: 0,
    fetchedAt: new Date().toISOString(),
    listOnly: true,
  };
}
