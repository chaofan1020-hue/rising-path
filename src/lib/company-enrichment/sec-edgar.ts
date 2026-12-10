/**
 * SEC EDGAR 适配层。
 *
 * 大公司（IBM / Oracle / JPMorgan Chase / Uber …）的官网 about 页要么反爬、
 * 要么纯 JS 渲染，旧脚本抽不到；但它们在 SEC 有法定披露：SIC 行业、
 * 注册州、交易所、ticker、员工数（dei:EntityNumberOfEmployees）。这些是
 * 官方一手证据，比任何抓取都硬。
 *
 * 两条硬规则：
 *   1. 名称→CIK 必须高置信：归一化后完全相等；或唯一一条前缀匹配且没有
 *      其它候选项。有歧义就不写（宁缺勿错）。
 *   2. SEC 合规：UA 带联系邮箱，全局限 8 req/s，失败指数退避。
 */

import fs from 'node:fs';
import path from 'node:path';

import type { FetchResult, SecProfile, SecSubmissions, SecTickerEntry } from './types';
import { normalizeSecTitle, parseCount, textOrNull } from './normalize';
import { fetchJson, type HttpDeps, type RateLimiter } from './http';

export const SEC_USER_AGENT = 'LiorvixBot/1.0 (admin@liorvix.com)';
export const SEC_TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
export const SEC_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function submissionsUrl(cik: string): string {
  return `https://data.sec.gov/submissions/CIK${padCikForUrl(cik)}.json`;
}

export function employeesConceptUrl(cik: string): string {
  return `https://data.sec.gov/api/xbrl/companyconcept/CIK${padCikForUrl(cik)}/dei/EntityNumberOfEmployees.json`;
}

/**
 * CIK 规范化：只留数字，补零到 9 位（**存库口径**，按 0183 的列约定）。
 */
export function padCik(value: string | number | null | undefined): string {
  const digits = String(value ?? '').replace(/[^\d]/g, '');
  return digits.padStart(9, '0').slice(-9);
}

/**
 * SEC 官方 URL 要求 **10 位**补零（`CIK##########.json`）。
 * 12-10 实测：用 9 位拼 URL 会拿到 `NoSuchKey`（CIK001018724.json 不存在，
 * 正确的是 CIK0001018724.json）。存库仍按 9 位，二者刻意分开。
 */
export function padCikForUrl(value: string | number | null | undefined): string {
  const digits = String(value ?? '').replace(/[^\d]/g, '');
  return digits.padStart(10, '0').slice(-10);
}

/* --------------------------------------------------------- ticker 索引 */

/** company_tickers.json → 行数组；兼容 number/string 两种 cik_str。 */
export function mapTickerIndex(raw: unknown): SecTickerEntry[] {
  const out: SecTickerEntry[] = [];
  const push = (row: Record<string, unknown>): void => {
    const cik = padCik(row.cik_str as string | number);
    const ticker = typeof row.ticker === 'string' ? row.ticker.trim() : '';
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!cik || !title) return;
    out.push({ cik, ticker, title });
  };
  if (Array.isArray(raw)) {
    for (const row of raw) if (row && typeof row === 'object') push(row as Record<string, unknown>);
    return out;
  }
  if (raw && typeof raw === 'object') {
    for (const row of Object.values(raw as Record<string, unknown>)) {
      if (row && typeof row === 'object') push(row as Record<string, unknown>);
    }
  }
  return out;
}

/**
 * 名称 → SEC 条目。规则：
 *   * 归一化后完全相等：唯一 CIK 就接受，多个 CIK（同名不同公司）拒绝。
 *   * 前缀匹配（任一侧是另一侧的词前缀，且短的一侧至少 4 字符）：
 *     候选里只能有一个 CIK，否则视为歧义拒绝。
 */
export function matchSecCik(index: SecTickerEntry[], companyName: string): SecTickerEntry | null {
  const target = normalizeSecTitle(companyName);
  if (target.length < 3) return null;

  const exact = index.filter((entry) => normalizeSecTitle(entry.title) === target);
  if (exact.length > 0) {
    const ciks = new Set(exact.map((entry) => entry.cik));
    return ciks.size === 1 ? exact[0] : null;
  }

  if (target.length < 4) return null;
  const prefix = index.filter((entry) => {
    const title = normalizeSecTitle(entry.title);
    if (title.length < 4) return false;
    const shorter = title.length <= target.length ? title : target;
    const longer = title.length <= target.length ? target : title;
    return longer.startsWith(`${shorter} `);
  });
  const ciks = new Set(prefix.map((entry) => entry.cik));
  if (ciks.size !== 1) return null;
  return prefix[0];
}

/* ------------------------------------------------------- submissions */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function composeAddress(value: unknown): string | null {
  const address = asRecord(value);
  if (!address) return null;
  const parts: string[] = [];
  for (const key of ['street1', 'street2', 'city', 'stateOrCountry', 'zipCode'] as const) {
    const part = textOrNull(typeof address[key] === 'string' ? (address[key] as string) : null);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join(', ').slice(0, 160);
}

/**
 * 美国 50 州 + DC + PR 的两位码。
 * SEC 的 `stateOrCountry` 对本土公司就是这两个字母，对外国公司是 'A6'、'X0'
 * 之类的 SEC 国家码——只有命中这个集合才敢说"总部在美国"。
 */
const US_STATE_CODES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
  'VA', 'WA', 'WV', 'WI', 'WY', 'DC', 'PR',
]);

export function isUsStateCode(value: string | null | undefined): boolean {
  const code = textOrNull(value)?.toUpperCase();
  return code ? US_STATE_CODES.has(code) : false;
}

/**
 * 总部国家判定：必须"注册地 + 申报地址"同时指向美国才写 United States。
 *   * 外国发行人的 business address 常是美国代理地址（Deutsche Bank 在纽约），
 *     只看地址会把德国公司写成美国，所以注册地也必须是美国州码。
 *   * 申报地址是外国码时直接 null（注册州只能证明注册地，不能证明总部）。
 */
export function hqCountryFromSubmissions(root: Record<string, unknown>): string | null {
  const addresses = asRecord(root.addresses);
  const business = asRecord(addresses?.business);
  const addressCode = textOrNull(typeof business?.stateOrCountry === 'string' ? business.stateOrCountry : null);
  if (addressCode && !isUsStateCode(addressCode)) return null;
  const incorporation = textOrNull(typeof root.stateOfIncorporation === 'string' ? root.stateOfIncorporation : null);
  return isUsStateCode(incorporation) ? 'United States' : null;
}

/** submissions JSON → 本轮要用的字段。缺字段一律 null，不编造。 */
export function mapSubmissions(raw: unknown): SecSubmissions | null {
  const root = asRecord(raw);
  if (!root) return null;
  const addresses = asRecord(root.addresses);
  const formerNames = Array.isArray(root.formerNames)
    ? root.formerNames
        .map((item) => textOrNull(asRecord(item)?.name as string | null))
        .filter((name): name is string => Boolean(name))
    : [];
  return {
    sicDescription: textOrNull(typeof root.sicDescription === 'string' ? root.sicDescription : null),
    tickers: stringList(root.tickers).map((ticker) => ticker.trim()).filter(Boolean),
    exchanges: stringList(root.exchanges).map((exchange) => exchange.trim()).filter(Boolean),
    stateOfIncorporation: textOrNull(
      typeof root.stateOfIncorporation === 'string' ? root.stateOfIncorporation : null,
    ),
    hqCountry: hqCountryFromSubmissions(root),
    businessAddress: composeAddress(addresses?.business),
    formerNames,
  };
}

/** dei:EntityNumberOfEmployees → 最近一次 end 的 val。 */
export function mapEmployeeConcept(raw: unknown): number | null {
  const units = asRecord(asRecord(raw)?.units);
  if (!units) return null;
  const rows = Array.isArray(units.people) ? units.people : [];
  let best: { end: string; val: number } | null = null;
  for (const row of rows) {
    const item = asRecord(row);
    const val = parseCount(item?.val);
    if (!item || !val) continue;
    const end = typeof item.end === 'string' ? item.end : '';
    if (!best || end > best.end) best = { end, val };
  }
  return best?.val ?? null;
}

/* ------------------------------------------------------------- 网络 */

export interface SecDeps extends HttpDeps {
  limiter: RateLimiter;
  cacheFile: string;
  /** 测试可注入。 */
  now?: number;
}

export interface TickerIndexResult {
  entries: SecTickerEntry[];
  fromCache: boolean;
  error: string | null;
}

function readCache(cacheFile: string, now: number): SecTickerEntry[] | null {
  try {
    if (!fs.existsSync(cacheFile)) return null;
    const stat = fs.statSync(cacheFile);
    if (now - stat.mtimeMs > SEC_CACHE_TTL_MS) return null;
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { data?: unknown };
    const entries = mapTickerIndex(parsed.data ?? parsed);
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

function writeCache(cacheFile: string, data: unknown): void {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ cached_at: new Date().toISOString(), data }), 'utf8');
  } catch {
    // 缓存写不进去不影响跑批
  }
}

/** 7 天缓存；缓存无效时才打 SEC 一次。 */
export async function loadSecTickerIndex(deps: SecDeps): Promise<TickerIndexResult> {
  const now = deps.now ?? Date.now();
  const cached = readCache(deps.cacheFile, now);
  if (cached) return { entries: cached, fromCache: true, error: null };

  const res = await fetchJson<unknown>(SEC_TICKERS_URL, deps);
  if (!res.ok) return { entries: [], fromCache: false, error: res.error };
  const entries = mapTickerIndex(res.data);
  if (entries.length === 0) return { entries: [], fromCache: false, error: 'SEC ticker index empty' };
  writeCache(deps.cacheFile, res.data);
  return { entries, fromCache: false, error: null };
}

/**
 * 完整取一家公司的 SEC 画像：
 *   ticker 索引 → 高置信匹配 CIK → submissions → 员工数概念（404 属正常）。
 * 未匹配返回 `{ data: null, error: null }`（正常漏配，不是失败）。
 */
export async function loadSecProfile(companyName: string, deps: SecDeps): Promise<FetchResult<SecProfile>> {
  const index = await loadSecTickerIndex(deps);
  if (index.entries.length === 0) {
    return { data: null, error: index.error ? `sec ticker index: ${index.error}` : null };
  }

  const matched = matchSecCik(index.entries, companyName);
  if (!matched) return { data: null, error: null };

  const url = submissionsUrl(matched.cik);
  const submissions = await fetchJson<unknown>(url, deps);
  if (!submissions.ok) {
    return { data: null, error: `sec submissions: ${submissions.error}` };
  }
  const mapped = mapSubmissions(submissions.data);
  if (!mapped) return { data: null, error: 'sec submissions: unexpected shape' };

  const concept = await fetchJson<unknown>(employeesConceptUrl(matched.cik), deps);
  const employees = concept.ok ? mapEmployeeConcept(concept.data) : null;
  if (!concept.ok && concept.status !== 404) {
    // 员工数是附加字段：拿不到不影响其余字段落地
  }

  return {
    data: {
      cik: matched.cik,
      name: matched.title,
      ticker: mapped.tickers[0] ?? (matched.ticker || null),
      ...mapped,
      employees,
      sourceUrl: url,
    },
    error: null,
  };
}
