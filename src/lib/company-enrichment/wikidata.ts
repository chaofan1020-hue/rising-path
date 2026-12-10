/**
 * Wikidata 适配层。
 *
 * 只用公开的 MediaWiki Action API（无需 key），全部函数分两类：
 *   - 纯映射：`matchSearchHit` / `isOrganizationEntity` / `mapWikidataEntity`，
 *     输入就是 API 的 JSON 结构，测试喂 fixture，不联网。
 *   - 网络：`loadWikidataProfile`，串行限速 5 req/s。
 *
 * 设计原则是"宁缺勿错"：
 *   - 搜索命中必须归一化后与 label/alias **完全相等**；命中不唯一直接放弃。
 *   - P31（instance of）门控：只接受组织/公司类，human / 城市 / 大学一律拒绝。
 *   - 有歧义的字段（多个 P452、多个 P414）只取第一个或直接留空，不猜。
 */

import type { FetchResult, WikidataProfile, WikidataSearchHit } from './types';
import { normalizeCompanyName, parseCount, strictNameKey, textOrNull } from './normalize';
import { registrableDomain } from '../company-domain';
import { fetchJson, type HttpDeps, type RateLimiter } from './http';

export const WIKIDATA_USER_AGENT = 'LiorvixBot/1.0 (+https://liorvix.com; company profile)';

const API = 'https://www.wikidata.org/w/api.php';
const ENTITY_BATCH = 50;

/* --------------------------------------------------------------- 门控 */

/**
 * P31 白名单（高置信度组织类 QID）。
 * Q4830453 business / Q783794 company / Q43229 organization /
 * Q167037 corporation / Q891723 public company。
 * 其它组织类（子公司、非营利、政府机构）没有把握逐个背 QID，改用
 * `ORG_LABEL_RE` 的标签兜底——见 isOrganizationEntity 的注释。
 */
export const ORG_CLASS_QIDS: Record<string, string> = {
  Q4830453: 'business',
  Q783794: 'company',
  Q43229: 'organization',
  Q167037: 'corporation',
  Q891723: 'public company',
};

/** 明确不是公司实体的类：human / city / university / country / sovereign state。 */
export const NEVER_CLASS_QIDS = new Set(['Q5', 'Q515', 'Q3918', 'Q6256', 'Q3624078']);

/** 实体类标签兜底。刻意不含 'institution' / 'group'：会把大学、乐队放进来。 */
const ORG_LABEL_RE = /(company|business|enterprise|organization|organisation|corporation|subsidiary|nonprofit|non-profit|not-for-profit|agency|firm|conglomerate|cooperative|partnership|bank)\b/i;

export interface WikidataEntity {
  id?: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  claims?: Record<string, Array<{ rank?: string; mainsnak?: { snaktype?: string; datavalue?: { value?: unknown } } }>>;
  sitelinks?: Record<string, { title?: string }>;
}

function claimValues(entity: WikidataEntity | null | undefined, property: string): unknown[] {
  const statements = entity?.claims?.[property];
  if (!Array.isArray(statements)) return [];
  const out: unknown[] = [];
  for (const statement of statements) {
    if (statement?.mainsnak?.snaktype && statement.mainsnak.snaktype !== 'value') continue;
    const value = statement?.mainsnak?.datavalue?.value;
    if (value !== undefined && value !== null) out.push(value);
  }
  return out;
}

/** item 类 claim → QID 数组（'Q5'）。 */
export function claimItemIds(entity: WikidataEntity | null | undefined, property: string): string[] {
  const ids: string[] = [];
  for (const value of claimValues(entity, property)) {
    if (value && typeof value === 'object') {
      const item = value as { id?: unknown; 'numeric-id'?: unknown };
      if (typeof item.id === 'string' && /^Q\d+$/.test(item.id)) ids.push(item.id);
      else if (typeof item['numeric-id'] === 'number') ids.push(`Q${item['numeric-id']}`);
    }
  }
  return ids;
}

/** 字符串类 claim（P856 官网、P249 ticker、P154 logo 文件名）。 */
export function claimStrings(entity: WikidataEntity | null | undefined, property: string): string[] {
  return claimValues(entity, property)
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean);
}

/** 数量类 claim（P1128 员工数）→ 第一个正整数值。 */
export function claimQuantity(entity: WikidataEntity | null | undefined, property: string): number | null {
  for (const value of claimValues(entity, property)) {
    if (value && typeof value === 'object') {
      const count = parseCount((value as { amount?: unknown }).amount);
      if (count) return count;
    } else {
      const count = parseCount(value);
      if (count) return count;
    }
  }
  return null;
}

/**
 * P31 门控。没有 P31 也拒绝：没有类型证据就不写（宁可留空）。
 * 命中 NEVER 类直接拒绝，哪怕同时带了公司类（wikidata 错标很常见）。
 */
export function isOrganizationEntity(entity: WikidataEntity | null | undefined, labels: Record<string, string> = {}): boolean {
  const classes = claimItemIds(entity, 'P31');
  if (classes.length === 0) return false;
  if (classes.some((qid) => NEVER_CLASS_QIDS.has(qid))) return false;
  if (classes.some((qid) => ORG_CLASS_QIDS[qid])) return true;
  return classes.some((qid) => {
    const label = labels[qid] ?? '';
    return label.length > 0 && ORG_LABEL_RE.test(label);
  });
}

/* ------------------------------------------------------------- 映射 */

function languageValue(record: Record<string, { value?: string }> | undefined, lang: string): string | null {
  const value = record?.[lang]?.value;
  return typeof value === 'string' ? textOrNull(value) : null;
}

/**
 * 搜索命中判定：归一化后 label / alias 完全相等。
 * 命中 0 个或命中多个不同 QID 都返回 null（宁缺勿错）。
 */
/**
 * 搜索命中判定：归一化后 label / alias 完全相等的候选，按先后去重后最多取
 * `limit` 个（默认 5）。
 *
 * 为什么要返回多个而不是"唯一命中才算"：同名候选非常常见——
 * 实测 IBM 的搜索结果里 Q37156（标签 "IBM"，公司）与 Q70096636（标签
 * "Ibm"，locality）都归一到 `ibm`。按 QID 唯一性判定会把真公司一起丢掉，
 * 所以这里只做"名字相等"的初筛，真正的实体判定交给 P31 门控
 * （`pickOrganizationCandidate`）。
 */
export function matchSearchCandidates(hits: WikidataSearchHit[], companyName: string, limit = 5): WikidataSearchHit[] {
  const target = normalizeCompanyName(companyName);
  if (target.length < 2) return [];
  const out: WikidataSearchHit[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    const names = [hit.label, ...hit.aliases];
    if (!names.some((name) => normalizeCompanyName(name) === target)) continue;
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 从候选实体里挑出**唯一**通过 P31 门控的组织实体。
 *   * 优先"标签本身等于公司名"的候选：Goldman Sachs 的搜索结果里还夹着
 *     Goldman Sachs International / Goldman Sachs & Co. LLC 这类子公司，
 *     它们靠 alias 命中、也都是组织，但标签不等于公司名。不先按标签收口，
 *     多个组织并列就会把母公司一起判成歧义。
 *   * 精确标签里恰好 1 个组织 → 它；精确标签里有多个组织 → 歧义，返回 null。
 *   * 没有精确标签候选时，退回"全部候选里恰好 1 个组织"。
 */
export function pickOrganizationCandidate(
  candidateIds: string[],
  entities: Record<string, WikidataEntity>,
  labels: Record<string, string> = {},
  exactLabelIds: ReadonlySet<string> = new Set(),
): WikidataEntity | null {
  const orgs: string[] = [];
  for (const id of candidateIds) {
    const entity = entities[id];
    if (entity && isOrganizationEntity(entity, labels)) orgs.push(id);
  }
  const exactOrgs = orgs.filter((id) => exactLabelIds.has(id));
  if (exactOrgs.length === 1) return entities[exactOrgs[0]] ?? null;
  if (exactOrgs.length > 1) return null;
  return orgs.length === 1 ? entities[orgs[0]] : null;
}

/**
 * 旧的"唯一 QID 命中"判定。保留导出给调用方做名字级预判，
 * 但**不要**用它决定实体：它会把 IBM 这种同名候选直接判掉。
 */
export function matchSearchHit(hits: WikidataSearchHit[], companyName: string): WikidataSearchHit | null {
  const target = normalizeCompanyName(companyName);
  if (target.length < 2) return null;
  const matched = hits.filter((hit) => {
    const names = [hit.label, ...hit.aliases];
    return names.some((name) => normalizeCompanyName(name) === target);
  });
  const qids = new Set(matched.map((hit) => hit.id));
  if (qids.size !== 1) return null;
  return matched[0] ?? null;
}

/* ------------------------------------------------- 名字变体（补召回） */

/**
 * 12-10 生产实测：一批真实公司因为"注册名比岗位里的公司名长"而搜不到实体——
 *   "Snowflake"  → "Snowflake Inc."（搜索 "Snowflake" 前 8 条全是雪花/地名）
 *   "State Street" → "State Street Corporation"
 *   "Veeva"      → "Veeva Systems"
 * 这里按常见后缀补召回。**只接受标签与变体严格相等**（strictNameKey），
 * 所以 "Snowflake"（地名）不会因为补了 "Inc" 就混进来。
 */
export const NAME_VARIANT_SUFFIXES = ['Inc', 'Inc.', 'Corporation', 'Systems', 'Technologies', 'Group', 'AI'] as const;

/** 变体列表（去掉括号别名后再拼后缀，最多 `limit` 个）。 */
export function buildNameVariants(companyName: string, limit = 4): string[] {
  const base = companyName.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (base.length < 2) return [];
  const seen = new Set<string>();
  for (const suffix of NAME_VARIANT_SUFFIXES) {
    const variant = `${base} ${suffix}`;
    const key = strictNameKey(variant);
    if (key === strictNameKey(base)) continue;
    seen.add(variant);
    if (seen.size >= limit) break;
  }
  return [...seen];
}

/** 变体搜索命中：只保留标签与变体严格相等的候选（顺序保留）。 */
export function pickVariantCandidates(hits: WikidataSearchHit[], variant: string): WikidataSearchHit[] {
  const key = strictNameKey(variant);
  if (!key) return [];
  return hits.filter((hit) => strictNameKey(hit.label) === key);
}

/* ------------------------------------------- 官网域名消歧（P856 ↔ domain） */

function hostOfLoose(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

/**
 * 用"公司自己的域名"在候选里挑实体：P856（official website）的 host 必须与
 * 域名一致（或同一可注册域）。
 *
 * 12-10 生产实测的必要性：
 *   - "Abbott"          → 命中候选里没有标签严格等于 "Abbott" 的组织，
 *                         但 Q…（Abbott Laboratories）的 P856 = abbott.com；
 *   - "AstraZeneca"     → 同名候选不止一个组织；
 *   - "Stryker"         → 实体标签是 "Stryker Corporation"。
 * 域名来自公司自己的招聘链接 / 官网，是**独立于名字的官方事实**，两条同时
 * 指向同一个实体才算数。
 *
 * 跨国公司的国家站会把 P856 写成 `astrazeneca.com/country-sites/india.html`
 * （同 host、带路径），所以先按"根路径优先"收口：只有根路径候选唯一时才采纳，
 * 否则（例如 CACI 与 CACI International (United Kingdom) 都指向 caci.com）
 * 一律放弃——宁可没有简介，也不能绑到子公司上。
 */
export function pickOrganizationByWebsite(
  candidateIds: string[],
  entities: Record<string, WikidataEntity>,
  websiteHint: string | null | undefined,
  labels: Record<string, string> = {},
  exactLabelIds: ReadonlySet<string> = new Set(),
): WikidataEntity | null {
  const hint = hostOfLoose(websiteHint);
  if (!hint) return null;
  const hintRoot = registrableDomain(hint);
  const scored: Array<{ id: string; score: number }> = [];
  for (const id of candidateIds) {
    const entity = entities[id];
    if (!entity || !isOrganizationEntity(entity, labels)) continue;
    let best = 0;
    for (const url of claimStrings(entity, 'P856')) {
      const host = hostOfLoose(url);
      if (!host) continue;
      if (host !== hint && registrableDomain(host) !== hintRoot) continue;
      let path = '/';
      try {
        path = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).pathname;
      } catch {
        path = '/';
      }
      // 根路径（https://acme.com/）比国家站/子页面更像是"公司主页"
      best = Math.max(best, path === '/' || path === '' ? 2 : 1);
    }
    if (best > 0) scored.push({ id, score: best });
  }
  if (scored.length === 0) return null;
  const top = Math.max(...scored.map((item) => item.score));
  const winners = scored.filter((item) => item.score === top);
  if (winners.length === 1) return entities[winners[0].id] ?? null;
  // 多个根路径候选时，用"标签严格等于公司名"收口（AstraZeneca 本站 vs 美国分部）。
  const exactWinners = winners.filter((item) => exactLabelIds.has(item.id));
  if (exactWinners.length === 1) return entities[exactWinners[0].id] ?? null;
  // 仍然并列时（CACI 与 CACI International (United Kingdom) 都指向 caci.com），
  // 只接受"唯一一个有 enwiki 条目"的那个；0 个或 >1 个一律放弃。
  const pool = exactWinners.length > 0 ? exactWinners : winners;
  const withWiki = pool.filter((item) => Boolean(entities[item.id]?.sitelinks?.enwiki?.title));
  return withWiki.length === 1 ? entities[withWiki[0].id] ?? null : null;
}


/** Commons 文件名 → 缩略图 URL（只进证据，不写 logo_url）。 */
export function commonsFileUrl(fileName: string, width = 256): string {
  const clean = fileName.replace(/^File:/i, '').trim();
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(clean)}?width=${width}`;
}

/**
 * 实体 → 画像。`labels` 是 P452/P17/P414 的 item 标签（批量解析好的）。
 * 任何字段缺证据就留 null，不做推断。
 */
export function mapWikidataEntity(
  entity: WikidataEntity | null | undefined,
  labels: Record<string, string> = {},
): WikidataProfile | null {
  if (!entity || typeof entity.id !== 'string' || !/^Q\d+$/.test(entity.id)) return null;
  if (!isOrganizationEntity(entity, labels)) return null;

  const description = languageValue(entity.descriptions, 'en') ?? languageValue(entity.descriptions, 'zh');
  const industryIds = claimItemIds(entity, 'P452');
  const industries: string[] = [];
  for (const qid of industryIds) {
    const label = textOrNull(labels[qid]);
    if (label && !industries.some((item) => item.toLowerCase() === label.toLowerCase())) industries.push(label);
  }

  const countryIds = claimItemIds(entity, 'P17');
  const exchangeIds = claimItemIds(entity, 'P414');
  const website = claimStrings(entity, 'P856').find((value) => /^https?:\/\//i.test(value)) ?? null;
  const ticker = claimStrings(entity, 'P249')[0] ?? null;
  const logoUrls = claimStrings(entity, 'P154').map((file) => commonsFileUrl(file));
  const enwikiTitle = textOrNull(entity.sitelinks?.enwiki?.title);

  return {
    qid: entity.id,
    label: languageValue(entity.labels, 'en'),
    description,
    industries: industries.slice(0, 3),
    employees: claimQuantity(entity, 'P1128'),
    hqCountry: countryIds.length > 0 ? textOrNull(labels[countryIds[0]]) : null,
    website,
    listedStatus: exchangeIds.length > 0 ? 'public' : null,
    ticker,
    exchange: exchangeIds.length > 0 ? textOrNull(labels[exchangeIds[0]]) ?? null : null,
    logoUrls,
    enwikiTitle,
    sourceUrl: `https://www.wikidata.org/wiki/${entity.id}`,
  };
}

/* ------------------------------------------------------------- 网络 */

export interface WikidataDeps extends HttpDeps {
  limiter: RateLimiter;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** wbsearchentities 结果 → 命中列表（保留 label/alias，供纯匹配函数使用）。 */
export function mapSearchResponse(raw: unknown): WikidataSearchHit[] {
  const search = (raw as { search?: unknown } | null)?.search;
  if (!Array.isArray(search)) return [];
  const hits: WikidataSearchHit[] = [];
  for (const item of search) {
    const row = asRecord(item);
    const id = typeof row?.id === 'string' ? row.id : null;
    const label = typeof row?.label === 'string' ? row.label : null;
    if (!id || !label) continue;
    const aliases = Array.isArray(row?.aliases) ? row.aliases.filter((a): a is string => typeof a === 'string') : [];
    const matchText = asRecord(row?.match)?.text;
    if (typeof matchText === 'string' && matchText !== label) aliases.push(matchText);
    hits.push({
      id,
      label,
      description: typeof row?.description === 'string' ? row.description : null,
      aliases,
    });
  }
  return hits;
}

export async function searchWikidataEntities(name: string, deps: WikidataDeps): Promise<FetchResult<WikidataSearchHit[]>> {
  const url = `${API}?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&uselang=en&format=json&limit=10&type=item`;
  const res = await fetchJson<unknown>(url, deps);
  if (!res.ok) return { data: null, error: res.error };
  return { data: mapSearchResponse(res.data), error: null };
}

/** 实体批量拉取（一次最多 50 个 id）。 */
export async function fetchWikidataEntities(ids: string[], deps: WikidataDeps): Promise<FetchResult<Record<string, WikidataEntity>>> {
  const unique = [...new Set(ids.filter((id) => /^Q\d+$/.test(id)))];
  const entities: Record<string, WikidataEntity> = {};
  for (let i = 0; i < unique.length; i += ENTITY_BATCH) {
    const batch = unique.slice(i, i + ENTITY_BATCH);
    const url = `${API}?action=wbgetentities&ids=${batch.join('|')}&props=claims|labels|descriptions|sitelinks&languages=en|zh&sitefilter=enwiki&format=json`;
    const res = await fetchJson<unknown>(url, deps);
    if (!res.ok) return { data: Object.keys(entities).length > 0 ? entities : null, error: res.error };
    const payload = asRecord(asRecord(res.data)?.['entities']);
    if (!payload) continue;
    for (const [id, value] of Object.entries(payload)) {
      const entity = asRecord(value) as unknown as WikidataEntity | null;
      if (entity && typeof entity === 'object' && !('missing' in entity)) entities[id] = entity;
    }
  }
  return { data: entities, error: null };
}

/** item 标签批量解析（P452 行业 / P17 国家 / P414 交易所）。 */
export async function fetchWikidataLabels(ids: string[], deps: WikidataDeps): Promise<FetchResult<Record<string, string>>> {
  const unique = [...new Set(ids.filter((id) => /^Q\d+$/.test(id)))];
  const labels: Record<string, string> = {};
  for (let i = 0; i < unique.length; i += ENTITY_BATCH) {
    const batch = unique.slice(i, i + ENTITY_BATCH);
    const url = `${API}?action=wbgetentities&ids=${batch.join('|')}&props=labels&languages=en&format=json`;
    const res = await fetchJson<unknown>(url, deps);
    if (!res.ok) return { data: Object.keys(labels).length > 0 ? labels : null, error: res.error };
    const payload = asRecord(asRecord(res.data)?.['entities']);
    if (!payload) continue;
    for (const [id, value] of Object.entries(payload)) {
      const label = asRecord(asRecord(value)?.['labels']);
      if (label) {
        const en = languageValue(label as Record<string, { value?: string }>, 'en');
        if (en) labels[id] = en;
      }
    }
  }
  return { data: labels, error: null };
}

/**
 * 完整取一次 Wikidata 画像：
 *   搜索 → 名字相等的候选（≤5）→ 一次批量取实体 → P31 门控挑唯一组织
 *   → 批量解析 P31/P452/P17/P414 标签 → 映射。
 *
 * 不先做"唯一 QID"判定：IBM 的搜索结果里公司 Q37156 与 locality Q70096636
 * 同名，必须先按名字收候选、再由 P31 判定谁才是公司。
 *
 * `options.websiteHint`（公司自己的域名 / 官网）用于两条兜底路：
 *   1. 标签严格相等的组织有多个（AstraZeneca）→ 用 P856 host 消歧；
 *   2. 没有标签严格相等的组织（Abbott → "Abbott Laboratories"）→ 在全部搜索
 *      命中里找 P856 host 与域名一致的那个组织。
 * 两条都要求"恰好一个"，宁缺勿错。
 *
 * 未命中/歧义都返回 `{ data: null, error: null }`（正常 miss，不是失败）。
 */
export async function loadWikidataProfile(
  companyName: string,
  deps: WikidataDeps,
  options: { websiteHint?: string | null } = {},
): Promise<FetchResult<WikidataProfile>> {
  const searched = await searchWikidataEntities(companyName, deps);
  if (searched.error) return { data: null, error: `wikidata search: ${searched.error}` };
  const hits = searched.data ?? [];
  const websiteHint = textOrNull(options.websiteHint);
  const candidates = matchSearchCandidates(hits, companyName);
  if (candidates.length === 0 && !websiteHint) return { data: null, error: null };

  const candidateIds = candidates.map((candidate) => candidate.id);
  // 有域名兜底时，把全部搜索命中（≤10）也拉回来——P856 是独立的官方事实，
  // 能救回"标签比公司名长"的实体（Abbott / Stryker / AstraZeneca）。
  const idsToFetch = websiteHint
    ? [...new Set([...candidateIds, ...hits.slice(0, 10).map((hit) => hit.id)])]
    : candidateIds;
  // 严格标签同一性：不能用 normalizeCompanyName（它会去掉括号与法律后缀，
  // 把子公司标签也折叠成母公司名）。
  const target = strictNameKey(companyName);
  const exactLabelIds = new Set(
    candidates
      .filter((candidate) => strictNameKey(candidate.label) === target)
      .map((candidate) => candidate.id),
  );
  const fetched = await fetchWikidataEntities(idsToFetch, deps);
  const entities = fetched.data;
  if (!entities) return { data: null, error: fetched.error ?? 'wikidata entities missing' };

  // 一次把候选实体的 P31 / P452 / P17 / P414 标签都解析掉：
  // P31 标签用于门控兜底，其余用于映射，避免二次请求。
  const needed: string[] = [];
  for (const id of idsToFetch) {
    const entity = entities[id];
    if (!entity) continue;
    needed.push(
      ...claimItemIds(entity, 'P31'),
      ...claimItemIds(entity, 'P452'),
      ...claimItemIds(entity, 'P17'),
      ...claimItemIds(entity, 'P414'),
    );
  }
  let labels: Record<string, string> = {};
  if (needed.length > 0) {
    const resolved = await fetchWikidataLabels(needed, deps);
    if (resolved.data) labels = resolved.data;
    // 标签失败不算致命：P31 白名单命中仍能过门控，只是 P452/P17/P414 标签缺失
  }

  const entity = pickOrganizationCandidate(candidateIds, entities, labels, exactLabelIds)
    ?? pickOrganizationByWebsite(idsToFetch, entities, websiteHint, labels, exactLabelIds);
  if (!entity) return { data: null, error: null };

  const profile = mapWikidataEntity(entity, labels);
  return { data: profile, error: null };
}

/**
 * 候选 QID → 画像，只有"恰好一个通过 P31 门控的组织"才返回。
 * 供变体搜索复用（避免重复写标签解析）。
 */
async function profileFromEntityIds(
  ids: string[],
  deps: WikidataDeps,
  websiteHint?: string | null,
): Promise<FetchResult<WikidataProfile>> {
  const fetched = await fetchWikidataEntities(ids, deps);
  const entities = fetched.data;
  if (!entities) return { data: null, error: fetched.error ?? 'wikidata entities missing' };

  const needed: string[] = [];
  for (const id of ids) {
    const entity = entities[id];
    if (!entity) continue;
    needed.push(
      ...claimItemIds(entity, 'P31'),
      ...claimItemIds(entity, 'P452'),
      ...claimItemIds(entity, 'P17'),
      ...claimItemIds(entity, 'P414'),
    );
  }
  let labels: Record<string, string> = {};
  if (needed.length > 0) {
    const resolved = await fetchWikidataLabels(needed, deps);
    if (resolved.data) labels = resolved.data;
  }

  const orgs = ids.filter((id) => entities[id] && isOrganizationEntity(entities[id], labels));
  if (orgs.length === 1) return { data: mapWikidataEntity(entities[orgs[0]], labels), error: null };
  // 变体下同名组织不止一个（Stryker 两个 "Stryker Corporation"）时，再用域名收口。
  if (orgs.length > 1 && websiteHint) {
    const bySite = pickOrganizationByWebsite(orgs, entities, websiteHint, labels);
    if (bySite) return { data: mapWikidataEntity(bySite, labels), error: null };
  }
  return { data: null, error: null };
}

/**
 * 名字变体补召回：`loadWikidataProfile` 没命中时再试 "名字 + Inc/Corporation/
 * Systems…"。每个变体都要**标签严格相等**且通过 P31 门控，且该变体下只能有
 * 唯一组织（或者能用官网域名收口）；任一变体出现歧义就不采纳，继续下一个变体。
 */
export async function loadWikidataVariantProfile(
  companyName: string,
  deps: WikidataDeps,
  options: { websiteHint?: string | null } = {},
): Promise<FetchResult<WikidataProfile>> {
  for (const variant of buildNameVariants(companyName)) {
    const searched = await searchWikidataEntities(variant, deps);
    if (searched.error) return { data: null, error: `wikidata search: ${searched.error}` };
    const hits = pickVariantCandidates(searched.data ?? [], variant);
    if (hits.length === 0) continue;
    const ids = [...new Set(hits.map((hit) => hit.id))].slice(0, 5);
    const profile = await profileFromEntityIds(ids, deps, options.websiteHint);
    if (profile.error) return { data: null, error: profile.error };
    if (profile.data) return profile;
  }
  return { data: null, error: null };
}
