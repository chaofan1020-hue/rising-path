import { lookup } from 'node:dns/promises';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';

// Default request budget for job/link fetches. A backlog drain can lower it via
// `JOB_FETCH_TIMEOUT_MS` (3–30s) so slow/unresponsive hosts cannot stall a whole
// batch; the steady-state worker keeps the 10s default. Timeouts classify as
// inconclusive and never change job lifecycle.
function fetchTimeoutMs(): number {
  const configured = Number(process.env.JOB_FETCH_TIMEOUT_MS);
  if (!Number.isFinite(configured)) return 10_000;
  return Math.min(Math.max(Math.round(configured), 3_000), 30_000);
}
const MAX_RESPONSE_BYTES = 1_000_000;
// Google Careers embeds the server-rendered job detail after a large app shell.
// Keep the default limit for every other host and allow only this exact public
// host a bounded 2 MB response so the detail evidence is not truncated.
const GOOGLE_MAX_RESPONSE_BYTES = 2_000_000;
const UBS_MAX_RESPONSE_BYTES = 2_000_000;
const MAX_REDIRECTS = 3;

export class ExternalFetchError extends Error {
  constructor(message: string, readonly status: number, readonly upstreamStatus?: number) {
    super(message);
    this.name = 'ExternalFetchError';
  }
}

export interface ExternalPageContent {
  title: string;
  content: string;
  url: string;
  httpStatus: number;
  metadata?: Record<string, unknown>;
}

interface ResolvedExternalUrl {
  url: URL;
  addresses: Array<{ address: string; family: 4 | 6 }>;
}

function isForbiddenIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [first, second, third] = parts;
  return first === 0
    || first === 10
    || first === 127
    || first >= 224
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 192 && second === 0)
    || (first === 192 && second === 2)
    || (first === 198 && (second === 18 || second === 19))
    || (first === 198 && second === 51 && third === 100)
    || (first === 203 && second === 0 && third === 113);
}

function isForbiddenIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  return normalized === '::'
    || normalized === '::1'
    || normalized.startsWith('::')
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
    || /^fe[89ab]/.test(normalized)
    || normalized.startsWith('ff')
    || normalized.startsWith('2001:db8');
}

export function isForbiddenExternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isForbiddenIpv4(address);
  if (family === 6) return isForbiddenIpv6(address);
  return true;
}

async function resolveExternalUrl(rawUrl: string): Promise<ResolvedExternalUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ExternalFetchError('URL 格式无效', 400);
  }

  if (url.protocol !== 'https:') {
    throw new ExternalFetchError('仅支持 HTTPS 链接', 400);
  }
  if (url.username || url.password || (url.port && url.port !== '443')) {
    throw new ExternalFetchError('URL 包含不允许的凭据或端口', 400);
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new ExternalFetchError('不允许访问本地地址', 400);
  }

  let addresses: Array<{ address: string; family: 4 | 6 }>;
  try {
    const resolved = await lookup(hostname, { all: true, verbatim: true });
    addresses = resolved
      .filter((item) => item.family === 4 || item.family === 6)
      .map((item) => ({ address: item.address, family: item.family as 4 | 6 }))
      .sort((left, right) => left.family - right.family);
  } catch {
    throw new ExternalFetchError('无法解析目标域名', 422);
  }

  if (!addresses.length || addresses.some(({ address }) => isForbiddenExternalAddress(address))) {
    throw new ExternalFetchError('目标地址不允许访问', 400);
  }

  return { url, addresses };
}

function requestPinnedHttps(
  url: URL,
  address: { address: string; family: 4 | 6 },
  extraHeaders: Record<string, string> = {},
  allowNonTextBody = false,
  maxResponseBytes = MAX_RESPONSE_BYTES,
): Promise<{
  statusCode: number;
  headers: Headers;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      callback();
    };

    const request = httpsRequest(url, {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
        'accept-encoding': 'identity',
        'accept-language': 'en-US,en;q=0.9',
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-site': 'none',
        'upgrade-insecure-requests': '1',
        // Workday and several modern ATS portals return an SPA redirect shell
        // to generic bot UAs but render their public job detail to browsers.
        // This remains a plain read-only GET with the same DNS pinning and
        // response limits; it only requests the candidate-visible variant.
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ...extraHeaders,
      },
      // We deliberately pin this request to a single DNS-validated address
      // to prevent DNS rebinding. Node's multi-address auto-selection expects
      // an array from `lookup`, which conflicts with that pinned callback.
      autoSelectFamily: false,
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
    } as RequestOptions, (response) => {
      const statusCode = response.statusCode || 0;
      const contentType = response.headers['content-type'] || '';
      const isRedirect = [301, 302, 303, 307, 308].includes(statusCode);
      if (!isRedirect && statusCode >= 200 && statusCode < 300 && !allowNonTextBody && !/^(text\/|application\/(json|xml|xhtml\+xml))/i.test(contentType)) {
        response.resume();
        finish(() => reject(new ExternalFetchError('目标内容不是可读取的文本页面', 422)));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > maxResponseBytes) {
          response.destroy();
          finish(() => reject(new ExternalFetchError(`目标响应超过 ${Math.round(maxResponseBytes / 1_000_000)}MB 限制`, 413)));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', (error: NodeJS.ErrnoException) => {
        const reason = error.code || 'response_error';
        finish(() => reject(new ExternalFetchError(`读取目标响应失败 (${reason})`, 422)));
      });
      response.on('end', () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (Array.isArray(value)) headers.set(name, value.join(', '));
          else if (value !== undefined) headers.set(name, value);
        }
        finish(() => resolve({ statusCode, headers, body: Buffer.concat(chunks) }));
      });
    });

    request.setTimeout(fetchTimeoutMs(), () => {
      request.destroy(new Error('request timeout'));
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      // Persist a stable transport code so the lifecycle worker can distinguish
      // a portal challenge from a production egress or TLS configuration issue.
      const reason = error.code || 'request_error';
      finish(() => reject(new ExternalFetchError(`请求目标页面失败 (${reason})`, 422)));
    });
    request.end();
  });
}

function htmlToText(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/(?:p|div|section|article|header|footer|h[1-6]|li|tr|blockquote)\s*>/gi, '\n')
    .replace(/<\s*(?:li|tr)\b[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractTitle(value: string): string {
  const match = value.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? htmlToText(match[1]).slice(0, 500) : '';
}

function isSpaRedirectShell(value: string): boolean {
  const normalized = value.trim();
  return normalized.startsWith('{') && normalized.endsWith('}')
    && /"(?:widget|externalSpa)"\s*:/.test(normalized);
}

/** Build the public CXS detail URL for Workday paths with or without a locale segment. */
export function buildWorkdayCxsDetailUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    const parts = url.pathname.split('/').filter(Boolean);
    const jobIndex = parts.findIndex((part) => part.toLowerCase() === 'job');
    if (jobIndex < 1 || jobIndex === parts.length - 1) return null;
    const hostLower = url.hostname.toLowerCase();
    const isWorkdaySite = /^wd\d+\.myworkdaysite\.com$/.test(hostLower);
    const tenant = isWorkdaySite && parts[0]?.toLowerCase() === 'recruiting' && parts.length >= 3
      ? parts[1]
      : hostLower.split('.')[0];
    const site = parts[jobIndex - 1];
    const slugParts = parts.slice(jobIndex + 1);
    if (slugParts.at(-1)?.toLowerCase() === 'apply') slugParts.pop();
    const slug = slugParts.join('/');
    return tenant && site && slug ? `${url.origin}/wday/cxs/${tenant}/${site}/job/${slug}` : null;
  } catch {
    return null;
  }
}

/**
 * Same CXS detail endpoint, but also reachable through the tenant's
 * `myworkdaysite.com` front door — a separate Cloudflare zone from
 * `myworkdayjobs.com`. The jobs zone answers non-browser clients with
 * `429 cf-mitigated: challenge`; the site zone serves the identical
 * tenant/site/slug JSON with no challenge. Keep the official origin first so
 * behavior only changes when the public host is actually throttled.
 */
export function buildWorkdayCxsDetailUrls(rawUrl: string): string[] {
  const primary = buildWorkdayCxsDetailUrl(rawUrl);
  if (!primary) return [];
  const urls = [primary];
  try {
    const url = new URL(primary);
    const host = url.hostname.toLowerCase();
    const match = host.match(/^[a-z0-9-]+\.(wd\d+)\.myworkdayjobs\.com$/);
    if (match) {
      const frontDoor = new URL(primary);
      frontDoor.hostname = `${match[1]}.myworkdaysite.com`;
      urls.push(frontDoor.toString());
    }
  } catch {
    // Keep the official origin when the rewrite is unavailable.
  }
  return urls;
}

function decodeHtmlAttribute(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function decodeResponseBody(body: Buffer, contentType: string | null): string {
  const declared = contentType?.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1]?.toLowerCase();
  const hasUtf8Bom = body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf;
  const hasUtf16LeBom = body.length >= 2 && body[0] === 0xff && body[1] === 0xfe;
  const hasUtf16BeBom = body.length >= 2 && body[0] === 0xfe && body[1] === 0xff;
  const label = hasUtf8Bom
    ? 'utf-8'
    : hasUtf16LeBom
      ? 'utf-16le'
      : hasUtf16BeBom
        ? 'utf-16be'
        : declared === 'gb2312' || declared === 'gbk'
          ? 'gb18030'
          : declared === 'latin1' || declared === 'iso-8859-1'
            ? 'windows-1252'
            : declared || 'utf-8';
  try {
    return new TextDecoder(label, { fatal: false }).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

export function extractPageMetadata(value: string): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  const metaPattern = /<meta\b[^>]*>/gi;
  for (const match of value.matchAll(metaPattern)) {
    const tag = match[0];
    const keyMatch = /(?:name|property|itemprop)\s*=\s*["']([^"']+)["']/i.exec(tag);
    const contentMatch = /content\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!keyMatch || !contentMatch) continue;
    const key = keyMatch[1].trim();
    const content = decodeHtmlAttribute(contentMatch[1].trim());
    if (/(deadline|closing|close|expire|expiration|expiry|valid.?through)/i.test(key)) {
      metadata[key] = content;
    }
  }

  const timePattern = /<time\b([^>]*)datetime\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/time>/gi;
  for (const match of value.matchAll(timePattern)) {
    const label = htmlToText(match[3]);
    if (/(deadline|closing|close|expire|expiration|expiry|截止|申请)/i.test(label)) {
      metadata.deadline = decodeHtmlAttribute(match[2].trim());
    }
  }

  const jsonLdPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const structuredData: unknown[] = [];
  for (const match of value.matchAll(jsonLdPattern)) {
    if (!/type\s*=\s*["']application\/ld\+json["']/i.test(match[1])) continue;
    const body = match[2].trim();
    if (!body) continue;
    let parsed: unknown | null = null;
    try {
      parsed = JSON.parse(body) as unknown;
    } catch {
      // Some portals embed HTML entities (e.g. &quot; inside a nested HTML
      // attribute) that make naive JSON.parse fail on the raw body; decode
      // entities and retry before giving up on the structured data.
      try {
        parsed = JSON.parse(decodeHtmlAttribute(body)) as unknown;
      } catch {
        // Visible text remains available for these portals.
      }
    }
    if (parsed !== null) structuredData.push(parsed);
  }
  if (structuredData.length > 0) metadata.structured_data = structuredData;

  // Fallback for SAP SuccessFactors RMK (Jobs2Web) portals that render microdata
  // (`itemtype="http://schema.org/JobPosting"` + `itemprop="description"` /
  // `class="jobdescription"`) instead of JSON-LD. Extracting the balanced
  // description element prevents full-page cookie banners, language switchers,
  // and search forms from ever being treated as the official job description.
  if (!hasJobPostingStructuredData(metadata.structured_data)) {
    const sfPosting = extractSuccessFactorsPosting(value);
    if (sfPosting) {
      metadata.structured_data = [...structuredData, sfPosting];
    }
  }
  return metadata;
}

/**
 * Extract the inner HTML of the first HTML element matching `openTagPattern`,
 * tracking nested same-tag depth so nested `<span>` or `<div>` elements never
 * truncate the description prematurely.
 */
function extractBalancedTagInnerHtml(html: string, openTagPattern: RegExp): string | null {
  const startMatch = openTagPattern.exec(html);
  if (!startMatch || startMatch.index == null) return null;
  const tagName = startMatch[1].toLowerCase();
  const contentStart = startMatch.index + startMatch[0].length;
  const tokenRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, 'gi');
  tokenRe.lastIndex = contentStart;
  let depth = 1;
  let token: RegExpExecArray | null;
  while ((token = tokenRe.exec(html)) !== null) {
    const full = token[0];
    if (token[1]) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(contentStart, token.index);
      }
    } else if (!full.endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
}

function extractSuccessFactorsPosting(html: string): Record<string, unknown> | null {
  const isSuccessFactors = /data-careersite-propertyid\s*=|class="[^"]*\b(?:jobDisplayShell|jobdescription|rtltextaligneligible)\b|itemtype="https?:\/\/schema\.org\/JobPosting"/i.test(html);
  if (!isSuccessFactors) return null;

  const descInner = extractBalancedTagInnerHtml(
    html,
    /<(span|div|section)\b[^>]*class="[^"]*\bjobdescription\b[^"]*"[^>]*>/i,
  ) || extractBalancedTagInnerHtml(
    html,
    /<(span|div|section)\b[^>]*data-careersite-propertyid="description"[^>]*>/i,
  ) || extractBalancedTagInnerHtml(
    html,
    /<(span|div|section)\b[^>]*itemprop="description"[^>]*>/i,
  );
  if (!descInner) return null;
  const description = htmlToText(descInner);
  const isCjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(description);
  if (description.length < (isCjk ? 40 : 80)) return null;

  const titleInner = extractBalancedTagInnerHtml(
    html,
    /<(span|div|h1|h2)\b[^>]*data-careersite-propertyid="title"[^>]*>/i,
  ) || extractBalancedTagInnerHtml(
    html,
    /<(span|div|h1|h2)\b[^>]*itemprop="title"[^>]*>/i,
  );
  const title = titleInner ? htmlToText(titleInner).replace(/\s+/g, ' ').trim().slice(0, 220) : '';

  const metaVal = (prop: string): string | null => {
    const m = html.match(new RegExp(`<meta\\b[^>]*itemprop=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i'))
      || html.match(new RegExp(`<meta\\b[^>]*content=["']([^"']+)["'][^>]*itemprop=["']${prop}["']`, 'i'));
    return m?.[1] ? decodeHtmlAttribute(m[1]).trim() : null;
  };

  let location: string | null = null;
  const geoInner = extractBalancedTagInnerHtml(
    html,
    /<(span|div|p)\b[^>]*class="[^"]*\bjobGeoLocation\b[^"]*"[^>]*>/i,
  );
  if (geoInner) {
    const cleaned = htmlToText(geoInner).replace(/\s+/g, ' ').trim().replace(/^[,;|\s-]+|[,;|\s-]+$/g, '');
    if (cleaned && cleaned.length <= 200) location = cleaned;
  }
  if (!location) {
    const parts = [metaVal('addressLocality'), metaVal('addressRegion'), metaVal('addressCountry')]
      .filter((v): v is string => Boolean(v && v.trim()));
    if (parts.length > 0) {
      location = [...new Set(parts)].join(', ');
    } else {
      location = metaVal('streetAddress');
    }
  }
  if (!location) {
    const locInner = extractBalancedTagInnerHtml(
      html,
      /<(span|div|p)\b[^>]*data-careersite-propertyid="location"[^>]*>/i,
    );
    if (locInner) {
      const cleaned = htmlToText(locInner).replace(/\s+/g, ' ').trim().replace(/^[,;|\s-]+|[,;|\s-]+$/g, '');
      if (cleaned && cleaned.length <= 200 && !/^(?:all|select|search)\b/i.test(cleaned)) {
        location = cleaned;
      }
    }
  }
  if (!location) {
    const labelMatch = html.match(
      /(?:(?:Job|Work)\s+)?(?:Location|地点|Standort|Lieu|Localisation|Ubicación|勤務地)\s*[:：]\s*<\/(?:span|div|b|strong|dt|th|label)>\s*<(?:span|div|dd|td|p)[^>]*>([\s\S]{1,260}?)<\/(?:span|div|dd|td|p)>/i,
    );
    if (labelMatch?.[1]) {
      const cleaned = htmlToText(labelMatch[1]).replace(/\s+/g, ' ').trim().replace(/^[,;|\s-]+|[,;|\s-]+$/g, '');
      if (cleaned && cleaned.length <= 200 && !/^(?:all|select|search)\b/i.test(cleaned)) {
        location = cleaned;
      }
    }
  }

  const datePosted = metaVal('datePosted');

  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    ...(title ? { title } : {}),
    description,
    ...(location ? { jobLocation: location } : {}),
    ...(datePosted ? { datePosted } : {}),
    source: 'successfactors_rmk_html',
  };
}

function extractJsonArrayAfterMarker(source: string, marker: string): unknown[] | null {
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) return null;
  const openIndex = source.indexOf('[', markerIndex + marker.length);
  if (openIndex < 0) return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(source.slice(openIndex, index + 1)) as unknown[]; } catch { return null; }
      }
    }
  }
  return null;
}

function extractBrassRingQuestions(value: string): Array<Record<string, unknown>> | null {
  // BrassRing embeds the public job payload in a JSON-valued HTML attribute.
  // Decode entities first, then isolate only JobDetailQuestions so the large
  // branding/configuration shell is never exposed to downstream parsers.
  const decoded = decodeHtmlAttribute(value);
  const questions = extractJsonArrayAfterMarker(decoded, '"JobDetailQuestions":');
  if (!Array.isArray(questions)) return null;
  return questions.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)));
}

function cookieHeader(value: string | null): string | null {
  if (!value) return null;
  const cookies: string[] = [];
  const cookiePattern = /(?:^|,\s*)(jobs|jssid|AWSALBAPP-\d+)=([^;,]*)/gi;
  for (const match of value.matchAll(cookiePattern)) cookies.push(`${match[1]}=${match[2]}`);
  return cookies.length > 0 ? cookies.join('; ') : null;
}

function appleJobNumber(rawUrl: URL): string | null {
  if (rawUrl.hostname.toLowerCase() !== 'jobs.apple.com') return null;
  const match = rawUrl.pathname.match(/\/details\/(\d+)(?:\/|$)/i);
  return match?.[1] || null;
}

function hasJobPostingStructuredData(value: unknown): boolean {
  const records = Array.isArray(value) ? value : [value];
  return records.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const record = item as Record<string, unknown>;
    const type = record['@type'];
    return Array.isArray(type)
      ? type.some((entry) => String(entry).toLowerCase() === 'jobposting')
      : String(type || '').toLowerCase() === 'jobposting';
  });
}

async function fetchAppleStructuredData(
  pageUrl: URL,
  address: { address: string; family: 4 | 6 },
): Promise<Record<string, unknown> | null> {
  const jobNumber = appleJobNumber(pageUrl);
  if (!jobNumber) return null;
  const commonHeaders = {
    accept: 'application/json, text/plain, */*',
    referer: pageUrl.toString(),
    origin: pageUrl.origin,
  };
  const csrf = await requestPinnedHttps(new URL('/api/v1/CSRFToken', pageUrl.origin), address, commonHeaders, true);
  const cookie = cookieHeader(csrf.headers.get('set-cookie') || csrf.headers.get('set-cookie2'));
  const csrfToken = csrf.headers.get('x-apple-csrf-token');
  const response = await requestPinnedHttps(
    new URL(`/api/v1/jobDetails/${jobNumber}`, pageUrl.origin),
    address,
    {
      ...commonHeaders,
      ...(cookie ? { cookie } : {}),
      ...(csrfToken ? { 'x-apple-csrf-token': csrfToken } : {}),
    },
  );
  if (response.statusCode === 404 || response.statusCode === 410) {
    // jobs.apple.com renders every posting — open or removed — as the same
    // client-side shell, so the HTML cannot distinguish a live role from a
    // closed one. The official jobDetails API answers 404/410 only when the
    // requisition is gone; surface that as the definitive closed signal instead
    // of falling back to the healthy-looking shell.
    throw new ExternalFetchError('Apple 官方岗位接口确认岗位已下架', 422, 410);
  }
  if (response.statusCode < 200 || response.statusCode >= 300) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(decodeResponseBody(response.body, response.headers.get('content-type')));
  } catch {
    return null;
  }
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).res : null;
  if (!record || typeof record !== 'object') return null;
  const source = record as Record<string, unknown>;
  const locations = Array.isArray(source.locations) ? source.locations : [];
  const locationNames = locations
    .map((item) => item && typeof item === 'object' ? (item as Record<string, unknown>).name : null)
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  const description = [source.jobSummary, source.description].filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('\n\n');
  const requirements = [source.minimumQualifications, source.preferredQualifications]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('\n\n');
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: source.postingTitle,
    description,
    qualifications: requirements || null,
    jobLocation: locationNames.length > 0 ? locationNames : null,
    employmentType: null,
    experienceRequirements: null,
    validThrough: null,
    baseSalary: null,
    source: 'apple_jobs_api',
  };
}

const WORKDAY_JOBS_HOST = /(?:\.myworkdayjobs\.com|\.wd\d+\.myworkdayjobs\.com|\.myworkdaysite\.com)$/i;

/**
 * Fetch the public Workday CXS JSON detail payload for a validated Workday job
 * URL. When the official `myworkdayjobs.com` HTML host returns HTTP 429/403
 * (Cloudflare challenge), prefer the `wdN.myworkdaysite.com` front door first.
 */
export async function fetchWorkdayCxsJobPosting(
  rawUrl: string,
  preferFrontDoor = false,
): Promise<Record<string, unknown> | null> {
  const candidates = buildWorkdayCxsDetailUrls(rawUrl);
  if (candidates.length === 0) return null;
  const urls = preferFrontDoor && candidates.length > 1
    ? [...candidates.slice(1), candidates[0]]
    : candidates;
  for (const detailUrl of urls) {
    try {
      const origin = new URL(detailUrl).origin;
      const detailResponse = await fetch(detailUrl, {
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: origin,
          Referer: `${origin}/`,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(fetchTimeoutMs()),
      });
      if (!detailResponse.ok) continue;
      const detailPayload = await detailResponse.json() as Record<string, unknown>;
      const info = detailPayload.jobPostingInfo;
      if (info && typeof info === 'object') {
        const record = info as Record<string, unknown>;
        return {
          '@context': 'https://schema.org',
          '@type': 'JobPosting',
          title: record.title,
          description: record.jobDescription || record.description,
          employmentType: record.timeType || record.employmentType,
          jobLocation: record.primaryLocation || record.location,
          baseSalary: record.baseSalary || record.salary,
          validThrough: record.postingEndDate || record.validThrough,
          datePosted: record.startDate || record.postedOn,
          experienceRequirements: record.experience,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export async function fetchSafeExternalPage(rawUrl: string): Promise<ExternalPageContent> {
  let currentUrl = rawUrl;

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const resolved = await resolveExternalUrl(currentUrl);
    const googlePath = resolved.url.pathname.toLowerCase();
    const isGoogleCareers = /(?:^|\.)google\.com$/i.test(resolved.url.hostname)
      && (googlePath.includes('/about/careers/') || googlePath.includes('/jobs/results/'));
    const isUbsBrassRing = resolved.url.hostname.toLowerCase() === 'jobs.ubs.com'
      && /\/TGnewUI\/Search\/home\/HomeWithPreLoad/i.test(resolved.url.pathname)
      && /PageType=JobDetails/i.test(resolved.url.search);
    const maxResponseBytes = isGoogleCareers
      ? GOOGLE_MAX_RESPONSE_BYTES
      : isUbsBrassRing ? UBS_MAX_RESPONSE_BYTES : MAX_RESPONSE_BYTES;
    const response = await requestPinnedHttps(resolved.url, resolved.addresses[0], {}, false, maxResponseBytes);
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      if (!location) throw new ExternalFetchError('重定向响应缺少目标地址', 422);
      if (redirectCount === MAX_REDIRECTS) {
        throw new ExternalFetchError('重定向次数超过限制', 422);
      }
      currentUrl = new URL(location, resolved.url).toString();
      continue;
    }
    if ((response.statusCode === 429 || response.statusCode === 403) && WORKDAY_JOBS_HOST.test(resolved.url.hostname)) {
      const fallbackData = await fetchWorkdayCxsJobPosting(resolved.url.toString(), true);
      if (fallbackData) {
        const fallbackTitle = typeof fallbackData.title === 'string' ? fallbackData.title.slice(0, 500) : '';
        const fallbackDesc = typeof fallbackData.description === 'string' ? htmlToText(fallbackData.description) : '';
        return {
          title: fallbackTitle,
          content: fallbackDesc.slice(0, 20_000),
          url: resolved.url.toString(),
          httpStatus: 200,
          metadata: { structured_data: [fallbackData] },
        };
      }
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ExternalFetchError(`目标页面返回 HTTP ${response.statusCode}`, 422, response.statusCode);
    }

    let rawContent = decodeResponseBody(response.body, response.headers.get('content-type'));
    let workdayStructuredData: Record<string, unknown> | null = null;
    // Workday's public pages occasionally return a tiny SPA redirect shell to
    // a pinned low-level HTTP client while returning the same public detail to
    // a browser-compatible fetch. Retry only this known shell on approved ATS
    // hosts; the URL was already validated above and the final host is checked
    // before accepting the fallback response.
    if (isSpaRedirectShell(rawContent) && WORKDAY_JOBS_HOST.test(resolved.url.hostname)) {
      try {
        const browserResponse = await fetch(resolved.url, {
          // Do not follow an unvalidated redirect in this fallback path. The
          // pinned request above already handles safe redirects explicitly.
          redirect: 'manual',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1',
            'Accept-Language': 'en-US,en;q=0.9',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
        });
        const finalUrl = new URL(browserResponse.url || resolved.url.toString());
        if (browserResponse.ok && finalUrl.hostname.toLowerCase() === resolved.url.hostname.toLowerCase()) {
          const fallbackBody = Buffer.from(await browserResponse.arrayBuffer());
          if (fallbackBody.length <= maxResponseBytes) rawContent = decodeResponseBody(fallbackBody, browserResponse.headers.get('content-type'));
        }
      } catch {
        // Keep the securely pinned shell response when the browser-compatible
        // retry is unavailable.
      }
      // The same Workday tenant exposes a public CXS JSON detail endpoint even
      // when the HTML request is reduced to an SPA shell. Derive the tenant,
      // site and posting slug from the official URL and use that read-only API.
      workdayStructuredData = await fetchWorkdayCxsJobPosting(resolved.url.toString(), false);
    }
    const metadata = extractPageMetadata(rawContent);
    if (isUbsBrassRing) {
      const brassRingQuestions = extractBrassRingQuestions(rawContent);
      if (brassRingQuestions) metadata.brassring_questions = brassRingQuestions;
    }
    if (!hasJobPostingStructuredData(metadata.structured_data) && resolved.url.hostname.toLowerCase() === 'jobs.apple.com') {
      try {
        const appleStructuredData = await fetchAppleStructuredData(resolved.url, resolved.addresses[0]);
        if (appleStructuredData) metadata.structured_data = [appleStructuredData];
      } catch (error) {
        // Keep the public HTML response when the optional Apple API is
        // temporarily unavailable, but never hide a definitive removal answer
        // from the official API: without it a removed Apple role looks healthy
        // forever because its shell page keeps returning 200.
        if (error instanceof ExternalFetchError && error.upstreamStatus === 410) throw error;
      }
    }
    if (workdayStructuredData) metadata.structured_data = [workdayStructuredData];
    const pageContent = htmlToText(rawContent);
    return {
      title: extractTitle(rawContent),
      content: pageContent.slice(0, 20_000),
      url: resolved.url.toString(),
      httpStatus: response.statusCode,
      metadata,
    };
  }

  throw new ExternalFetchError('重定向处理失败', 422);
}
