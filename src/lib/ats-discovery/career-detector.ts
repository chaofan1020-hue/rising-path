/**
 * X2-2 Enterprise ATS Career Page & URL Detector (11 Direct-Employer ATS Vendors).
 *
 * Detects official ATS endpoints from employer career URLs, redirect targets,
 * and HTML links/iframes/scripts without relying on third-party aggregators.
 *
 * Supported ATS vendors (11):
 *   1. greenhouse       (boards.greenhouse.io / job-boards.greenhouse.io)
 *   2. lever            (jobs.lever.co / jobs.eu.lever.co)
 *   3. ashby            (jobs.ashbyhq.com)
 *   4. workday          (<tenant>.wd<N>.myworkdayjobs.com/<site>)
 *   5. smartrecruiters  (jobs.smartrecruiters.com / careers.smartrecruiters.com)
 *   6. oracle_hcm       (<host>.fa.<dc>.oraclecloud.com/hcmUI/CandidateExperience/.../sites/<site>)
 *   7. phenom           (phApp / eagerLoadRefineSearch / phenompeople)
 *   8. icims            (careers-<co>.icims.com / <co>.icims.com)
 *   9. taleo            (<tenant>.taleo.net/careersection/<section>)
 *  10. jibe             (jibeapply.com / /api/jobs jibe payload)
 *  11. eightfold        (<co>.eightfold.ai/careers / /api/pcsx/search)
 */

export type DetectedAtsVendor =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workday'
  | 'smartrecruiters'
  | 'oracle_hcm'
  | 'phenom'
  | 'icims'
  | 'taleo'
  | 'jibe'
  | 'eightfold';

export interface DetectedAtsSource {
  vendor: DetectedAtsVendor;
  /** Canonical board/tenant key used for deduplication (e.g. `stripe`, `asml.wd3/asmlext1`, `AbbVie`). */
  token: string;
  /** Canonical public career board URL. */
  sourceUrl: string;
  /** Direct API URL if deterministically known (for JSON probing). */
  apiUrl: string | null;
  /** Upstream collector `connector_config` JSON ready for `companies` / `company_sources`. */
  connectorConfig: Record<string, unknown>;
  /** Where the match came from (`url`, `html_link`, `html_script`). */
  evidence: 'url' | 'html_link' | 'html_script';
}

const GENERIC_PATH_SEGMENTS = new Set([
  'jobs', 'job', 'careers', 'career', 'en', 'en-us', 'en-gb', 'de-de', 'fr-fr', 'nl-nl', 'ja-jp',
  'apply', 'search', 'search-results', 'login', 'userhome', 'embed', 'job_board',
]);

function isLocaleSegment(seg: string): boolean {
  return /^[a-z]{2}[-_][A-Za-z]{2}$/.test(seg);
}

/**
 * D9 Target Markets: North America (US/CA), Europe (UK/DE/FR/NL/IE/CH/Nordics/etc.),
 * Oceania (AU/NZ), and Asian Hubs (JP/KR/SG). Mainland China is intentionally excluded
 * per D9 (deferred).
 */
const X2_TARGET_PATTERNS: RegExp[] = [
  // North America (US + Canada + 2-letter US states)
  /\b(north america|united states|usa|u\.s\.a?\.?|us|canada|ontario|british columbia|alberta|quebec|new york|san francisco|los angeles|seattle|chicago|boston|austin|dallas|houston|atlanta|denver|miami|philadelphia|washington|palo alto|mountain view|san jose|sunnyvale|santa clara|redmond|menlo park|cupertino|cambridge|raleigh|charlotte|san diego|phoenix|minneapolis|detroit|pittsburgh|toronto|vancouver|montreal|ottawa|calgary|waterloo)\b/i,
  /,\s*(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|ON|BC|QC|AB)\b/,
  // Europe (UK + EU + CH + Nordics)
  /\b(united kingdom|u\.k\.?|uk|england|scotland|wales|london|manchester|edinburgh|cambridge|oxford|bristol|birmingham|leeds|glasgow|belfast|germany|deutschland|berlin|munich|münchen|frankfurt|hamburg|stuttgart|düsseldorf|cologne|köln|france|paris|lyon|toulouse|netherlands|nederland|amsterdam|rotterdam|eindhoven|utrecht|the hague|ireland|dublin|cork|galway|switzerland|zurich|zürich|geneva|basel|bern|lausanne|sweden|stockholm|gothenburg|malmö|denmark|copenhagen|norway|oslo|finland|helsinki|spain|madrid|barcelona|italy|milan|milano|rome|turin|poland|warsaw|krakow|kraków|wroclaw|gdansk|belgium|brussels|antwerp|austria|vienna|wien|portugal|lisbon|porto|czech|prague|luxembourg|europe|emea)\b/i,
  // Oceania (Australia + New Zealand)
  /\b(australia|anz|sydney|melbourne|brisbane|perth|adelaide|canberra|new zealand|auckland|wellington|christchurch)\b/i,
  // Asian Hubs (Japan / South Korea / Singapore)
  /\b(japan|tokyo|osaka|yokohama|fukuoka|kyoto|nagoya|south korea|korea|seoul|pangyo|busan|incheon|singapore)\b/i,
];

export function isX2TargetRegion(location?: string | null, country?: string | null): boolean {
  const combined = `${location ?? ''} ${country ?? ''}`.trim();
  if (!combined) return false;
  return X2_TARGET_PATTERNS.some((re) => re.test(combined));
}

function cleanUrl(raw: string): URL | null {
  try {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('javascript:') || trimmed.startsWith('mailto:')) return null;
    return new URL(trimmed);
  } catch {
    return null;
  }
}

/**
 * Deterministically classify a single URL into one of the 11 supported ATS vendors.
 */
export function detectAtsFromUrl(rawUrl: string, evidence: 'url' | 'html_link' | 'html_script' = 'url'): DetectedAtsSource | null {
  const url = cleanUrl(rawUrl);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const pathParts = url.pathname.split('/').filter(Boolean);

  // 1. Greenhouse
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io' || host === 'boards.eu.greenhouse.io' || host === 'job-boards.eu.greenhouse.io') {
    if (pathParts[0]?.toLowerCase() === 'embed') {
      const forParam = url.searchParams.get('for')?.trim();
      if (forParam && /^[A-Za-z0-9_.-]{2,80}$/.test(forParam)) {
        return {
          vendor: 'greenhouse',
          token: forParam,
          sourceUrl: `https://boards.greenhouse.io/${forParam}`,
          apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(forParam)}/jobs?content=false`,
          connectorConfig: { board_token: forParam },
          evidence,
        };
      }
      return null;
    }
    const token = pathParts.find((p) => !GENERIC_PATH_SEGMENTS.has(p.toLowerCase()));
    if (token && /^[A-Za-z0-9_.-]{2,80}$/.test(token)) {
      return {
        vendor: 'greenhouse',
        token,
        sourceUrl: `https://boards.greenhouse.io/${token}`,
        apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=false`,
        connectorConfig: { board_token: token },
        evidence,
      };
    }
    return null;
  }
  if (host === 'boards-api.greenhouse.io' && pathParts[0] === 'v1' && pathParts[1] === 'boards' && pathParts[2]) {
    const token = pathParts[2];
    return {
      vendor: 'greenhouse',
      token,
      sourceUrl: `https://boards.greenhouse.io/${token}`,
      apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=false`,
      connectorConfig: { board_token: token },
      evidence,
    };
  }

  // 2. Lever
  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const token = pathParts.find((p) => !GENERIC_PATH_SEGMENTS.has(p.toLowerCase()));
    if (token && /^[A-Za-z0-9_.-]{2,80}$/.test(token)) {
      const apiHost = host === 'jobs.eu.lever.co' ? 'api.eu.lever.co' : 'api.lever.co';
      return {
        vendor: 'lever',
        token,
        sourceUrl: `https://${host}/${token}`,
        apiUrl: `https://${apiHost}/v0/postings/${encodeURIComponent(token)}?mode=json`,
        connectorConfig: { site: token, ...(host.includes('.eu.') ? { api_host: apiHost } : {}) },
        evidence,
      };
    }
    return null;
  }

  // 3. Ashby
  if (host === 'jobs.ashbyhq.com') {
    const token = pathParts.find((p) => !GENERIC_PATH_SEGMENTS.has(p.toLowerCase()));
    if (token && /^[A-Za-z0-9_.-]{2,80}$/.test(token)) {
      return {
        vendor: 'ashby',
        token,
        sourceUrl: `https://jobs.ashbyhq.com/${token}`,
        apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`,
        connectorConfig: { board_name: token },
        evidence,
      };
    }
    return null;
  }

  // 4. Workday (<tenant>.wd<N>.myworkdayjobs.com[/<locale>]/<site>)
  const wdMatch = /^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/.exec(host);
  if (wdMatch) {
    const tenant = wdMatch[1];
    const wdCluster = wdMatch[2];
    const cleanParts = [...pathParts];
    // Handle /wday/cxs/<tenant>/<site>/jobs directly
    if (cleanParts[0] === 'wday' && cleanParts[1] === 'cxs' && cleanParts[3]) {
      const site = cleanParts[3];
      return {
        vendor: 'workday',
        token: `${tenant}.${wdCluster}/${site}`,
        sourceUrl: `https://${host}/${site}`,
        apiUrl: `https://${host}/wday/cxs/${tenant}/${site}/jobs`,
        connectorConfig: { api_url: `https://${host}/wday/cxs/${tenant}/${site}/jobs` },
        evidence,
      };
    }
    if (cleanParts.length > 0 && isLocaleSegment(cleanParts[0])) {
      cleanParts.shift();
    }
    while (cleanParts.length > 1 && /^(login|userhome|job|jobs|details|apply)$/i.test(cleanParts[cleanParts.length - 1])) {
      cleanParts.pop();
    }
    // If path has `/<site>/job/...`, keep first segment as site
    const jobIdx = cleanParts.findIndex((p) => p.toLowerCase() === 'job' || p.toLowerCase() === 'details');
    const site = jobIdx > 0 ? cleanParts[0] : cleanParts[0];
    if (site && /^[A-Za-z0-9_.-]{1,80}$/.test(site) && !/^(login|userhome)$/i.test(site)) {
      const apiUrl = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;
      return {
        vendor: 'workday',
        token: `${tenant}.${wdCluster}/${site}`,
        sourceUrl: `https://${host}/${site}`,
        apiUrl,
        connectorConfig: { api_url: apiUrl },
        evidence,
      };
    }
    return null;
  }

  // 5. SmartRecruiters
  if (host === 'jobs.smartrecruiters.com' || host === 'careers.smartrecruiters.com') {
    const token = pathParts.find((p) => !GENERIC_PATH_SEGMENTS.has(p.toLowerCase()) && /^[A-Za-z][A-Za-z0-9_-]{1,79}$/.test(p));
    if (token) {
      return {
        vendor: 'smartrecruiters',
        token,
        sourceUrl: `https://jobs.smartrecruiters.com/${token}`,
        apiUrl: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100`,
        connectorConfig: { company_identifier: token },
        evidence,
      };
    }
    return null;
  }
  if (host === 'api.smartrecruiters.com' && pathParts[0] === 'v1' && pathParts[1] === 'companies' && pathParts[2]) {
    const token = pathParts[2];
    return {
      vendor: 'smartrecruiters',
      token,
      sourceUrl: `https://jobs.smartrecruiters.com/${token}`,
      apiUrl: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100`,
      connectorConfig: { company_identifier: token },
      evidence,
    };
  }

  // 6. Oracle Cloud HCM Recruiting (<tenant>.fa.<dc>.oraclecloud.com/hcmUI/CandidateExperience/<lang>/sites/<site>)
  if (/\.fa\.[a-z0-9-]+\.oraclecloud\.com$/.test(host) || /\.fa\.ocs\.oraclecloud\.com$/.test(host)) {
    const sitesIdx = pathParts.findIndex((p) => p.toLowerCase() === 'sites');
    const siteNumber = sitesIdx >= 0 && pathParts[sitesIdx + 1] ? pathParts[sitesIdx + 1] : 'CX_1';
    const langIdx = pathParts.findIndex((p) => p.toLowerCase() === 'candidateexperience');
    const lang = langIdx >= 0 && pathParts[langIdx + 1] && /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(pathParts[langIdx + 1])
      ? pathParts[langIdx + 1]
      : 'en';
    const apiBaseUrl = `https://${host}`;
    const apiUrl = `${apiBaseUrl}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${encodeURIComponent(siteNumber)},facetsList=LOCATIONS,limit=25,offset=0`;
    return {
      vendor: 'oracle_hcm',
      token: `${host.split('.')[0]}/${siteNumber}`,
      sourceUrl: `${apiBaseUrl}/hcmUI/CandidateExperience/${lang}/sites/${siteNumber}`,
      apiUrl,
      connectorConfig: {
        api_base_url: apiBaseUrl,
        site_number: siteNumber,
        language: lang,
      },
      evidence,
    };
  }

  // 7. Eightfold AI (<company>.eightfold.ai/careers or custom /api/pcsx/search)
  if (host.endsWith('.eightfold.ai') && host !== 'eightfold.ai' && host !== 'www.eightfold.ai') {
    const tenant = host.replace(/\.eightfold\.ai$/, '');
    const domain = url.searchParams.get('domain') || `${tenant}.com`;
    const apiUrl = `https://${host}/api/pcsx/search?domain=${encodeURIComponent(domain)}&num=20&start=0`;
    return {
      vendor: 'eightfold',
      token: tenant,
      sourceUrl: `https://${host}/careers`,
      apiUrl,
      connectorConfig: {
        api_host: host,
        api_url: `https://${host}/api/pcsx/search`,
        domain,
      },
      evidence,
    };
  }

  // 8. iCIMS (careers-<co>.icims.com / <co>.icims.com)
  if (host.endsWith('.icims.com') && host !== 'icims.com' && host !== 'www.icims.com') {
    const tenant = host.replace(/\.icims\.com$/, '');
    return {
      vendor: 'icims',
      token: tenant,
      sourceUrl: `https://${host}/jobs/search?ss=1`,
      apiUrl: null,
      connectorConfig: { host },
      evidence,
    };
  }

  // 9. Taleo (<tenant>.taleo.net/careersection/<section>/jobsearch.ftl)
  if (host.endsWith('.taleo.net') && host !== 'taleo.net') {
    const tenant = host.split('.')[0];
    const csIdx = pathParts.findIndex((p) => p.toLowerCase() === 'careersection');
    const section = csIdx >= 0 && pathParts[csIdx + 1] ? pathParts[csIdx + 1] : 'ex';
    return {
      vendor: 'taleo',
      token: `${tenant}/${section}`,
      sourceUrl: `https://${host}/careersection/${section}/jobsearch.ftl`,
      apiUrl: null,
      connectorConfig: { host, section },
      evidence,
    };
  }

  // 10. Jibe (jibeapply.com)
  if (host.endsWith('.jibeapply.com') || host === 'jibeapply.com') {
    const tenant = host.split('.')[0];
    return {
      vendor: 'jibe',
      token: tenant,
      sourceUrl: `https://${host}/jobs`,
      apiUrl: `https://${host}/api/jobs?page=1&limit=20`,
      connectorConfig: {
        api_host: host,
        api_url: `https://${host}/api/jobs`,
      },
      evidence,
    };
  }

  // 11. Phenom People (hosted domain or phenompeople.com)
  if (host.endsWith('.phenompeople.com')) {
    const tenant = host.split('.')[0];
    return {
      vendor: 'phenom',
      token: tenant,
      sourceUrl: url.origin + url.pathname,
      apiUrl: null,
      connectorConfig: { host },
      evidence,
    };
  }

  return null;
}

const VENDOR_PRIORITY: Record<DetectedAtsVendor, number> = {
  workday: 1,
  smartrecruiters: 2,
  oracle_hcm: 3,
  greenhouse: 4,
  lever: 5,
  ashby: 6,
  eightfold: 7,
  jibe: 8,
  phenom: 9,
  icims: 10,
  taleo: 11,
};

/**
 * Scan a career page's final URL and HTML (links, iframes, embedded scripts/config)
 * and return deduplicated ATS endpoints sorted by priority.
 */
export function detectAtsFromCareerPage(pageUrl: string, html: string): DetectedAtsSource[] {
  const found = new Map<string, DetectedAtsSource>();
  const add = (item: DetectedAtsSource | null) => {
    if (!item) return;
    const key = `${item.vendor}:${item.token.toLowerCase()}`;
    if (!found.has(key)) {
      found.set(key, item);
    }
  };

  // 1. Final redirected URL itself
  add(detectAtsFromUrl(pageUrl, 'url'));

  const slice = html.slice(0, 600_000);

  // 2. <a href="...">, <iframe src="...">, <form action="...">
  const attrRe = /(?:href|src|action)=["'](https?:\/\/[^"'<>\s]+|\/[^"'<>\s]+)["']/gi;
  for (const m of slice.matchAll(attrRe)) {
    const raw = m[1];
    try {
      const resolved = new URL(raw, pageUrl).toString();
      add(detectAtsFromUrl(resolved, 'html_link'));
    } catch {
      // ignore malformed URL
    }
  }

  // 3. Inline script / JSON embedded ATS URLs (SPAs like Workday/Greenhouse/Oracle/Eightfold)
  const embeddedUrlRe = /https?:\/\/[A-Za-z0-9._-]+(?:\.(?:myworkdayjobs\.com|greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|oraclecloud\.com|eightfold\.ai|icims\.com|taleo\.net|jibeapply\.com|phenompeople\.com))\/[A-Za-z0-9_./?&=%-]*/gi;
  for (const m of slice.matchAll(embeddedUrlRe)) {
    add(detectAtsFromUrl(m[0], 'html_script'));
  }

  // 4. Custom-domain Phenom People fingerprint (`phApp.ddo`, `eagerLoadRefineSearch`, `phenompeople`)
  const parsedPage = cleanUrl(pageUrl);
  if (parsedPage) {
    const host = parsedPage.hostname.toLowerCase();
    const hasPhenomMarker =
      /\bphApp\s*\.|\beagerLoadRefineSearch\b|cdn\.phenompeople\.com|phenomtrack/i.test(slice);
    if (hasPhenomMarker && !found.has(`phenom:${host}`)) {
      const localeMatch = /\/([a-z]{2})\/([a-z]{2})\//i.exec(parsedPage.pathname);
      const prefix = localeMatch ? `/${localeMatch[1]}/${localeMatch[2]}` : '/global/en';
      add({
        vendor: 'phenom',
        token: host,
        sourceUrl: `${parsedPage.origin}${prefix}/search-results`,
        apiUrl: `${parsedPage.origin}/widgets`,
        connectorConfig: {
          host,
          detail_url_template: `${parsedPage.origin}${prefix}/job/{job_seq_no}`,
        },
        evidence: 'html_script',
      });
    }

    // 5. Custom-domain Eightfold fingerprint (`/api/pcsx/search`, `eightfold.ai`)
    const hasEightfoldMarker = /\/api\/pcsx\/search|eightfold\.ai\/|pcsx-careers/i.test(slice);
    if (hasEightfoldMarker && ![...found.values()].some((x) => x.vendor === 'eightfold')) {
      const rootDomain = host.replace(/^(?:careers|jobs|apply)\./, '');
      add({
        vendor: 'eightfold',
        token: host,
        sourceUrl: `${parsedPage.origin}/careers`,
        apiUrl: `${parsedPage.origin}/api/pcsx/search?domain=${encodeURIComponent(rootDomain)}&num=20&start=0`,
        connectorConfig: {
          api_host: host,
          api_url: `${parsedPage.origin}/api/pcsx/search`,
          domain: rootDomain,
        },
        evidence: 'html_script',
      });
    }

    // 6. Custom-domain Jibe fingerprint (`jibeapply.com`, `jibe-careers`, `/api/jobs` + `icims`)
    const hasJibeMarker = /jibeapply\.com|jibe-search|jibecdn\.com/i.test(slice);
    if (hasJibeMarker && ![...found.values()].some((x) => x.vendor === 'jibe')) {
      add({
        vendor: 'jibe',
        token: host,
        sourceUrl: `${parsedPage.origin}/jobs`,
        apiUrl: `${parsedPage.origin}/api/jobs?page=1&limit=20`,
        connectorConfig: {
          api_host: host,
          api_url: `${parsedPage.origin}/api/jobs`,
        },
        evidence: 'html_script',
      });
    }
  }

  return [...found.values()].sort(
    (a, b) => (VENDOR_PRIORITY[a.vendor] - VENDOR_PRIORITY[b.vendor]) || a.token.localeCompare(b.token),
  );
}
