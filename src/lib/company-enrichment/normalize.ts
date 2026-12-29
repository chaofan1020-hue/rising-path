/**
 * 公司名 / 规模 / URL 的纯函数归一（无网络、无数据库）。
 *
 * 为什么单独一份而不是直接用 company-domain.ts 的 normalizeCompanyName：
 * 那个函数服务于"域名候选"（保留 & 拆词、去掉地理后缀），而官方源匹配需要
 * 更严格的**实体名归一**——去括号别名、& ↔ and、去法律后缀、去标点，
 * 目的是让 "AT&T Inc." 与 "AT&T" 落到同一个 key，同时不让 "Group"/"Holdings"
 * 这类后缀词干扰 SEC / Wikidata 的精确匹配。
 */

/** 法律实体后缀：整词匹配后丢弃（不区分大小写）。 */
const LEGAL_SUFFIXES = new Set([
  'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'llc', 'ltd',
  'limited', 'plc', 'lp', 'llp', 'gmbh', 'ag', 'sa', 'sas', 'bv', 'nv', 'oy',
  'ab', 'as', 'spa', 'srl', 'pty', 'pte', 'kk', 'kg', 'se',
  'group', 'holdings', 'holding', 'the',
]);

/** DB 侧的 join key：与 `companies_name_lower_key` / `company_job_volume.name_key` 一致。 */
export function companyNameKey(value: string): string {
  return value.trim().toLowerCase();
}

/** 只去掉括号里的别名，不动括号外的正文。 */
export function stripParenthetical(value: string): string {
  return value.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ');
}

/**
 * 实体名归一：小写、& → and、去括号别名、去标点、去法律后缀。
 *   'AT&T Inc.'            -> 'at and t'
 *   'JPMorgan Chase & Co.' -> 'jpmorgan chase'
 *   'IBM (International Business Machines)' -> 'ibm'
 */
export function normalizeCompanyName(value: string | null | undefined): string {
  if (!value) return '';
  const tokens = stripParenthetical(value)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length > 0 && !LEGAL_SUFFIXES.has(token));
  // "JPMorgan Chase & Co." → & 变成 and，后缀被去掉后别留下孤零零的 and
  while (tokens[0] === 'and') tokens.shift();
  while (tokens[tokens.length - 1] === 'and') tokens.pop();
  return tokens.join(' ').replace(/\s+/g, ' ').trim();
}

/** 归一后是否可比较（至少 2 个字符，避免空名互相命中）。 */
export function isComparableName(value: string): boolean {
  return normalizeCompanyName(value).length >= 2;
}

/**
 * 严格的名字同一性（用于"哪个候选的标签就是公司名"）。
 * 与 normalizeCompanyName 不同：**不去括号、不去法律后缀**，只统一大小写与标点。
 * 否则 "Goldman Sachs (Asia) LLC" / "Goldman Sachs & Co. LLC" 都会被归一成
 * "goldman sachs"，和母公司一起被判成三个精确候选，母公司又被歧义丢掉。
 */
export function strictNameKey(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * SEC 的 title 常带州后缀（'Apple Inc.  /CA/'、'Boeing Co  /DE/'），
 * 直接归一会把 'ca' / 'de' 当公司名尾巴，必须先把 "/XX/" 段砍掉。
 */
export function normalizeSecTitle(title: string): string {
  return normalizeCompanyName(title.replace(/\/[A-Za-z]{2}\/?\s*$/g, ' '));
}

/** 规模分档（员工数）。与 0183 写入的 size_band 文本保持一致。 */
export const SIZE_BANDS = [
  { max: 10, label: '1-10' },
  { max: 50, label: '11-50' },
  { max: 200, label: '51-200' },
  { max: 500, label: '201-500' },
  { max: 1_000, label: '501-1000' },
  { max: 5_000, label: '1001-5000' },
  { max: 10_000, label: '5001-10000' },
  { max: Number.POSITIVE_INFINITY, label: '10000+' },
] as const;

export function deriveSizeBand(employees: number | null | undefined): string | null {
  if (!employees || !Number.isFinite(employees) || employees <= 0) return null;
  const rounded = Math.round(employees);
  return SIZE_BANDS.find((band) => rounded <= band.max)?.label ?? null;
}

/**
 * 旧脚本（company-profiles.ts）写的是带千分位的 LinkedIn 分档
 * （'501-1,000'、'10,001+'）。这里统一成 SIZE_BANDS 的写法，
 * 避免同一列出现两套标签。
 */
const LEGACY_SIZE_BANDS: Record<string, string> = {
  '501-1,000': '501-1000',
  '1,001-5,000': '1001-5000',
  '5,001-10,000': '5001-10000',
  '10,001+': '10000+',
  '10000+': '10000+',
  '10001+': '10000+',
};

export function canonicalSizeBand(label: string | null | undefined): string | null {
  const text = textOrNull(label);
  if (!text) return null;
  const compact = text.replace(/\s+/g, '').replace(/\u2013|\u2014/g, '-').toLowerCase();
  const known = SIZE_BANDS.some((band) => band.label.toLowerCase() === compact);
  if (known) return label!.trim();
  return LEGACY_SIZE_BANDS[compact] ?? text;
}

/** 去掉首尾空白 / 折叠内部空白；空串当 null（DB 里不要留空字符串冒充数据）。 */
export function textOrNull(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

/**
 * Wikidata 的一句话描述质量门槛。
 * 实测 Deloitte 的 P31 标签是 "US company"、Tripledot 是 "UK company"——
 * 这类只说明"哪国公司"的短语放到卡片上等于没写。太短或只有"国家 + 公司类型"
 * 的描述一律视为不可用，让调用方回退到 Wikipedia 或留空。
 */
const GENERIC_DESCRIPTION = /^(?:[a-z]{2}|american|british|german|french|dutch|swiss|japanese|chinese|indian|canadian|australian|spanish|italian|swedish|norwegian|danish|finnish|irish|israeli|singaporean|korean|brazilian|mexican)?\s*(?:company|business|enterprise|corporation|firm|organization|organisation)$/i;

/** 常见维基百科同名消歧误配词条（非企业实体：陨石坑、水坝、虚构角色、学科概念、导弹、灯塔、已倒闭历史实体等）。 */
const NON_COMPANY_WIKI_DESCRIPTION =
  /(?:\bis a (?:crater on|gravity dam|fictional (?:character|antihero|superhero|villain)|mythological|species of|genus of|village in|town in|municipality in|river in|mountain in|constellation|asteroid|album by|song by|film directed|television series|novel by|comic book|convention center|concrete based building material|group of developmental disabilities|short-range air-to-air missile|tower,\s*building|prep basketball program)\b|\bexisted from \d{4} to \d{4}\b|^former\b.{0,100}\(\d{4}[–-]\d{4}\)|^in (?:computing|mathematics|physics|chemistry|biology|linguistics|music|law|economics|art history),)/i;

export function isUsableCompanyDescription(value: string | null | undefined, minLength = 20): boolean {
  const text = textOrNull(value);
  if (!text || text.length < minLength) return false;
  if (NON_COMPANY_WIKI_DESCRIPTION.test(text)) return false;
  return !GENERIC_DESCRIPTION.test(text);
}

/** 只接受 http(s) 且能被 URL 解析的地址。 */export function isHttpUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** 取 URL 的 host（去 www.），失败返回 null。 */
export function hostOfUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** 把数字文本（'1,234' / '+395000'）解析成正整数；失败返回 null。 */
export function parseCount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  }
  if (typeof value === 'string') {
    const digits = value.replace(/[^\d]/g, '');
    if (!digits) return null;
    const n = Number(digits);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}
