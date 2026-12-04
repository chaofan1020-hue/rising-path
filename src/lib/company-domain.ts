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
  'jobvite.com',
  'successfactors.com',
  'bamboohr.com',
  'paylocity.com',
  'ultipro.com',
  'jobright.ai',
  'linkedin.com',
  'indeed.com',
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
 */
export function atsSlug(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean);
    const first = segments[0]?.toLowerCase();
    if (!first || first === 'jobs' || first === 'job' || first === 'careers') return null;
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

/**
 * 判定一个页面的 title / og:site_name 是否"就是这个公司"。
 * 规则：归一化后，公司名的主要 token 至少命中一半，且最短 token 长度 ≥3。
 * 宁可判否（漏），不可判是（错标）——错标的 logo 比没有 logo 更伤信任。
 */
export function looksLikeCompany(company: string, pageText: string): boolean {
  const companyTokens = normalizeCompanyName(company).split(' ').filter((t) => t.length >= 3);
  if (companyTokens.length === 0) return false;
  const page = ` ${normalizeCompanyName(pageText)} `;
  const hits = companyTokens.filter((t) => page.includes(` ${t} `) || page.includes(t)).length;
  return hits / companyTokens.length >= 0.5;
}

export function titleOf(html: string): string | null {
  const title = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1];
  if (title) return title.replace(/\s+/g, ' ').trim();
  const og = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{1,200})["']/i)?.[1];
  return og ? og.trim() : null;
}

/**
 * 停放域名（parked domain）识别：标题就是域名本身、或短于 4 个字符。
 * 12-04 实测：northropgrumman.io 的标题就是 "northropgrumman.io"，而公司名
 * “Northrop Grumman” 恰好能被它命中——不加这条会把停放站当成官网。
 */
export function isParkedTitle(title: string | null, domain: string): boolean {
  if (!title) return false;
  const bare = domain.replace(/\.[a-z]+$/i, '').replace(/[^a-z0-9]/g, '');
  const t = normalizeCompanyName(title)
    .replace(/\s+/g, '')
    .replace(/(com|net|org|io|co|ai|app|site)$/, '');
  return t === bare || t.length < 4;
}
