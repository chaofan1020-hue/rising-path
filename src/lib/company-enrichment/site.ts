/**
 * 官网兜底抓取：只在 SEC / Wikidata / Wikipedia 都拿不到描述时才跑。
 *
 * 复用 `src/lib/company-profile.ts` 的抽取器（不重写规则），这里只负责
 * "抓哪几页"和"多页里挑字段最全的一页"：
 *   - 首页 + 最多 2 个 about/company 页（10s 超时、2MB 上限）
 *   - 字段必须出自同一页，sourceUrl 记录该页
 */

import { pickAboutLinks } from '../company-profile';
import { extractCompanyProfile, type ExtractedProfile } from '../company-profile';
import { isAtsHost } from '../company-domain';
import type { SiteProfile } from './types';
import { canonicalSizeBand, hostOfUrl, normalizeCompanyName, textOrNull } from './normalize';

const TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
export const SITE_USER_AGENT = 'LiorvixBot/1.0 (+https://liorvix.com; company profile fetch)';

export interface SitePage {
  url: string;
  html: string;
}

async function fetchHtml(url: string, fetchImpl: typeof fetch): Promise<SitePage | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': SITE_USER_AGENT,
        accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml/i.test(contentType)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_HTML_BYTES) return null;
    return { url: res.url || url, html: buf.toString('utf8') };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 首页 + about 候选 + 兜底路径，去重后最多 3 页。 */
export function candidatePageUrls(homeUrl: string, homeHtml: string): string[] {
  const links = pickAboutLinks(homeHtml, homeUrl);
  let origin = '';
  try {
    origin = new URL(homeUrl).origin;
  } catch {
    return [];
  }
  const fallbacks = ['/about', '/about-us', '/company', '/facts-and-figures'].map((p) => `${origin}${p}`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of [...links, ...fallbacks]) {
    const key = url.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
    if (out.length >= 3) break;
  }
  return out;
}

function scoreProfile(profile: ExtractedProfile): number {
  return (profile.description ? 4 : 0)
    + (profile.hq ? 1 : 0)
    + (profile.sizeBand ? 1 : 0)
    + (profile.industries.length ? 1 : 0)
    + (profile.confidence === 'ok' ? 3 : 0);
}

/** 一句话简介的最短长度：低于这个长度基本都是导航/标题碎片。 */
export const MIN_DESCRIPTION_LENGTH = 25;

/** 页面标题/栏目名伪装成描述的开头（中文站也常见 About us / Welcome）。 */
const TITLE_LIKE_START = /^(fact|facts|figures|about us|about|welcome|home|homepage|overview|company overview)\b/i;
/** Bosch 实测："Fact and figures about the Bosch group at a glance"。 */
const AT_A_GLANCE = /at a glance/i;
/**
 * 停放域名 / 招聘页文案：这两类文本经常出现在 careers 子域或过期域名上，
 * 描述的是"这个页面"而不是"这家公司"。命中任意一处即视为没有简介。
 *   - "PulseHealthCare.com - a great premium domain available for sale"
 *   - "Search open positions at Qualcomm" / "Browse available job openings at BlackRock"
 *   - "Join the Instacart team"
 */
const PARKED_DOMAIN = /(?:domain|website) (?:name )?(?:is )?for sale|buy (?:this|the) domain|premium domain|parked (?:domain|free)|make (?:us )?an offer/i;
const JOB_BOARD_COPY = /search (?:open )?positions|view (?:open )?(?:positions|jobs)|browse (?:available )?(?:jobs|openings)|job openings|now hiring|we(?:'|’| a)re hiring|apply now|open positions at|discover careers|career opportunities|grow your career|build your career|explore careers|^(?:join|start) (?:the|our|with)\b/i;

/**
 * 站内导航/营销 CTA：官网首页与 about 页的 hero 文案常是祈使句
 *   - "Find Jobs US External Careers"（Deloitte 的 careers 站）
 *   - "Learn how we can accelerate your mission."（MetroStar）
 *   - "Discover Fidelity Investments" / "Watch Freeform original TV shows"
 * 这些是"这个页面让你做什么"，不是"这家公司是什么"。
 */
const CTA_START = /^(?:discover|watch|learn|find|join|get|explore|send|book|download|see|start|sign|apply|read|shop|buy|try|request|contact|schedule)\b/i;
/** 竖线连起来的多半是「品牌 | 口号」式标题。 */
const HEADING_SEPARATOR = /\|/;
/**
 * 短标题：45 字以内又没有动词短语的，基本都是栏目名或口号
 *   - "GRVTY | Answer the Challenge" / "Software for Hardware"
 *   - "World leader in head technologies"
 *   - "Advanced IT Consulting Solutions"
 * 有谓语的短句（"Cursor is the best AI coding agent."）保留。
 */
const VERB_PHRASE = /\b(?:is|are|was|were|has|have|helps?|provides?|offers?|builds?|makes?|designs?|develops?|creates?|operates?|delivers?|enables?|serves?|manufactures?|produces?|supplies?|specializes?|powers?|runs?|leads?|connects?|protects?|manages?|focused|unlocks?|unlocking)\b/i;

/**
 * 总部字段只接受"地名"级文本。官网正文常抽到 "30 Pasir Panjang Rd, #16-31/32,
 * Singapore 117440" 这种完整地址，写进 hq_country 会把国家列变成邮寄地址。
 */
const ADDRESS_LIKE_HQ = /\d{2,}|p\.?o\.? box|suite\s+\d/i;

/**
 * 官网描述质量门槛（只作用于本站 adapter，不改共享抽取器）：
 * 太短、以栏目名开头、含 "at a glance"、或归一后就是公司名本身，都视为
 * "没有描述"——该字段留空，也就不会把 profile_status 写成 ok。
 */
export function isUsableSiteDescription(value: string | null | undefined, companyName: string): boolean {
  const text = textOrNull(value);
  if (!text) return false;
  if (text.length < MIN_DESCRIPTION_LENGTH) return false;
  if (TITLE_LIKE_START.test(text)) return false;
  if (AT_A_GLANCE.test(text)) return false;
  if (PARKED_DOMAIN.test(text)) return false;
  if (JOB_BOARD_COPY.test(text)) return false;
  if (HEADING_SEPARATOR.test(text)) return false;
  if (CTA_START.test(text)) return false;
  if (text.length < 45 && !VERB_PHRASE.test(text)) return false;
  if (normalizeCompanyName(text) === normalizeCompanyName(companyName)) return false;
  return true;
}

/** 一页 → SiteProfile。字段都来自该页，不做跨页拼装。 */
export function toSiteProfile(profile: ExtractedProfile, companyName: string): SiteProfile {
  const hq = textOrNull(profile.hq);
  return {
    description: isUsableSiteDescription(profile.description, companyName) ? textOrNull(profile.description) : null,
    hq: hq && hq.length <= 60 && !ADDRESS_LIKE_HQ.test(hq) ? hq : null,
    sizeBand: canonicalSizeBand(profile.sizeBand),
    industries: profile.industries.map((item) => item.trim()).filter(Boolean).slice(0, 2),
    sourceUrl: profile.sourceUrl,
    confidence: profile.confidence,
  };
}

/**
 * 抓官网并选"字段最全"的一页。域名不可用 / 页面全挂时返回 null。
 * 注意：不是所有公司都有 domain（5,228 家里只有 1,052 家有），
 * 没有域名的公司直接跳过官网源。
 */
export async function loadSiteProfile(
  companyName: string,
  domain: string | null,
  fetchImpl: typeof fetch,
): Promise<SiteProfile | null> {
  const host = hostOfUrl(domain ? `https://${domain}` : null);
  if (!host) return null;
  // 企业招聘站 SaaS（avature / greenhouse / workday…）不是公司官网：
  // 抓到的"简介"是招聘页文案，写进 website 还会把 avature.net 当官网。
  if (isAtsHost(host)) return null;

  const home = await fetchHtml(`https://${host}/`, fetchImpl);
  if (!home) return null;

  const pages: SitePage[] = [home];
  for (const url of candidatePageUrls(home.url, home.html)) {
    const page = await fetchHtml(url, fetchImpl);
    if (page) pages.push(page);
  }

  const ranked = pages
    .map((page) => extractCompanyProfile(page.html, page.url, companyName))
    .sort((a, b) => scoreProfile(b) - scoreProfile(a));
  const best = ranked[0];
  if (!best) return null;

  const site = toSiteProfile(best, companyName);
  const hasAny = Boolean(site.description || site.hq || site.sizeBand || site.industries.length);
  return hasAny ? site : null;
}
