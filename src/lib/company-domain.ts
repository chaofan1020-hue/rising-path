/**
 * 公司域名解析的纯函数（无网络、无数据库）。
 *
 * 岗位的 `apply_url` 大多指向 ATS（greenhouse/lever/ashby/workday…），host 本身
 * 是招聘系统的域名，不能当成公司官网。这里只负责"从 URL 里取候选"，是否可信
 * 由调用方用真实 HTTP 响应（title / og:site_name）判断——AGENTS.md 明确禁止
 * 用模型或命名习惯猜测公司信息。
 */

export const ATS_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'myworkdayjobs.com',
  'workday.com',
  'oraclecloud.com',
  'phenompeople.com',
  'eightfold.ai',
  'csod.com',
  'taleo.net',
  'icims.com',
  'smartrecruiters.com',
  'workable.com',
  'breezy.hr',
  'recruitee.com',
  'teamtailor.com',
  'jobs.personio.de',
  'jobs.personio.com',
  'pinpointhq.com',
  'ats.rippling.com',
  'herp.careers',
  'jobvite.com',
  'successfactors.com',
  'bamboohr.com',
  'paylocity.com',
  'ultipro.com',
  // 12-10 实测：McKinsey 的 domain 被写成 mckinsey.avature.net，再由它推出
  // https://avature.net/ 当官网——Avature 是企业招聘站的 SaaS 域名，不是公司官网。
  'avature.net',
  'jobs2web.com',
  'brassring.com',
  'kenexa.com',
  'jobright.ai',
  'linkedin.com',
  'indeed.com',
  'grnh.se',
] as const;

export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function isAtsHost(host: string | null): boolean {
  if (!host) return false;
  return ATS_HOSTS.some((ats) => host === ats || host.endsWith(`.${ats}`));
}

/**
 * 从 ATS 的 URL 里取公司 slug。
 *   boards.greenhouse.io/acme/jobs/1        -> acme
 *   job-boards.eu.greenhouse.io/acme/jobs/1 -> acme
 *   jobs.lever.co/acme/abc-123              -> acme
 *   jobs.ashbyhq.com/acme/abc               -> acme
 *
 * Workday / Oracle Cloud 的路径段是系统词（external、hcmUI…），不是公司 slug，
 * 必须返回 null 交给调用方的 workdayTokens 处理；否则会造出 external.com。
 */
export function atsSlug(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('myworkdayjobs.com') || host.includes('oraclecloud.com')) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const first = segments[0]?.toLowerCase();
    if (!first) return null;
    if (/^(jobs?|careers?|external|ext|embed|hcmui|candidateexperience|sites?|home|login|search)$/.test(first)) return null;
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(first)) return null;
    return first;
  } catch {
    return null;
  }
}

export function normalizeCompanyName(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|company|co|group|holdings|plc|gmbh|sa|ag|bv|nv|pty)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 数据里常见的"公司名噪声"：招聘页标题、列表页后缀。 */
const NAME_NOISE = /^(careers?|jobs?|hiring|recruiting|recruitment|talent|opportunities|open|positions?|join|our|team|linkedin|page|site|official|home|working|work|at|explore|discover)$/i;
const LEGAL_SUFFIX = new Set([
  'inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company',
  'plc', 'gmbh', 'ag', 'sa', 'bv', 'nv', 'pty', 'lp', 'llp', 'the',
]);
const GEO_SUFFIX = new Set([
  'america', 'americas', 'usa', 'us', 'united', 'states', 'global', 'international', 'worldwide',
  'emea', 'apac', 'canada', 'uk', 'europe', 'australia', 'india', 'singapore', 'group', 'holdings',
]);

/**
 * 从公司名生成"候选"域名标签。**只是候选**：调用方必须过 HTTP + 标题校验，
 * 校验不过就丢弃（`Shield AI` → shield.com 这类同名不同公司靠校验挡住）。
 *
 * 生成顺序按"最可能是官网"排：去后缀拼接 > 前两词 > 全词 > 首词 > 缩写。
 * 同时给出剥掉 technologies/solutions/llc 之类尾巴的变体。
 */
export function nameSlugs(name: string): string[] {
  const base = name
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[-–—|,]/g, ' ')
    .replace(/&/g, ' ')
    .replace(/[^A-Za-z0-9' ]+/g, ' ')
    .trim();
  const words = base.split(/\s+/).filter((word) => word && !NAME_NOISE.test(word));
  if (words.length === 0) return [];
  const clean = words.filter((word) => !LEGAL_SUFFIX.has(word.toLowerCase()) && !GEO_SUFFIX.has(word.toLowerCase()));
  const core = clean.length > 0 ? clean : words;
  const joined = core.join('').toLowerCase();
  const full = words.join('').toLowerCase();
  const first = core[0]?.toLowerCase() ?? '';
  const firstTwo = core.length >= 2 ? core.slice(0, 2).join('').toLowerCase() : '';
  const acronym = core.length >= 2 ? core.map((word) => (/^[A-Z]/.test(word) ? word[0] : '')).join('').toLowerCase() : '';

  const ordered = [full, joined, firstTwo, first, acronym];
  const out: string[] = [];
  for (const slug of ordered) {
    if (!/^[a-z][a-z0-9]{2,40}$/.test(slug)) continue;
    for (const variant of [slug, slug.replace(/(llc|inc|corp|ltd|limited|group|holdings|technologies|technology|solutions|services|systems)$/, '')]) {
      if (variant.length >= 3 && !out.includes(variant)) out.push(variant);
    }
  }
  return out.slice(0, 5);
}

const MULTI_PART_SUFFIX = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.kr',
  'com.cn', 'com.br', 'com.mx', 'co.in', 'com.sg', 'com.hk', 'com.tr', 'com.tw', 'com.my', 'co.th',
]);

/** 取可注册域（eTLD+1 的近似）：careers.blackrock.com → blackrock.com。 */
export function registrableDomain(host: string): string {
  const clean = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const parts = clean.split('.');
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_SUFFIX.has(lastTwo)) return parts.slice(-3).join('.');
  return lastTwo;
}

/**
 * 判定一个页面的 title / og:site_name 是否"就是这个公司"。
 *
 * 12-04 的教训：只要求"命中一半 token"会把 Shield AI 匹配到 shield.com
 * （另一家公司）。规则改成：
 *   - 长度 ≥4 的 token 必须作为子串出现；
 *   - 长度 2–3 的 token 必须整词出现（避免 "ai" 命中 "careers"）；
 *   - 至少有一个长度 ≥3 的 token。
 *
 * 宁可判否（漏），不可判是（错标）——错标的 logo 比没有 logo 更伤信任。
 * 漏掉的走 D8 的人工补录清单。
 */
export function looksLikeCompany(company: string, pageText: string): boolean {
  const tokens = [...new Set(normalizeCompanyName(company).split(' ').filter((t) => t.length >= 2))];
  if (tokens.length === 0) return false;
  if (Math.max(...tokens.map((t) => t.length)) < 3) return false;

  const page = ` ${normalizeCompanyName(pageText)} `;
  return tokens.every((t) => (t.length <= 3 ? page.includes(` ${t} `) : page.includes(t)));
}

export function titleOf(html: string): string | null {
  const title = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1];
  if (title) return title.replace(/\s+/g, ' ').trim();
  const og = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{1,200})["']/i)?.[1];
  return og ? og.trim() : null;
}

/**
 * 公司名的"可验证变体"：多品牌名（BoxLunch & Hot Topic）、带括号别名
 * （RTX (Raytheon)）都要能分别拿去校验，否则官网标题只提其中一个品牌时会漏。
 * 只拆 & / 以及括号；拆出来的部分必须自身能过长 token 检查。
 */
export function companyNameVariants(name: string): string[] {
  const base = name.replace(/\s+/g, ' ').trim();
  const parts: string[] = [base];
  const parenthetical = [...base.matchAll(/\(([^)]{2,60})\)/g)].map((m) => m[1].trim());
  parts.push(...parenthetical);
  for (const chunk of base.replace(/\([^)]*\)/g, ' ').split(/\s*(?:&|\/|\band\b)\s*/i)) {
    if (chunk.trim().length >= 3) parts.push(chunk.trim());
  }
  const seen = new Set<string>();
  return parts.filter((part) => {
    const key = part.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return /[A-Za-z]{2}/.test(part);
  });
}

/**
 * 停放域名（parked domain）识别。
 *
 * 12-04 的 northropgrumman.io 标题就是 "northropgrumman.io"，而公司名恰好能被它命中；
 * 但要小心反向误判：官网标题常常就是公司名本身（spacex.com → "SpaceX"），
 * 不能把"标题==域名标签"当停放。只有标题带上 TLD（"spacex.com" / "spacex com"）
 * 或出现停放/出售话术时才算。
 */
export function isParkedTitle(title: string | null, domain: string): boolean {
  if (!title) return false;
  if (title.trim().length < 4) return true;
  const clean = domain.toLowerCase();
  const bare = clean.replace(/\.[a-z.]+$/, '').replace(/[^a-z0-9]/g, '');
  const tld = clean.split('.').pop() ?? '';
  const compact = normalizeCompanyName(title).replace(/\s+/g, '');
  if (bare && tld && compact === `${bare}${tld}`) return true;
  return /\b(for sale|buy this domain|domain for sale|parked domain|this domain is parked|coming soon|under construction|future home|resources and information|premium domain|strategic-grade domain|domain names? for)\b/i.test(title);
}
