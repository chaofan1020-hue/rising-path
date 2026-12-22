/**
 * 公司 Logo 抓取与入库（JOB-11 / 阶段 C）。
 *
 * 数据来源必须是公司自己站点上的 apple-touch-icon / icon / og:image，
 * 抓到的图落到我们自己的存储（默认 risingpath-assets 公共桶），渲染时
 * 不再依赖 favicon.im、google s2 这类第三方服务。
 *
 * 明确不做的事：
 *   - 不猜域名（域名来自 companies.domain，由 company-domain-probe 带证据写入）
 *   - 不生成、不"补画"任何 logo；抓不到就记 missing，UI 回落到首字母
 *
 * 用法：
 *   tsx scripts/company-logos.ts --dry-run --limit=10
 *   tsx scripts/company-logos.ts --limit=50 --concurrency=3
 *   tsx scripts/company-logos.ts --only=Amazon,Bosch
 *   tsx scripts/company-logos.ts --only-file=/tmp/names.txt   # 名字里带逗号时用
 *   tsx scripts/company-logos.ts --ats-only --limit=500   # 没有域名、只从 ATS 公开接口取图
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { atsSlug, hostOf } from '../src/lib/company-domain';
import { extractDomainFromWebsiteUrl } from '../src/lib/company-logo';
import { extractLogoCandidates, inspectImage, isUsableLogo, safeSlug } from '../src/lib/logo-candidates';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

const TIMEOUT_MS = 8_000;

/** 是否允许第三方 favicon 兜底（--allow-third-party），默认关。 */
let allowThirdParty = false;
const MAX_BYTES = 3 * 1024 * 1024;

async function fetchBuffer(url: string, timeoutMs = TIMEOUT_MS): Promise<{ status: number; buf: Buffer; contentType: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company logo fetch)' },
    });
    if (!res.ok) return { status: res.status, buf: Buffer.alloc(0), contentType: '' };
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_BYTES) return { status: 413, buf: Buffer.alloc(0), contentType: '' };
    return { status: res.status, buf: Buffer.from(ab), contentType: res.headers.get('content-type') ?? '' };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Row = {
  id: number;
  name: string;
  domain: string | null;
  website?: string | null;
  applyUrl?: string | null;
  /** `--extra-logo-file` 带来的外部候选（Wikidata P154 → Wikimedia Commons 官方 logo）。 */
  extraUrl?: string | null;
  /** simple-icons 命中（MIT 品牌图标库，按域名标签/公司名精确匹配）。 */
  iconUrl?: string | null;
};

type Outcome =
  | { kind: 'ok'; logoUrl: string; sourceUrl: string; bytes: number; mime: string }
  | { kind: 'missing'; reason: string }
  | { kind: 'error'; reason: string };

/** ATS 的公开接口直接给高清 logo，省掉整页解析——一个请求搞定。
 *
 * 12-10 实测：Greenhouse 旧的 `boards-api/v1/boards/{token}` 已经不再返回 logo
 * （只剩 name/content），但 embed 看板页的 `boardConfiguration.logo.url` 有；
 * Ashby 的看板页内嵌 `logoSquareImageUrl`（方形，正合适）；Lever 页面带
 * `lever-client-logos` 图。这三条是所有 logo 缺口中唯一有规模的来源。 */
async function logoFromAts(applyUrl: string | null | undefined): Promise<string | null> {
  const host = hostOf(applyUrl);
  if (!host || !applyUrl) return null;

  // Subdomain-hosted ATS boards (Recruitee, Breezy, Teamtailor, Eightfold)
  if (host.endsWith('.teamtailor.com')) {
    const origin = `https://${host}`;
    const feed = await fetchBuffer(`${origin}/jobs.json`, 10_000);
    if (feed && feed.status === 200 && feed.buf.length > 0) {
      try {
        const json = JSON.parse(feed.buf.toString('utf8')) as { icon?: string; favicon?: string };
        const cand = (json.icon || json.favicon || '').trim();
        if (cand && /^https?:\/\//i.test(cand)) return cand;
      } catch { /* fall through to page HTML */ }
    }
    const page = await fetchBuffer(origin, 10_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const cands = extractLogoCandidates(page.buf.toString('utf8').slice(0, 250_000), `${origin}/`);
      if (cands[0]?.url) return cands[0].url;
    }
    return null;
  }

  if (host.endsWith('.recruitee.com') || host.endsWith('.breezy.hr')) {
    const origin = `https://${host}`;
    const page = await fetchBuffer(origin, 10_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8').slice(0, 250_000);
      const breezyLogo = html.match(/<img[^>]+class=["'][^"']*logo[^"']*["'][^>]+src=["'](https?:\/\/[^"']+)["']/i)?.[1]
        || html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["'][^>]+class=["'][^"']*logo[^"']*["']/i)?.[1];
      if (breezyLogo && !/breezy\.hr\/images\/logo|recruitee-logo/i.test(breezyLogo)) return breezyLogo;
      const cands = extractLogoCandidates(html, `${origin}/`);
      const nonVendor = cands.find((c) => !/breezy\.hr\/images\/|recruitee\.com\/assets\/favicon/i.test(c.url));
      if (nonVendor?.url) return nonVendor.url;
    }
    return null;
  }

  if (host.endsWith('.eightfold.ai')) {
    const origin = `https://${host}`;
    const page = await fetchBuffer(`${origin}/careers`, 10_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8').slice(0, 250_000);
      const cands = extractLogoCandidates(html, `${origin}/careers`);
      const nonVendor = cands.find((c) => !/eightfold\.ai\/favicon/i.test(c.url));
      if (nonVendor?.url) return nonVendor.url;
    }
    return null;
  }

  const slug = atsSlug(applyUrl);
  if (!slug) return null;

  if (host.endsWith('greenhouse.io')) {
    const page = await fetchBuffer(`https://boards.greenhouse.io/embed/job_board?for=${slug}`, 15_000);
    if (page && page.status === 200 && page.buf.length > 0) {
      const html = page.buf.toString('utf8');
      const fromEmbed = html.match(/"logo"\s*:\s*\{[^}]*?"url"\s*:\s*"([^"]{8,400})"/)?.[1];
      if (fromEmbed) return fromEmbed.replace(/\\\//g, '/');
    }
    // 旧接口：部分老 board 仍然带 logo_url
    const r = await fetchBuffer(`https://boards-api.greenhouse.io/v1/boards/${slug}`);
    if (!r || r.status !== 200) return null;
    try {
      const json = JSON.parse(r.buf.toString('utf8')) as { logo_url?: string | null };
      return json.logo_url?.trim() || null;
    } catch {
      return null;
    }
  }

  if (host.includes('ashbyhq.com')) {
    const page = await fetchBuffer(`https://jobs.ashbyhq.com/${slug}`, 15_000);
    if (!page || page.status !== 200 || page.buf.length === 0) return null;
    const html = page.buf.toString('utf8');
    const square = html.match(/"logoSquareImageUrl"\s*:\s*"([^"]{8,400})"/)?.[1];
    if (square) return square.replace(/\\\//g, '/');
    const wordmark = html.match(/"logoWordmarkImageUrl"\s*:\s*"([^"]{8,400})"/)?.[1];
    return wordmark ? wordmark.replace(/\\\//g, '/') : null;
  }

  if (host.includes('lever.co')) {
    const page = await fetchBuffer(`https://jobs.lever.co/${slug}`, 15_000);
    if (!page || page.status !== 200 || page.buf.length === 0) return null;
    const html = page.buf.toString('utf8');
    const match = html.match(/(https:\/\/[^"'\s]*lever[^"'\s]*logo[^"'\s]*\.(?:png|jpe?g|svg|webp))/i);
    if (match) return match[1];
    const json = html.match(/"(?:logo|logoUrl)"\s*:\s*"(https:[^"]{8,300})"/);
    return json ? json[1].replace(/\\\//g, '/') : null;
  }

  if (host.endsWith('smartrecruiters.com')) {
    const r = await fetchBuffer(`https://api.smartrecruiters.com/v1/companies/${slug}`);
    if (!r || r.status !== 200) return null;
    try {
      const json = JSON.parse(r.buf.toString('utf8')) as { logoUrl?: string | null };
      return json.logoUrl?.trim() || null;
    } catch {
      return null;
    }
  }

  return null;
}

/** 直接要 /favicon.ico：不解析 HTML，很多站首页挡爬虫但 ico 照样给。 */
async function directFavicon(domain: string): Promise<string | null> {
  const url = `https://${domain}/favicon.ico`;
  const r = await fetchBuffer(url, 6000);
  if (!r || r.status !== 200 || r.buf.length === 0) return null;
  const info = inspectImage(r.buf);
  if (!info) return null;
  const ok = info.mime === 'image/x-icon' ? info.width >= 48 : isUsableLogo(info, 'icon');
  return ok ? url : null;
}

/**
 * 第三方的兜底图（只为"自有源彻底没有"的公司准备，抓完就落到我们自己的桶，
 * 运行时不再依赖第三方）。调用方必须传 `--allow-third-party` 才启用。
 *
 * 供应商顺序按"能给出的最大尺寸"排：google s2 直接要 sz=128（站点只有 32px
 * 时会原样返回 32px，但不会放大造假图），其次 unavatar，最后 duckduckgo。
 * 12-04 实测：国内本机 google/duckduckgo 超时、unavatar 可达；香港生产机三家
 * 全通（google 会 301 到 gstatic，fetch 默认跟随；未知域名返回 404，不会给
 * 占位图）。所以"自有源没有"的公司应当放到生产机上重试，而不是在国内网络硬等。
 */
const placeholderHashes = new Map<string, string | null>();
const providerNetworkFailures = new Map<string, number>();
const PROVIDER_BREAKER_THRESHOLD = 3;

async function placeholderFor(provider: string, probeUrl: string): Promise<string | null> {
  if (placeholderHashes.has(provider)) return placeholderHashes.get(provider) ?? null;
  const probe = await fetchBuffer(probeUrl, 5000);
  const hash = probe && probe.status === 200 && probe.buf.length > 0
    ? createHash('sha256').update(probe.buf).digest('hex')
    : null;
  placeholderHashes.set(provider, hash);
  return hash;
}

async function thirdPartyFavicon(domain: string): Promise<string | null> {
  const providers: Array<{ name: string; url: string; probe: string }> = [
    {
      name: 'unavatar',
      url: `https://unavatar.io/${domain}`,
      probe: 'https://unavatar.io/no-such-company-8f3a1.liorvix.invalid',
    },
    {
      name: 'favicon-im',
      url: `https://favicon.im/${encodeURIComponent(domain)}?larger=true`,
      probe: 'https://favicon.im/no-such-company-8f3a1.liorvix.invalid?larger=true',
    },
    {
      name: 'icon-horse',
      url: `https://icon.horse/icon/${domain}`,
      probe: 'https://icon.horse/icon/no-such-company-8f3a1.liorvix.invalid',
    },
    {
      name: 'google-s2',
      url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
      probe: 'https://www.google.com/s2/favicons?domain=no-such-company-8f3a1.liorvix.invalid&sz=128',
    },
    {
      name: 'duckduckgo',
      url: `https://icons.duckduckgo.com/ip3/${domain}.ico`,
      probe: 'https://icons.duckduckgo.com/ip3/no-such-company-8f3a1.liorvix.invalid.ico',
    },
  ];

  for (const provider of providers) {
    const failures = providerNetworkFailures.get(provider.name) ?? 0;
    if (failures >= PROVIDER_BREAKER_THRESHOLD) continue;

    const r = await fetchBuffer(provider.url, 5000);
    if (!r) {
      const next = failures + 1;
      providerNetworkFailures.set(provider.name, next);
      if (next === PROVIDER_BREAKER_THRESHOLD) {
        console.warn(`  ! 第三方源 ${provider.name} 连续不可达 ${next} 次，本轮熔断跳过`);
      }
      continue;
    }
    providerNetworkFailures.set(provider.name, 0);
    if (r.status !== 200 || r.buf.length === 0) continue;
    const info = inspectImage(r.buf);
    // 离线兜底要求至少 48px 方图（或 SVG >= 900B），确保 56px 列表卡片足够清晰。
    const usable = info
      ? (info.mime === 'image/svg+xml'
        ? r.buf.length >= 900
        : info.width >= 48 && Math.abs(info.width - info.height) <= 4)
      : false;
    if (!usable) continue;
    const placeholder = await placeholderFor(provider.name, provider.probe);
    const hash = createHash('sha256').update(r.buf).digest('hex');
    if (placeholder && hash === placeholder) continue;
    return provider.url;
  }
  return null;
}

async function resolveLogo(row: Row): Promise<Outcome> {
  // 1. ATS 接口（最快、最清）
  const atsLogo = await logoFromAts(row.applyUrl);
  if (atsLogo) {
    const img = await fetchBuffer(atsLogo);
    const info = img && img.status === 200 ? inspectImage(img.buf) : null;
    if (img && info && isUsableLogo(info, 'icon')) {
      return { kind: 'ok', logoUrl: '', sourceUrl: atsLogo, bytes: img.buf.length, mime: info.mime };
    }
  }

  // 2. 外部候选（Wikidata P154 → Wikimedia Commons 官方 logo）。
  //    这些是公司自己的品牌图，质量通常高于 favicon，所以放在站点解析之前。
  if (row.extraUrl) {
    const img = await fetchBuffer(row.extraUrl, 12_000);
    const info = img && img.status === 200 ? inspectImage(img.buf) : null;
    if (img && info && isUsableLogo(info, 'og')) {
      return { kind: 'ok', logoUrl: '', sourceUrl: row.extraUrl, bytes: img.buf.length, mime: info.mime };
    }
  }

  // --ats-only 模式：没有域名时只能靠 ATS 接口，拿不到就如实记 missing
  const domain = row.domain?.trim();
  if (!domain) return { kind: 'missing', reason: 'no domain (ats only)' };

  // 2. 直接 favicon（不读首页，绕开 403/超时）
  const favicon = await directFavicon(domain);
  if (favicon) {
    const img = await fetchBuffer(favicon, 6000);
    const info = img && img.status === 200 ? inspectImage(img.buf) : null;
    if (info) return { kind: 'ok', logoUrl: '', sourceUrl: favicon, bytes: img?.buf.length ?? 0, mime: info.mime };
  }

  // 3. 首页解析（最全，但最慢，放最后）。超时按 8s 算，不再重试——
  //    慢站交给第四级的第三方兜底，避免一家公司拖住整批。
  let reason = 'no icon/og:image';
  let hardError = false;
  const page = await fetchBuffer(`https://${domain}`);
  if (!page) {
    reason = 'homepage unreachable';
    hardError = true;
  } else if (page.status !== 200 || page.buf.length === 0) {
    reason = `homepage ${page.status}`;
  } else {
    const html = page.buf.toString('utf8').slice(0, 400_000);
    const candidates = extractLogoCandidates(html, `https://${domain}/`);
    if (candidates.length > 0) {
      for (const candidate of candidates) {
        const img = await fetchBuffer(candidate.url);
        if (!img || img.status !== 200 || img.buf.length === 0) continue;
        const info = inspectImage(img.buf);
        if (!info || !isUsableLogo(info, candidate.kind)) continue;
        return {
          kind: 'ok',
          logoUrl: '',
          sourceUrl: candidate.url,
          bytes: img.buf.length,
          mime: info.mime,
        };
      }
      reason = 'candidates too small or unreadable';
    }
  }

  // 4. 第三方兜底：只在自有源彻底没有、且调用方显式允许时启用。
  //    图仍然落到我们自己的桶，运行时零第三方依赖。
  if (allowThirdParty) {
    const fallback = await thirdPartyFavicon(domain);
    if (fallback) {
      const img = await fetchBuffer(fallback, 8000);
      const info = img && img.status === 200 ? inspectImage(img.buf) : null;
      if (info) {
        return { kind: 'ok', logoUrl: '', sourceUrl: fallback, bytes: img?.buf.length ?? 0, mime: info.mime };
      }
    }
  }

  return hardError ? { kind: 'error', reason } : { kind: 'missing', reason };
}

async function main(): Promise<void> {
  const env = { ...loadEnv(), ...process.env };
  const url = (env.UPSTREAM_SUPABASE_URL || env.SUPABASE_URL || '').trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const bucket = env.SUPABASE_ASSETS_BUCKET?.trim() || 'risingpath-assets';
  const dryRun = args.has('dry-run');
  const limit = Number(args.get('limit') ?? 20);
  const concurrency = Number(args.get('concurrency') ?? 3);
  // 公司名里常有逗号（"Morgan & Morgan, P.A."），--only 的逗号分隔会把它切断，
  // 需要精确指定时用 --only-file（一行一个公司名）。
  const onlyFile = args.get('only-file');
  const only = onlyFile
    ? fs.readFileSync(onlyFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : args.get('only')?.split(',').map((s) => s.trim()).filter(Boolean);

  if (!url || !key) {
    console.error('缺少 UPSTREAM_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(2);
  }
  if (/127\.0\.0\.1|localhost|:\d{2,5}$/.test(new URL(url).hostname) && !dryRun) {
    console.error(`拒绝写入回环地址 ${url}（本地代理只读）。改用 UPSTREAM_SUPABASE_URL 或加 --dry-run。`);
    process.exit(2);
  }

  const sb: SupabaseClient = createClient(url, key, { auth: { persistSession: false } });

  const retry = args.has('retry');
  const byJobs = args.has('by-jobs');
  // --ats-only：只处理没有域名、但能拿到 ATS slug 的公司。
  // 域名缺口还很大，Top 200 里有一批站点直接封了服务器 IP，
  // 但这些公司在 Greenhouse/SmartRecruiters 上的 logo 是高清且可直接拿的。
  const atsOnly = args.has('ats-only');
  // --any-domain：不限于有域名的公司（配合 --extra-logo-file 给没有官网但有官方 logo 的公司取图）
  const anyDomain = args.has('any-domain');
  allowThirdParty = args.has('allow-third-party');
  const extraFile = args.get('extra-logo-file');
  if (extraFile === 'true') {
    console.error('--extra-logo-file 需要一个 TSV 路径（name<TAB>url）');
    process.exit(2);
  }
  const extraLogos = new Map<string, string>();
  if (extraFile) {
    const raw = fs.readFileSync(path.resolve(repoRoot, extraFile), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [name, url] = line.split('\t');
      if (name && url && /^https?:\/\//.test(url.trim())) extraLogos.set(name.trim().toLowerCase(), url.trim());
    }
    console.log(`外部候选 ${extraLogos.size} 条（--extra-logo-file）`);
  }
  const jobsCountByCompany = new Map<string, number>();
  if (byJobs) {
    try {
      const { data: countsData } = await sb.rpc('list_active_company_options');
      for (const item of (countsData ?? []) as Array<{ company_name?: string; job_count?: number }>) {
        if (item.company_name && typeof item.job_count === 'number') {
          jobsCountByCompany.set(item.company_name, item.job_count);
        }
      }
      console.log(`已加载在招岗量排序索引（${jobsCountByCompany.size} 家）`);
    } catch {
      console.warn('Warning: 无法读取 list_active_company_options，退回按 id 排序');
    }
  }

  let query = sb
    .from('companies')
    .select('id,name,domain,website')
    .order('id')
    .limit(byJobs ? Math.max(limit, 1000) : limit);
  query = atsOnly
    ? query.is('domain', null)
    : anyDomain
      ? query
      : query.or('domain.not.is.null,website.not.is.null');
  query = retry ? query.in('logo_status', ['missing', 'error']) : query.eq('logo_status', 'pending');
  if (only?.length) query = query.in('name', only);

  const { data, error } = await query;
  if (error) {
    console.error(`读取 companies 失败：${error.message}`);
    process.exit(1);
  }
  const mappedRows = ((data ?? []) as Row[]).map((r) => ({
    ...r,
    domain: r.domain || extractDomainFromWebsiteUrl(r.website),
  }));
  const rows = byJobs
    ? mappedRows
        .sort((a, b) => (jobsCountByCompany.get(b.name) ?? 0) - (jobsCountByCompany.get(a.name) ?? 0) || a.id - b.id)
        .slice(0, limit)
    : mappedRows;
  if (rows.length === 0) {
    console.log(atsOnly ? '没有待处理的公司（logo_status=pending 且 domain 为空）' : '没有待处理的公司（logo_status=pending 且 domain/website 非空）');
    return;
  }

  console.log(`待处理 ${rows.length} 家${dryRun ? '（dry-run，不写库）' : ''}`);

  // ATS 接口需要 slug：从这家公司任意一条在招岗位的 apply_url 里取一次。
  // 这是本地/生产 PostgREST 读，比抓外网快得多；读不到就跳过 ATS 这一级。
  const names = rows.map((row) => row.name);
  const applyUrls = new Map<string, string>();
  for (let i = 0; i < names.length; i += 40) {
    const chunk = names.slice(i, i + 40);
    const { data: jobRows } = await sb
      .from('jobs_search_v1')
      .select('company,apply_url')
      .in('company', chunk)
      .eq('is_active', true)
      .not('apply_url', 'is', null)
      .limit(400);
    for (const job of (jobRows ?? []) as Array<{ company: string; apply_url: string | null }>) {
      if (job.company && job.apply_url && !applyUrls.has(job.company)) {
        applyUrls.set(job.company, job.apply_url);
      }
    }
  }
  for (const row of rows) row.applyUrl = applyUrls.get(row.name) ?? null;
  console.log(`其中 ${applyUrls.size} 家能从 ATS 接口取图`);

  if (extraLogos.size > 0) {
    let matched = 0;
    for (const row of rows) {
      const url = extraLogos.get(row.name.trim().toLowerCase());
      if (url) {
        row.extraUrl = url;
        matched += 1;
      }
    }
    console.log(`其中 ${matched} 家有官方 logo 候选`);
  }

  // 没域名的公司只能靠 ATS；连 apply_url 都没有的直接跳过，不写库
  // （写了 missing 会让后面补域名时的 pending 流程看不出差别）
  const pending = atsOnly ? rows.filter((row) => Boolean(row.applyUrl)) : rows;
  if (atsOnly && pending.length === 0) {
    console.log('没有能通过 ATS 取图的公司');
    return;
  }
  if (atsOnly) console.log(`ats-only：实际处理 ${pending.length} 家（其余 ${rows.length - pending.length} 家无 apply_url，跳过）`);

  const tally = { ok: 0, missing: 0, error: 0 };

  for (let i = 0; i < pending.length; i += concurrency) {
    const slice = pending.slice(i, i + concurrency);
    const outcomes = await Promise.all(slice.map(async (row) => ({ row, outcome: await resolveLogo(row) })));

    for (const { row, outcome } of outcomes) {
      if (outcome.kind !== 'ok') {
        tally[outcome.kind] += 1;
        console.log(`  ✗ ${row.name} (${row.domain}) — ${outcome.reason}`);
        if (!dryRun) {
          await sb
            .from('companies')
            .update({
              logo_status: outcome.kind,
              logo_attempted_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', row.id);
        }
        continue;
      }

      const img = await fetchBuffer(outcome.sourceUrl);
      if (!img || img.buf.length === 0) {
        tally.error += 1;
        continue;
      }
      const info = inspectImage(img.buf);
      if (!info) {
        tally.missing += 1;
        continue;
      }
      const objectPath = `company-logos/${safeSlug(row.name)}-${row.id}.${info.ext}`;
      const publicUrl = `${url.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/${objectPath}`;

      if (dryRun) {
        tally.ok += 1;
        console.log(`  ✓ ${row.name} (${row.domain}) — ${info.width}×${info.height} ${info.mime} → ${objectPath}`);
        continue;
      }

      const up = await sb.storage.from(bucket).upload(objectPath, img.buf, {
        contentType: info.mime,
        upsert: true,
      });
      if (up.error) {
        tally.error += 1;
        console.log(`  ✗ ${row.name} — 上传失败：${up.error.message}`);
        continue;
      }

      const patch = await sb
        .from('companies')
        .update({
          logo_url: publicUrl,
          logo_source_url: outcome.sourceUrl,
          logo_status: 'ok',
          logo_attempted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
      if (patch.error) {
        tally.error += 1;
        console.log(`  ✗ ${row.name} — 写库失败：${patch.error.message}`);
        continue;
      }
      tally.ok += 1;
      console.log(`  ✓ ${row.name} (${row.domain}) — ${info.width}×${info.height} ${info.mime} → ${publicUrl}`);
    }
    console.log(`  进度 ${Math.min(i + concurrency, pending.length)}/${pending.length}`);
  }

  console.log(`\n完成：ok ${tally.ok} / missing ${tally.missing} / error ${tally.error}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});



