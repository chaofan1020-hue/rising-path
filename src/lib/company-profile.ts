/**
 * 公司档案抽取（纯函数，无网络、无数据库）。
 *
 * 只做一件事：从"这家公司自己的页面"里，把**页面上写着的**行业 / 规模 / 总部 /
 * 一句话描述读出来。读不到就返回 null——不用模型补、不按域名猜、不从岗位反推
 * （D9：官网抽取，profile_source_url 必填，禁止模型生成）。
 *
 * 为什么所有字段强制来自同一个页面：`companies` 只有一列 `profile_source_url`，
 * 一页一源才能让"这条档案出自哪里"经得起复核。调用方会抓首页 + 最多两个
 * about/company 页，逐个抽，最后选字段最全的那一页。
 */

import { looksLikeCompany, titleOf } from './company-domain';

export type IndustryLabel = string;

export interface ExtractedProfile {
  description: string | null;
  hq: string | null;
  sizeBand: string | null;
  industries: IndustryLabel[];
  sourceUrl: string;
  /** ok = 页面确认属于这家公司；review = 有值但证据不硬，进人工队列 */
  confidence: 'ok' | 'review';
  reasons: string[];
}

const ENTITIES: Record<string, string> = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', times: '×', deg: '°',
};

export function decodeHtml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (raw, code: string) => {
    if (code.startsWith('#')) {
      const num = code[1]?.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(num) && num > 0 && num <= 0x10ffff ? String.fromCodePoint(num) : raw;
    }
    return ENTITIES[code.toLowerCase()] ?? raw;
  });
}

export function htmlToText(html: string, limit = 40_000): string {
  return decodeHtml(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/**
 * 正文段落（只取 <p>，跳过导航/页脚/菜单）。
 * 整页 text 里塞满了菜单和页脚，用它对行业词表做匹配会把 "logistics"
 * 这种导航词算成公司行业（12-04 实测 Bosch 被误判成物流/软件）。
 */
export function paragraphText(html: string, limit = 1_500): string {
  const paragraphs: string[] = [];
  for (const match of html.matchAll(/<p\b[^>]*>([\s\S]{0,1500}?)<\/p>/gi)) {
    const text = htmlToText(match[1], 600);
    if (text.length >= 40) paragraphs.push(text);
    if (paragraphs.length >= 6) break;
  }
  return paragraphs.join(' ').slice(0, limit);
}

/** 取 meta 内容；兼容 name/property 两种写法与属性顺序颠倒。 */
export function metaContent(html: string, key: string): string | null {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta[^>]+(?:name|property|itemprop)=["']${k}["'][^>]*content=["']([^"']{1,800})["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']{1,800})["'][^>]*(?:name|property|itemprop)=["']${k}["']`, 'i'),
  ];
  for (const re of patterns) {
    const hit = html.match(re)?.[1];
    if (hit) return cleanText(hit);
  }
  return null;
}

export function cleanText(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = decodeHtml(value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .trim();
  return text || null;
}

type JsonObject = Record<string, unknown>;

/** 从页面里挑出 schema.org Organization 一类的节点（含 @graph 展开）。 */
export function organizationNodes(html: string): JsonObject[] {
  const out: JsonObject[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(re)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      continue;
    }
    const roots = Array.isArray(parsed) ? parsed : [parsed];
    for (const root of roots) {
      if (!root || typeof root !== 'object') continue;
      const graph = (root as JsonObject)['@graph'];
      const nodes = Array.isArray(graph) ? graph : [root];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const type = String((node as JsonObject)['@type'] ?? '');
        if (/organization|corporation|localbusiness|company/i.test(type)) out.push(node as JsonObject);
      }
    }
  }
  return out;
}

/**
 * 找出"关于我们"候选链接，按可信度排序。
 * 新闻/博客/招聘/联系/领导层这些带 "about" 字样的页面是主要噪声源，直接扣分。
 */
export function pickAboutLinks(html: string, pageUrl: string): string[] {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return [];
  }
  const baseHost = base.hostname.replace(/^www\./, '');
  const scored = new Map<string, number>();

  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"'#]{1,300})["'][^>]*>([\s\S]{0,160}?)<\/a>/gi)) {
    const href = match[1].trim();
    if (!href || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    const host = url.hostname.replace(/^www\./, '');
    if (host !== baseHost && !host.endsWith(`.${baseHost}`)) continue;
    if (/\.(pdf|jpe?g|png|gif|svg|webp|zip|mp4)$/i.test(url.pathname)) continue;
    url.hash = '';
    const path = url.pathname.toLowerCase();
    if (path === '/' || path === '') continue;
    // 新闻/博客/press 页常带着 /about 前缀，标题也能匹配公司名，但内容是单条消息
    if (/\/(news|blog|press|events?|search)(\/|$)/.test(path)) continue;

    const label = htmlToText(match[2]).toLowerCase();
    let score = 0;
    if (/^\/(about|about-us|aboutus|company|our-company)(\/|$)/.test(path)) score += 10;
    else if (path.includes('/about')) score += 6;
    else if (path.includes('/company')) score += 4;
    // 同分时"关于我们"优先于"公司"页
    if (/^\/about/.test(path)) score += 1;
    if (/who-we-are|our-story|our-mission|mission/.test(path)) score += 5;
    // 规模/人数常挂在 facts & figures / company profile 这类子页上
    if (/facts|figures|at-a-glance|company-profile|company-facts/.test(path)) score += 7;
    if (/^(about( us)?|our company|company|who we are|about .+|company .+)$/.test(label)) score += 5;
    else if (label.includes('about') || label.includes('company')) score += 2;
    if (/news|blog|press|careers|jobs|contact|leadership|investor|product|pricing|support|login|privacy|terms|search|event/.test(path)) score -= 8;
    if (score <= 0) continue;
    const key = url.toString();
    scored.set(key, Math.max(score, scored.get(key) ?? 0));
  }

  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, 6)
    .map(([url]) => url);
}

/** 已知的无意义描述（cookie 提示、空壳页、验证页）。 */
const JUNK_DESCRIPTION = /cookie|javascript|enable js|subscribe|newsletter|sign in|log in|access denied|page not found|404|not found|coming soon|under construction|maintenance/i;

export function cleanDescription(raw: string | null): { value: string | null; truncated: boolean } {
  const cleaned = (cleanText(raw) ?? '')
    // 有些站点的 meta description 直接是 "<title> | <tagline>"，去掉标题前缀
    .replace(/^about\s+[^|]{1,40}\|\s*/i, '')
    .trim();
  if (!cleaned) return { value: null, truncated: false };
  if (cleaned.length < 20) return { value: null, truncated: false };
  if (JUNK_DESCRIPTION.test(cleaned) && cleaned.length < 120) return { value: null, truncated: false };
  if (cleaned.length <= 300) return { value: cleaned, truncated: false };
  const slice = cleaned.slice(0, 300);
  const cut = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (cut >= 80) return { value: slice.slice(0, cut + 1).trim(), truncated: false };
  return { value: `${slice.trimEnd()}…`, truncated: true };
}

export const SIZE_BANDS = [
  { max: 10, label: '1-10' },
  { max: 50, label: '11-50' },
  { max: 200, label: '51-200' },
  { max: 500, label: '201-500' },
  { max: 1_000, label: '501-1,000' },
  { max: 5_000, label: '1,001-5,000' },
  { max: 10_000, label: '5,001-10,000' },
  { max: Number.POSITIVE_INFINITY, label: '10,001+' },
] as const;

export function sizeBandFromCount(count: number | null | undefined): string | null {
  if (!count || !Number.isFinite(count) || count <= 0) return null;
  return SIZE_BANDS.find((band) => count <= band.max)?.label ?? null;
}

function asCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  if (typeof value === 'string') {
    const digits = value.replace(/[^\d]/g, '');
    if (!digits) return null;
    const n = Number(digits);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const n = asCount(item);
      if (n) return n;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    const obj = value as JsonObject;
    const direct = asCount(obj.value);
    if (direct) return direct;
    const min = asCount(obj.minValue);
    const max = asCount(obj.maxValue);
    if (min && max) return Math.round((min + max) / 2);
    return min ?? max;
  }
  return null;
}

function addressLabel(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const text = cleanText(value);
    return text && text.length <= 90 && text.includes(',') ? text : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const label = addressLabel(item);
      if (label) return label;
    }
    return null;
  }
  if (typeof value === 'object') {
    const obj = value as JsonObject;
    const pick = (v: unknown): string | null => {
      if (typeof v === 'string') return cleanText(v);
      if (v && typeof v === 'object') {
        const name = (v as JsonObject).name;
        return typeof name === 'string' ? cleanText(name) : null;
      }
      return null;
    };
    const parts = [pick(obj.addressLocality), pick(obj.addressRegion), pick(obj.addressCountry)]
      .filter((part): part is string => Boolean(part));
    if (parts.length >= 2) return parts.join(', ');
    if (parts.length === 1 && obj.addressCountry) return parts[0];
  }
  return null;
}

const HQ_KEYWORD = /\b(?:headquartered|head office|global headquarters|corporate headquarters|world headquarters|international headquarters|worldwide headquarters)\b(?:\s*(?:is|are))?(?:\s*located)?\s*in\s+/gi;
// 地名只收"每个词都大写"的片段（允许 of/de/la 这类连接词），否则会把
// "Denver, Colorado. Jviation was a progressive airport planning" 整句吞进来。
const HQ_PLACE = /^([\p{Lu}][\p{L}\p{M}'-]*(?:\s+(?:(?:of|de|la|del|los|las|the|and)\s+)?[\p{Lu}][\p{L}\p{M}'-]*){0,4}(?:,\s*[\p{Lu}][\p{L}\p{M}'-]*(?:\s+(?:(?:of|de|la|del|los|las|the|and)\s+)?[\p{Lu}][\p{L}\p{M}'-]*){0,3}){0,2})/u;
/** "欧洲总部在阿姆斯特丹"不是公司总部，命中前先看前缀。 */
const HQ_REGIONAL = /\b(?:regional|europe|european|asia|asian|apac|emea|americas|latin|africa|india|japan|china|middle east|australia|canada|uk)\b/i;

function trimPlace(value: string): string {
  return value.replace(/[.,;:)\]]+$/, '').replace(/\s+/g, ' ').trim();
}

export function hqFromText(text: string): string | null {
  for (const match of text.matchAll(HQ_KEYWORD)) {
    const prefix = text.slice(Math.max(0, (match.index ?? 0) - 60), match.index ?? 0);
    if (HQ_REGIONAL.test(prefix)) continue;
    const rest = text.slice((match.index ?? 0) + match[0].length);
    const hit = rest.match(HQ_PLACE)?.[1];
    if (!hit) continue;
    const place = trimPlace(hit);
    if (place.length < 3 || place.length > 80) continue;
    if (/\b(we|our|the|this|which|where|and|with|from|about|company)\b/i.test(place)) continue;
    return place;
  }
  return null;
}

const EMPLOYEE_PATTERNS = [
  /(?:over|more than|nearly|about|approximately|around|some)?\s*(\d[\d,.]{0,10})\s*\+?\s*(?:global\s+|full-time\s+|worldwide\s+|total\s+)?(?:employees|team members|people|staff|associates|colleagues)\b/i,
  /\bteam of\s+(\d[\d,.]{0,10})\s*\+?\s*(?:people|employees|experts|engineers|professionals)\b/i,
];

export function employeeCountFromText(text: string): number | null {
  for (const pattern of EMPLOYEE_PATTERNS) {
    const hit = text.match(pattern)?.[1];
    if (!hit) continue;
    const n = Number(hit.replace(/[^\d]/g, ''));
    if (Number.isFinite(n) && n >= 10 && n <= 5_000_000) return n;
  }
  return null;
}

/**
 * 行业词表：precision 优先（单一真相源，供官网抽取与每周自愈共用）。
 * strong = 定义性名词（"bank" "insurer" "airline"），命中即基本定性；
 * weak = 辅助词，单独命中不落地。宁可 industry 为空，也不给错标签。
 *
 * 严禁使用容易在 IT/JD 正文误触发的裸词（例如裸 `infrastructure`、`construction`、
 * `shipping`、`payments`、`utility`、`defense`、`publishing`）。
 */
const INDUSTRY_RULES: Array<{ label: string; strong: RegExp; weak?: RegExp }> = [
  { label: 'Artificial Intelligence', strong: /\b(?:artificial intelligence|generative ai|ai[- ]native|ai agents?|revenue agent platform|agent intelligence|foundation models?|large language models?|llms?|frontier ai|frontier lab|gpu cloud|neocloud|ai infrastructure|physical ai|machine learning platforms?|autonomous ai|ai operations cloud|multimodal ai|ai training|ai inference|train and scale ai|ai operating system|ai coding agents?|intelligent systems company)\b/i },
  { label: 'Banking', strong: /(?<!\b(?:food|blood|power|river|west|data|word|test)\s+)\b(?:banks?|banking|neobanks?|credit unions?)\b/i, weak: /\bdeposits?\b|\bloans?\b/i },
  { label: 'Insurance', strong: /\b(?:insurers?|reinsurance|underwriting|insurtech|insurance (?:broker(?:age|s)?|compan(?:y|ies)|carriers?|plans?|products?|services?|industry|platform|provider)|health insurance (?:compan(?:y|ies)|carriers?|plans?|providers?))\b/i, weak: /\bpolicyholders?\b/i },
  { label: 'Financial Services', strong: /\b(?:fintech|financial technology|financial data|financial,?\s+software|payment processing|payments? platforms?|payment infrastructure|payment orchestration|payment services?|payment solutions?|payment gateways?|credit infrastructure|corporate cards?|expense management|spend management|asset management|wealth management|capital markets|investment banks?|investment banking|private equity|venture capital|hedge funds?|trading firms?|quantitative trading|proprietary trading|alternative investment|sovereign wealth funds?|registered investment advis(?:er|or)s?|digital assets?|financial infrastructure|financial services|(?<!freight\s+)brokerages?|stocks?,?\s+etfs?|equity and index options|payroll)\b/i, weak: /\bpayments?\b|\blending\b|\bfinancing\b/i },
  { label: 'Healthcare', strong: /\b(?:hospitals?|healthcare|health care|healthtech|health tech|clinics?|medical cent(?:er|re)s?|health systems?|senior care|memory care|home care|telehealth|patient care|nursing|behavioral health|mental health|psychiatry|dental|medical front office|electronic health records?|ehr|practice management|sleep tracker|medically tailored|health plans?|care delivery|clinical research)\b/i },
  { label: 'Pharmaceuticals & Biotech', strong: /\b(?:pharmaceuticals?|pharma|biopharma|biotech(?:nology)?|drug discovery|clinical[- ]stage|therapeutics|genomics|oncology|sequencing infrastructure|modern biology|life sciences|biomedical)\b/i },
  { label: 'Medical Devices', strong: /\b(?:medical devices?|diagnostics|surgical|implants?)\b/i },
  { label: 'Cybersecurity', strong: /\b(?:cybersecurity|cyber security|security platforms?|threat detection|threat intelligence|zero[- ]trust|endpoint security|identity management|identity platform|identity verification|fraud prevention|single sign-on|ssl certificate|public key infrastructure|trust infrastructure|infosec|password manager|protect passwords)\b/i },
  { label: 'Semiconductors', strong: /\b(?:semiconductors?|chipmakers?|chip design|integrated circuits|microprocessors?|silicon photonics|fpga|asic)\b/i },
  { label: 'Aerospace & Defense', strong: /\b(?:aerospace|defense (?:contractor|compan(?:y|ies)|technology|systems?|industry|sector)|national defense|defence|spacecraft|space exploration|lunar|satellites?|missiles?|national security|battlespace|precision strike|aviation|avionics)\b/i },
  { label: 'Automotive', strong: /\b(?:automotive|automakers?|carmakers?|vehicle manufacturers?|commercial vehicles?|electric vehicles?|automobiles?)\b/i },
  { label: 'Manufacturing', strong: /\b(?:manufacturers?|manufacturing|industrial groups?|machinery|factor(?:y|ies)|precision engineering|fabrication)\b/i },
  { label: 'Energy & Utilities', strong: /\b(?:energy compan(?:y|ies)|energy solutions?|energy storage|integrated energy|electric utilities|water utilities|energy utilities|public utilities|utility compan(?:y|ies)|oil and gas|renewable energy|clean energy|solar|wind power|wind turbines?|electric grid|nuclear power|power generation|co2 emissions|decarbonization|battery storage|ev charging|electric charging station)\b/i },
  { label: 'Chemicals & Materials', strong: /\b(?:chemicals?|specialty materials|advanced materials|polymers?)\b/i },
  { label: 'Telecommunications', strong: /\b(?:telecom|telecommunications|wireless carriers?|broadband|mobile networks?|communications (?:company|platform|infrastructure|services?))\b/i },
  { label: 'Software', strong: /\b(?:software compan(?:y|ies)|software platforms?|saas|cloud platforms?|cloud provider|cloud infrastructure|developer platforms?|developer tools?|work management platforms?|data platforms?|analytics platforms?|design platforms?|compiler|it operations|data centers?|transactional database|operating system|software)\b/i },
  { label: 'Retail & E-commerce', strong: /\b(?:retailers?|retail chains?|e-commerce|ecommerce|online marketplaces?|grocery chains?|supermarkets?|department stores?|designer rental|pre-loved fashion|ticket resale)\b/i },
  { label: 'Consumer Goods', strong: /\b(?:consumer goods|consumer products|apparel|footwear|cosmetics|skincare|food and beverage|specialty food|home comfort)\b/i },
  { label: 'Media & Entertainment', strong: /\b(?:media compan(?:y|ies)|entertainment|film studios?|television networks?|streaming services?|video games?|gaming compan(?:y|ies)|gaming studio|professional (?:baseball|basketball|football|hockey|soccer) league|sports league|primary ticket outlet)\b/i },
  { label: 'Education', strong: /\b(?:universit(?:y|ies)|colleges?|school districts?|charter schools?|edtech|education technology|online learning)\b/i },
  { label: 'Professional Services', strong: /\b(?:consulting firms?|consultanc(?:y|ies)|advisory firms?|professional services|accounting firms?|audit firms?|systems integrators?|it services)\b/i },
  { label: 'Legal Services', strong: /\b(?:law firms?|legal services|attorneys at law)\b/i },
  { label: 'Real Estate & Construction', strong: /\b(?:real estate|property management|property developers?|construction compan(?:y|ies)|construction industry|industrial construction|general contractors?|homebuilders?|commercial real estate|proptech|residential (?:housing|communities|properties)|housing (?:company|operator)|flex-living|affordable housing|multifamily|architecture firms?|civil engineering|structural engineering|landscape architecture|building engineering|home building|drywall)\b/i },
  { label: 'Transportation & Logistics', strong: /\b(?:logistics (?:compan(?:y|ies)|provider|platform|software|services?|solutions?)|third-party logistics|\b3pl\b|freight|shipping compan(?:y|ies)|couriers?|airlines?|railroads?|trucking|delivery (?:compan(?:y|ies)|services?)|maritime|cargo|conveying|palletizing|transportation (?:consulting|engineering|planning|services?))\b/i, weak: /\bsupply chain\b/i },
  { label: 'Hospitality & Travel', strong: /\b(?:hotels?|hospitality|restaurant chains?|travel compan(?:y|ies)|tourism)\b/i },
  { label: 'Nonprofit', strong: /\b(?:nonprofits?|non-profits?|charities|charity|ngos?|501\(c\)\(3\))\b/i },
  { label: 'Government', strong: /\b(?:government agenc(?:y|ies)|federal agenc(?:y|ies)|public sector|municipal)\b/i },
  { label: 'Agriculture & Food', strong: /\b(?:agriculture|farming|food production|agtech|livestock)\b/i },
  { label: 'Staffing & Recruiting', strong: /\b(?:staffing|recruiting|talent agenc(?:y|ies)|workforce solutions)\b/i },
  { label: 'Marketing & Advertising', strong: /\b(?:marketing agenc(?:y|ies)|advertising agenc(?:y|ies)|creative agenc(?:y|ies)|pr agenc(?:y|ies)|media agenc(?:y|ies))\b/i },
];

/** 命中 strong 记 3 分，weak 记 1 分；取 ≥3 分且与第二名拉开差距的最多 2 个。 */
export function inferIndustries(text: string): IndustryLabel[] {
  if (!text) return [];
  const scored = INDUSTRY_RULES.map((rule) => {
    const strongHits = countRealHits(text, rule.strong);
    const weakHits = rule.weak ? countRealHits(text, rule.weak, 1) : 0;
    return { label: rule.label, score: Math.min(strongHits, 2) * 3 + Math.min(weakHits, 1) };
  })
    .filter((item) => item.score >= 3)
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top) return [];
  const labels = [top.label];
  const second = scored[1];
  if (second && second.score >= 3 && top.score - second.score <= 3) labels.push(second.label);
  return labels.slice(0, 2);
}

/** 「largest network of banks」「covered by insurance」「helps nonprofits」说的是客户行业或福利，不是自己的行业。 */
const SERVED_CONTEXT = /\b(?:serving|serves|served|helps?|helping|customers?|clients?|partners?|network of|used by|trusted by|covered by|accepted by|benefits include|401\(k\))\b/i;

function countRealHits(text: string, re: RegExp, maxHits = 2): number {
  let hits = 0;
  for (const match of text.matchAll(new RegExp(re.source, 'gi'))) {
    const prefix = text.slice(Math.max(0, (match.index ?? 0) - 45), match.index ?? 0);
    if (SERVED_CONTEXT.test(prefix)) continue;
    hits += 1;
    if (hits >= maxHits) break;
  }
  return hits;
}

function pageLooksLikeCompany(html: string, companyName: string): boolean {
  const title = titleOf(html) ?? metaContent(html, 'og:site_name');
  if (title && looksLikeCompany(companyName, title)) return true;
  const siteName = metaContent(html, 'og:site_name');
  if (siteName && looksLikeCompany(companyName, siteName)) return true;
  return false;
}

/**
 * 从一页 HTML 抽档案。所有字段都出自这一页；调用方负责挑"字段最全"的那一页。
 */
export function extractCompanyProfile(html: string, pageUrl: string, companyName: string): ExtractedProfile {
  const reasons: string[] = [];
  const orgs = organizationNodes(html);
  const org = orgs[0] ?? null;

  // 描述：JSON-LD 的 Organization.description 最干净，其次 og/description
  let description: string | null = null;
  let truncated = false;
  const orgDescription = org && typeof org.description === 'string' ? org.description : null;
  for (const raw of [orgDescription, metaContent(html, 'og:description'), metaContent(html, 'description')]) {
    const cleaned = cleanDescription(raw);
    if (cleaned.value) {
      description = cleaned.value;
      truncated = cleaned.truncated;
      break;
    }
  }
  if (truncated) reasons.push('description 截断');

  // 总部允许在整页里找（"Headquartered in ..." 常在正文/页脚），但排除区域总部
  const plainText = htmlToText(html);
  const prose = `${description ?? ''} ${paragraphText(html)}`;
  const structuredHq = org ? addressLabel(org.address) : null;
  const hq = structuredHq ?? hqFromText(plainText);
  if (!hq) reasons.push('no hq');

  // 规模：结构化人数优先，其次公司自述里的显式措辞（正文段落，不含菜单）
  const documentedCount = org ? asCount(org.numberOfEmployees) : null;
  const sizeBand = sizeBandFromCount(documentedCount ?? employeeCountFromText(prose));
  if (!sizeBand) reasons.push('no size');

  // 行业：只看公司怎么介绍自己。about 页正文里常出现 "we serve healthcare
  // customers"（客户行业）和 "business sectors: A, B, C"（只列举部分板块），
  // 用整页匹配会把 Bosch 判成 Consumer Goods、把 Databricks 判成 Nonprofit。
  const structuredIndustry = org && typeof org.industry === 'string'
    ? org.industry.split(/[,;|]/).map((item) => cleanText(item)).filter((item): item is string => typeof item === 'string' && item.length <= 32).slice(0, 2)
    : [];
  const industries = structuredIndustry.length > 0 ? structuredIndustry : inferIndustries(description ?? '');
  if (industries.length === 0) reasons.push('no industry');

  const verified = pageLooksLikeCompany(html, companyName);
  if (!verified) reasons.push('title 未确认公司');

  let confidence: ExtractedProfile['confidence'] = verified ? 'ok' : 'review';
  if (!description) {
    confidence = 'review';
    reasons.push('no description');
  }

  return { description, hq, sizeBand, industries, sourceUrl: pageUrl, confidence, reasons };
}
