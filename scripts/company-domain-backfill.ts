/**
 * 公司域名批量回填（B3 扩量 / JOB-10）。
 *
 * 只发外部 HTTP（不写库），结果写成 TSV 供复核后入库。与 company-domain-probe.ts
 * 的区别是"批量"：输入是生产 SQL 导出的「公司名 / 在招数 / 若干 apply_url」，
 * DNS 预检 + 候选并行 + 只读页面头部，一轮可跑上千家。
 *
 * 候选阶梯（每条都要证据）：
 *   1. apply_url 的 host（非 ATS、非招聘聚合站）——岗位链接本身就是官网
 *   2. ATS slug（Greenhouse / Lever / Ashby / SmartRecruiters / Workday）→ {slug}.com
 *   3. 公司名变体（去后缀、前两词、首词、缩写）→ .com / .io / .co / .ai
 *
 * 12-04 的两条硬规则（踩过坑，别改回去）：
 *   - `.com` 被 403/超时挡掉时，**不允许**退到同 slug 的 .io/.co/.ai：northropgrumman.io
 *     就是冒充站，标题能骗过校验；因此候选只试 .com，被挡住时改走 r.jina.ai 渲染取标题。
 *
 * 用法：
 *   tsx scripts/company-domain-backfill.ts --input=tmp/domain-gap.tsv --out=tmp/domain-backfill.tsv --limit=300 --concurrency=16
 */
import fs from 'node:fs';
import dns from 'node:dns/promises';

import {
  atsSlug,
  companyNameVariants,
  hostOf,
  isAtsHost,
  isParkedTitle,
  looksLikeCompany,
  nameSlugs,
  normalizeCompanyName,
  registrableDomain,
  titleOf,
} from '../src/lib/company-domain';

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);

const INPUT = args.get('input');
const OUT = args.get('out');
const LIMIT = Number(args.get('limit') ?? 300);
const CONCURRENCY = Number(args.get('concurrency') ?? 16);
const MIN_JOBS = Number(args.get('min-jobs') ?? 0);
const VERBOSE = args.get('verbose') === 'true';
/** 用 Clearbit 的公开 suggest 接口先取一次候选域名（只当候选，仍要过标题校验）。 */
const USE_CLEARBIT = args.has('clearbit');
/** 只跑 Clearbit 候选，不做 8 组 name_probe（无候选直接记 unresolved，快一个数量级）。 */
const CLEARBIT_ONLY = args.has('clearbit-only');
const TIMEOUT_MS = 7_000;
const MAX_BYTES = 160_000;

if (!INPUT && !args.get('verify-jina')) {
  console.error('用法：tsx scripts/company-domain-backfill.ts --input=<tsv> [--out=<tsv>] [--limit=300] [--concurrency=16]');
  process.exit(2);
}

type Row = { name: string; jobs: number; urls: string[] };
type Source = 'apply_url' | 'ats_path' | 'name_probe' | 'clearbit' | 'wikidata';
type Group = { source: Source; hosts: string[]; direct: boolean };

type Probe = {
  status: 'verified' | 'blocked' | 'unresolved';
  host?: string;
  title?: string;
  http?: number;
  reason?: string;
  exactBlocked?: boolean;
};

/** 招聘聚合站：apply_url 指向它们时不能当公司官网。 */
const JOB_BOARD = /(^|\.)(glassdoor\.com|ziprecruiter\.com|simplyhired\.com|monster\.com|careerbuilder\.com|dice\.com|wellfound\.com|builtin\.com|levels\.fyi|joinhandshake\.com|ripplematch\.com|wayup\.com|idealist\.org|flexjobs\.com|remoteok\.com|weworkremotely\.com|hiring\.cafe|jobscan\.co|crunchbase\.com|bloomberg\.com|wikipedia\.org)$/i;
const SOCIAL_OR_PARKED = /(^|\.)(linkedin\.com|facebook\.com|twitter\.com|x\.com|instagram\.com|indeed\.com|glassdoor\.com|wikipedia\.org|crunchbase\.com|bloomberg\.com|sedo\.com|afternic\.com|godaddy\.com|hugedomains\.com|dan\.com|buydomains\.com|parkingcrew\.net)$/i;

function parseInput(file: string): Row[] {
  const rows: Row[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [name, jobsRaw, urlsRaw] = line.split('\t');
    if (!name || !/[A-Za-z]/.test(name)) continue;
    const jobs = Number(jobsRaw ?? 0);
    if (Number.isFinite(jobs) && jobs < MIN_JOBS) continue;
    const urls = (urlsRaw ?? '').split('|').map((u) => u.trim()).filter(Boolean);
    rows.push({ name: name.trim(), jobs: Number.isFinite(jobs) ? jobs : 0, urls });
  }
  return rows.sort((a, b) => b.jobs - a.jobs).slice(0, LIMIT);
}

function workdayTokens(url: string): string[] {
  const host = hostOf(url);
  if (!host || !host.includes('myworkdayjobs.com')) return [];
  const tenant = host.split('.')[0]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
  let site = '';
  try {
    const first = new URL(url).pathname.split('/').filter(Boolean)[0] ?? '';
    const parts = first
      .split(/[_\-\s]+/)
      .filter(Boolean)
      .filter((p) => !/^(rec|ext|external|site|careers|jobs|job|prod|gateway|us|usa|global|www|home)$/i.test(p));
    site = parts.join('').replace(/[^a-z0-9]/gi, '').toLowerCase();
  } catch {
    site = '';
  }
  return [tenant, site].filter((v): v is string => Boolean(v) && v.length >= 3);
}

/** 一个 slug 的候选主机：只试 .com（含去尾巴变体）。 */
function slugGroup(slug: string, source: Source): Group {
  const stem = slug.replace(/(llc|inc|corp|ltd|limited)$/i, '').replace(/\d+$/, '');
  const slugs = [...new Set([slug, stem].filter((s) => s.length >= 3))];
  return { source, hosts: slugs.map((s) => `${s}.com`), direct: false };
}

function buildGroups(row: Row): Group[] {
  const groups: Group[] = [];
  for (const url of row.urls) {
    const host = hostOf(url);
    if (!host) continue;
    if (isAtsHost(host) || JOB_BOARD.test(host)) {
      const slug = atsSlug(url);
      if (slug) groups.push(slugGroup(slug, 'ats_path'));
      for (const token of workdayTokens(url)) groups.push(slugGroup(token, 'ats_path'));
      continue;
    }
    const apex = registrableDomain(host);
    groups.push({ source: 'apply_url', hosts: [...new Set([apex, host])], direct: true });
  }
  for (const slug of nameSlugs(row.name)) groups.push(slugGroup(slug, 'name_probe'));

  const seen = new Set<string>();
  const ordered = [...groups.filter((g) => g.direct), ...groups.filter((g) => !g.direct)];
  return ordered
    .filter((group) => {
      const key = group.hosts[0];
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return !isAtsHost(key) && !JOB_BOARD.test(key) && key.split('.').length >= 2;
    })
    .slice(0, 8);
}

/* ------------------------------------------------- Clearbit autocomplete 预取
 * Clearbit 的公开 suggest 接口按公司名返回它收录的官网域名（免费、无需 key）。
 * 它只是"候选来源"，和其他来源一样必须过后面的标题校验，所以不存在"直接采信"。
 * 好处是：一次查询就能给出 deeplink 到正确域名，省掉三轮 name_probe 的盲试。 */
type SuggestEntry = { name: string; domain: string };

const CLEARBIT_CACHE = '.tmp/clearbit-suggest-cache.json';
let clearbitCache: Record<string, SuggestEntry[]> | null = null;
let clearbitSinceSave = 0;

function loadClearbitCache(): Record<string, SuggestEntry[]> {
  if (clearbitCache) return clearbitCache;
  try {
    clearbitCache = JSON.parse(fs.readFileSync(CLEARBIT_CACHE, 'utf8')) as Record<string, SuggestEntry[]>;
  } catch {
    clearbitCache = {};
  }
  return clearbitCache;
}

function saveClearbitCache(): void {
  if (!clearbitCache) return;
  try {
    fs.mkdirSync('.tmp', { recursive: true });
    fs.writeFileSync(CLEARBIT_CACHE, JSON.stringify(clearbitCache), 'utf8');
  } catch {
    /* 缓存写不了不影响主流程 */
  }
}

async function clearbitSuggest(name: string): Promise<SuggestEntry[]> {
  const cache = loadClearbitCache();
  const key = normalizeCompanyName(name);
  const hit = cache[key];
  if (hit) return hit;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const url = `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(name)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company domain verification)' },
    });
    if (!res.ok) {
      cache[key] = [];
      return [];
    }
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) {
      // 接口偶尔会回错误体（对象），不能当成候选列表
      cache[key] = [];
      return [];
    }
    const entries = raw
      .filter((item): item is { name?: unknown; domain?: unknown } => typeof item === 'object' && item !== null)
      .filter((item) => typeof item.domain === 'string' && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(item.domain as string))
      .map((item) => ({ name: String(item.name ?? name), domain: String(item.domain).toLowerCase() }));
    cache[key] = entries;
    // 每 200 条落一次盘：跑批被打断时不用从头再问一遍
    clearbitSinceSave += 1;
    if (clearbitSinceSave >= 200) {
      clearbitSinceSave = 0;
      saveClearbitCache();
    }
    return entries;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Clearbit 候选 → 探测组。
 *
 * 12-10 的教训：Clearbit 按名字返回，同名不同公司很常见（Divergent 金融科技
 * vs Divergent 电影），光靠标题校验会放进来。所以候选域名标签必须先和公司名
 * 对上——全名连写、缩写、前两词连写，三类之一——对不上直接丢，宁缺毋滥。 */
function labelOf(host: string): string {
  return registrableDomain(host).split('.')[0] ?? '';
}

function allowedLabels(variants: string[]): Set<string> {
  const out = new Set<string>();
  for (const variant of variants) {
    const words = normalizeCompanyName(variant).split(' ').filter((word) => word.length >= 2);
    if (words.length === 0) continue;
    out.add(words.join(''));
    if (words.length >= 2) out.add(words.slice(0, 2).join(''));
    if (words.length >= 2) out.add(words.filter((word) => !/^(the|and|of|for)$/.test(word)).map((w) => w[0]).join(''));
  }
  return out;
}

async function clearbitGroups(row: Row, variants: string[]): Promise<Group[]> {
  const suggestions = await clearbitSuggest(row.name);
  if (!Array.isArray(suggestions) || suggestions.length === 0) return [];
  const allowed = allowedLabels(variants);
  const wanted = new Set([
    normalizeCompanyName(row.name),
    ...variants.map((variant) => normalizeCompanyName(variant)),
  ]);
  // 名字完全对上的排前面，其次才看域名标签
  const ranked = [...suggestions].sort((a, b) => {
    const ra = wanted.has(normalizeCompanyName(a.name)) ? 0 : 1;
    const rb = wanted.has(normalizeCompanyName(b.name)) ? 0 : 1;
    return ra - rb;
  });
  const picked = ranked
    .filter((item) => !isAtsHost(item.domain) && !JOB_BOARD.test(item.domain) && !SOCIAL_OR_PARKED.test(item.domain))
    .filter((item) => allowed.has(labelOf(item.domain)))
    .slice(0, 2);
  if (picked.length === 0) return [];
  return [{ source: 'clearbit', hosts: picked.map((item) => registrableDomain(item.domain)), direct: true }];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

/**
 * DNS 三态：no 是"确定不存在"（才能换 TLD），unknown 是解析超时/被污染——
 * 中国出口经常打不开 .com 的解析，把 unknown 当 no 会退到 .ai 撞上冒充站。
 */
async function dnsState(host: string): Promise<'yes' | 'no' | 'unknown'> {
  let sawUnknown = false;
  for (const resolver of [dns.resolve4, dns.resolve6, dns.resolveCname]) {
    try {
      const records = await withTimeout(resolver(host), 2_500);
      if (records.length > 0) return 'yes';
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== 'ENOTFOUND' && code !== 'ENODATA') sawUnknown = true;
    }
  }
  return sawUnknown ? 'unknown' : 'no';
}

type FetchResult = { status: number; finalUrl: string; html: string };

async function fetchHead(url: string, timeoutMs = TIMEOUT_MS): Promise<FetchResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company domain verification)',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-US,en;q=0.9',
      },
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || !/text\/html|application\/xhtml/i.test(contentType)) {
      controller.abort();
      return { status: res.status, finalUrl: res.url, html: '' };
    }
    let html = '';
    let bytes = 0;
    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (bytes < MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        html += decoder.decode(value, { stream: true });
      }
      await reader.cancel().catch(() => {});
      html += decoder.decode();
    }
    return { status: res.status, finalUrl: res.url, html };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function siteNameOf(html: string): string | null {
  const re = /<meta[^>]+(?:property|name)=["']og:site_name["'][^>]*content=["']([^"']{1,160})["']/i;
  const re2 = /<meta[^>]+content=["']([^"']{1,160})["'][^>]*(?:property|name)=["']og:site_name["']/i;
  return (html.match(re)?.[1] ?? html.match(re2)?.[1] ?? null)?.trim() || null;
}

function matchesAnyVariant(variants: string[], haystack: string): boolean {
  return variants.some((variant) => looksLikeCompany(variant, haystack));
}

async function verifyCandidate(host: string, variants: string[], source: Source): Promise<Probe> {
  const probe = await verifyCandidateInner(host, variants, source);
  if (VERBOSE) console.log(`    · ${host} → ${probe.status} ${probe.http ?? ''} ${probe.reason ?? ''}`);
  return probe;
}

async function verifyCandidateInner(host: string, variants: string[], source: Source): Promise<Probe> {
  let result = await fetchHead(`https://${host}/`);
  // 有些站点只配了 www 的证书（hitachi.com），apex 直连 TLS 失败时补一次
  if (!result) result = await fetchHead(`https://www.${host}/`);
  if (!result) return { status: 'blocked', host, reason: 'fetch-failed' };

  const { status, finalUrl, html } = result;
  const finalHost = registrableDomain(hostOf(finalUrl) ?? host);
  if (status === 401 || status === 403 || status === 429 || status === 503 || status === 999) {
    return { status: 'blocked', http: status, host, reason: `http ${status}` };
  }
  if (status >= 500) return { status: 'blocked', http: status, host, reason: `http ${status}` };
  if (status !== 200 || html.length < 800) return { status: 'unresolved', http: status, host, reason: `no-html ${status}` };

  if (SOCIAL_OR_PARKED.test(finalHost)) return { status: 'unresolved', http: status, host, reason: 'social/parked-host' };
  // 候选域名跳到 ATS/招聘站（Greenhouse 自定义域常见）时，拿到的不是公司官网
  if (isAtsHost(finalHost) || JOB_BOARD.test(finalHost)) {
    return { status: 'unresolved', http: status, host, reason: 'ats-redirect' };
  }
  const title = titleOf(html);
  if (isParkedTitle(title, finalHost)) return { status: 'unresolved', http: status, host, reason: 'parked-title' };
  if (!title) return { status: 'unresolved', http: status, host, reason: 'no-title' };
  if (!matchesAnyVariant(variants, `${title} ${siteNameOf(html) ?? ''}`)) {
    return { status: 'unresolved', http: status, host, reason: `title-mismatch: ${title.slice(0, 60)}` };
  }
  return { status: 'verified', host: finalHost, title: title.slice(0, 90), http: status, reason: `source=${source}` };
}

/** 被 Cloudflare/限流挡住时，用 r.jina.ai 的渲染结果取标题（同一个站点的真实页面）。
 *  免费额度约 20 次/分钟，这里 3 并发 + 1.2s 间隔，避免整轮被串行拖死。 */
let jinaActive = 0;
let jinaNextAt = 0;
const jinaWaiters: Array<() => void> = [];

async function acquireJina(): Promise<void> {
  while (jinaActive >= 3) await new Promise<void>((resolve) => jinaWaiters.push(resolve));
  jinaActive += 1;
  const wait = Math.max(0, jinaNextAt - Date.now());
  jinaNextAt = Date.now() + wait + 1_200;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

function releaseJina(): void {
  jinaActive -= 1;
  jinaWaiters.shift()?.();
}

async function fetchJina(url: string): Promise<string | null> {
  await acquireJina();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);
  try {
    const res = await fetch(`https://r.jina.ai/${url}`, {
      signal: controller.signal,
      headers: { accept: 'text/plain', 'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com)' },
    });
    if (!res.ok) return null;
    return (await res.text()).slice(0, 20_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    releaseJina();
  }
}

const JUNK_TITLE = /technical difficulties|access denied|forbidden|just a moment|attention required|too many requests|dns points to prohibited|service unavailable|url source|^https?:\/\/|403|404|429/i;

async function verifyViaJina(host: string, variants: string[], source: Source): Promise<Probe | null> {
  const text = await fetchJina(`https://${host}/`);
  if (!text) return null;
  const title = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() ?? null;
  // jina 会给出最终 URL：候选域名如果只是跳板（delltechnologies.com → dell.com），
  // 存最终域名更有用
  const sourceUrl = text.match(/^URL Source:\s*(\S+)$/m)?.[1] ?? null;
  const finalHost = sourceUrl ? registrableDomain(hostOf(sourceUrl) ?? host) : registrableDomain(host);
  if (isAtsHost(finalHost) || JOB_BOARD.test(finalHost)) return null;

  if (title && !JUNK_TITLE.test(title) && matchesAnyVariant(variants, title)) {
    return {
      status: 'verified',
      host: finalHost,
      title: title.slice(0, 90),
      http: 200,
      reason: `jina title=${title.slice(0, 40)} source=${source}`,
    };
  }

  // 有些大站标题只写营销语（"The largest remote job platform"），但页面正文会写
  // 公司全名。接受条件：正文命中公司全名（looksLikeCompany 要求每个 token 都在），
  // 且域名标签要么等于公司名连写，要么是公司名里的一个 token（dell.com 对
  // "Dell Technologies"）。只靠标题时这条不生效，避免蹭同名。
  if (title && JUNK_TITLE.test(title)) return null;
  const label = registrableDomain(host).split('.')[0];
  const squashedName = variants.some((variant) => normalizeCompanyName(variant).replace(/\s+/g, '') === label);
  const nameTokens = variants
    .flatMap((variant) => normalizeCompanyName(variant).split(' '))
    .filter((token) => token.length >= 4);
  if (!squashedName && !nameTokens.includes(label)) return null;
  const body = text.slice(text.indexOf('Markdown Content:') + 17, text.indexOf('Markdown Content:') + 6_000);
  if (!matchesAnyVariant(variants, body)) return null;
  return {
    status: 'verified',
    host: finalHost,
    title: (title ?? '').slice(0, 90),
    http: 200,
    reason: `jina-body source=${source}`,
  };
}

function isExactSlug(host: string, variants: string[]): boolean {
  const label = registrableDomain(host).split('.')[0];
  return variants.some((variant) => normalizeCompanyName(variant).replace(/\s+/g, '') === label);
}

async function probeCompany(row: Row): Promise<Row & { probe: Probe }> {
  const variants = companyNameVariants(row.name);
  const clearbit = USE_CLEARBIT || CLEARBIT_ONLY ? await clearbitGroups(row, variants) : [];
  const groups = CLEARBIT_ONLY ? clearbit : [...clearbit, ...buildGroups(row)];
  if (groups.length === 0) return { ...row, probe: { status: 'unresolved', reason: 'no candidate' } };
  let blocked: Probe | null = null;

  for (const group of groups) {
    if (group.direct) {
      for (const host of group.hosts) {
        if ((await dnsState(host)) === 'no') continue;
        const probe = await verifyCandidate(host, variants, group.source);
        if (probe.status === 'verified') return { ...row, probe };
        if (probe.status === 'blocked' && !blocked) blocked = probe;
      }
      continue;
    }

    const [primary, ...rest] = group.hosts;
    const primaryDns = await dnsState(primary);
    if (primaryDns !== 'yes') {
      // 只有"确定没有解析"才换 TLD；解析超时/被污染时换 TLD 会撞上冒充站
      if (primaryDns === 'unknown') continue;
      for (const host of rest) {
        if ((await dnsState(host)) !== 'yes') continue;
        const probe = await verifyCandidate(host, variants, group.source);
        if (probe.status === 'verified') return { ...row, probe };
        if (probe.status === 'blocked' && !blocked) blocked = probe;
      }
      continue;
    }

    const probe = await verifyCandidate(primary, variants, group.source);
    if (probe.status === 'verified') return { ...row, probe };

    // 只有"证明 .com 不是这家公司"时才允许换 TLD：
    //   404/410/无 DNS（域名不存在）、停放站、标题是别家公司。
    // 403/超时/无标题一律视为"看不清"，换 .io/.co/.ai 就是 12-04 的冒充坑。
    const reason = probe.reason ?? '';
    const mayTryOtherTlds =
      probe.status === 'unresolved' &&
      (/^no-html (404|410)$/.test(reason) || reason === 'parked-title' || reason.startsWith('title-mismatch'));
    if (!mayTryOtherTlds) {
      if (probe.status === 'blocked') {
        const exact = isExactSlug(primary, variants) || group.source === 'ats_path';
        const rendered = exact ? await verifyViaJina(primary, variants, group.source) : null;
        if (rendered) return { ...row, probe: rendered };
        if (!blocked) blocked = { ...probe, exactBlocked: isExactSlug(primary, variants) };
      }
      continue;
    }

    for (const host of rest) {
      if ((await dnsState(host)) !== 'yes') continue;
      const alt = await verifyCandidate(host, variants, group.source);
      if (alt.status === 'verified') return { ...row, probe: alt };
      if (alt.status === 'blocked' && !blocked) blocked = alt;
    }
  }

  return { ...row, probe: blocked ?? { status: 'unresolved' } };
}

async function main() {
  // 复核模式：对上一轮 blocked 的候选域名单独走 jina，避免整轮重跑
  const jinaInput = args.get('verify-jina');
  if (jinaInput) {
    const entries = fs
      .readFileSync(jinaInput, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => {
        const [name, domain, source] = line.split('\t');
        return { name: (name ?? '').trim(), domain: (domain ?? '').trim(), source: ((source ?? '').trim() || 'name_probe') as Source };
      })
      .filter((entry) => entry.name && entry.domain);
    console.log(`jina 复核 ${entries.length} 条`);
    const lines: string[] = [];
    for (let i = 0; i < entries.length; i += 3) {
      const done = await Promise.all(
        entries.slice(i, i + 3).map(async (entry) => ({
          ...entry,
          probe: await verifyViaJina(entry.domain, companyNameVariants(entry.name), entry.source),
        })),
      );
      for (const item of done) {
        console.log(`  ${item.probe ? '✓' : '✗'} ${item.name} — ${item.probe?.host ?? item.domain}`);
        lines.push(
          [
            item.name,
            '0',
            item.probe?.host ?? '',
            item.probe?.status === 'verified' ? (item.probe.reason?.match(/source=(\w+)/)?.[1] ?? item.source) : '',
            item.probe?.status ?? 'unresolved',
            (item.probe?.reason ?? 'jina failed').replace(/\t/g, ' '),
          ].join('\t'),
        );
      }
    }
    const payload = ['name\tjobs\tdomain\tsource\tstatus\tevidence', ...lines].join('\n');
    if (OUT) fs.writeFileSync(OUT, `${payload}\n`, 'utf8');
    else console.log(payload);
    console.log(`\n复核完成：verified ${lines.filter((line) => line.split('\t')[4] === 'verified').length}/${entries.length}`);
    return;
  }

  const rows = parseInput(INPUT!);
  if (rows.length === 0) {
    console.error('输入为空');
    process.exit(1);
  }
  console.log(`待探测 ${rows.length} 家（job-weighted 优先），并发 ${CONCURRENCY}`);

  const results: Array<Row & { probe: Probe }> = [];
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    const slice = rows.slice(i, i + CONCURRENCY);
    const done = await Promise.all(slice.map((row) => probeCompany(row)));
    for (const item of done) {
      results.push(item);
      const icon = item.probe.status === 'verified' ? '✓' : item.probe.status === 'blocked' ? '△' : '✗';
      console.log(
        `  ${icon} ${item.name} [${item.jobs}] — ${item.probe.host ?? '—'} ${item.probe.status}${item.probe.reason ? ` (${item.probe.reason})` : ''}`,
      );
    }
    console.log(`  进度 ${Math.min(i + CONCURRENCY, rows.length)}/${rows.length}`);
  }

  try {
    saveClearbitCache();
  } catch {
    /* 忽略 */
  }

  const header = ['name', 'jobs', 'domain', 'source', 'status', 'evidence'].join('\t');
  const lines = results.map((item) => [
    item.name,
    String(item.jobs),
    item.probe.host ?? '',
    item.probe.status === 'verified' ? (item.probe.reason?.match(/source=(\w+)/)?.[1] ?? '') : '',
    item.probe.status,
    [item.probe.reason ?? '', item.probe.exactBlocked ? 'exact-slug' : '', item.probe.title ?? '']
      .filter(Boolean)
      .join(' ')
      .replace(/\t/g, ' '),
  ].join('\t'));
  const payload = [header, ...lines].join('\n');
  if (OUT) {
    fs.writeFileSync(OUT, `${payload}\n`, 'utf8');
    console.log(`\n写入 ${OUT}`);
  } else {
    console.log(`\n${payload}`);
  }

  const verified = results.filter((r) => r.probe.status === 'verified');
  const blocked = results.filter((r) => r.probe.status === 'blocked');
  const viaJina = verified.filter((r) => r.probe.reason?.includes('jina'));
  console.log(`\n完成：verified ${verified.length}（其中 jina ${viaJina.length}） / blocked ${blocked.length} / unresolved ${results.length - verified.length - blocked.length}`);
  console.log(`verified 覆盖在招 ${verified.reduce((sum, r) => sum + r.jobs, 0).toLocaleString()} / ${results.reduce((sum, r) => sum + r.jobs, 0).toLocaleString()}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
