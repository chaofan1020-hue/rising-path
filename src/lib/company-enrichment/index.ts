/**
 * 编排层：一次跑完一家公司的四个来源，交给 merge 决定写什么。
 *
 * 顺序是 SEC → Wikidata → Wikipedia → 官网，原因：
 *   - SEC 给最强的硬证据（CIK / SIC / 注册州 / 交易所 / 员工数）；
 *   - Wikidata 给实体锚点（QID）和 enwiki sitelink，Wikipedia 依赖它；
 *   - 官网只是描述兜底，放在最后，且只在描述仍为空时抓。
 *
 * 单源失败不中断：错误记进 attempts，其余来源照常跑。
 */

import type {
  CompanyRecord,
  FetchResult,
  MergeResult,
  SecProfile,
  SiteProfile,
  WikidataProfile,
  WikipediaProfile,
} from './types';
import { createRateLimiter } from './http';
import { mergeCompanyProfile } from './merge';
import { loadSecProfile, SEC_USER_AGENT } from './sec-edgar';
import { loadWikidataProfile, loadWikidataVariantProfile, WIKIDATA_USER_AGENT } from './wikidata';
import { loadWikipediaProfile, WIKIPEDIA_USER_AGENT } from './wikipedia';
import { loadSiteProfile } from './site';
import { companyNameKey, textOrNull } from './normalize';
import { hostOf, registrableDomain } from '../company-domain';

/** 全局限速器（进程内共享）：SEC 8 req/s，Wikidata / Wikipedia 2 req/s。 */
const SEC_LIMITER = createRateLimiter(8);
// Wikimedia 对匿名批量请求限得很紧：12-10 实测 5 req/s 跑两百来家就开始 429。
// 降到 2 req/s 并配合更长的 429 退避，换取稳定命中。
const WIKIDATA_LIMITER = createRateLimiter(2);
const WIKIPEDIA_LIMITER = createRateLimiter(2);

export type SourceFlag = 'sec' | 'wikidata' | 'wikipedia' | 'site';

export interface EnrichOptions {
  fetchImpl: typeof fetch;
  /** SEC ticker 索引缓存文件（.tmp/company-enrich-cache/...）。 */
  cacheFile: string;
  sources: Record<SourceFlag, boolean>;
  now?: () => Date;
}

export interface SourceAttempt {
  source: SourceFlag;
  status: 'hit' | 'miss' | 'error' | 'skipped';
  error: string | null;
}

export interface EnrichOutcome {
  company: CompanyRecord;
  merged: MergeResult;
  attempts: SourceAttempt[];
  sec: SecProfile | null;
  wikidata: WikidataProfile | null;
  wikipedia: WikipediaProfile | null;
  site: SiteProfile | null;
}

function attempt(source: SourceFlag, result: FetchResult<unknown>): SourceAttempt {
  if (result.error) return { source, status: 'error', error: result.error };
  if (!result.data) return { source, status: 'miss', error: null };
  return { source, status: 'hit', error: null };
}

/** 合并前判断"描述是否已经有来源"，避免无谓地抓官网。 */
function hasDescriptionSource(company: CompanyRecord): boolean {
  return Boolean(textOrNull(company.description));
}

/** website → 可注册域；website 为空或不是 http(s) 链接时返回 null。 */
export function websiteDomain(website: string | null | undefined): string | null {
  const host = hostOf(website ?? null);
  if (!host) return null;
  const domain = registrableDomain(host);
  return domain && domain.includes('.') ? domain : null;
}

export async function enrichCompany(company: CompanyRecord, options: EnrichOptions): Promise<EnrichOutcome> {
  const fetchImpl = options.fetchImpl;
  const attempts: SourceAttempt[] = [];

  let sec: SecProfile | null = null;
  if (options.sources.sec) {
    const result = await loadSecProfile(company.name, {
      fetchImpl,
      userAgent: SEC_USER_AGENT,
      limiter: SEC_LIMITER,
      retries: 2,
      cacheFile: options.cacheFile,
    });
    attempts.push(attempt('sec', result));
    sec = result.data;
  } else {
    attempts.push({ source: 'sec', status: 'skipped', error: null });
  }

  let wikidata: WikidataProfile | null = null;
  if (options.sources.wikidata) {
    const result = await loadWikidataProfile(company.name, {
      fetchImpl,
      userAgent: WIKIDATA_USER_AGENT,
      limiter: WIKIDATA_LIMITER,
      retries: 4,
      backoffMs: 1500,
    }, { websiteHint: company.website || company.domain });
    wikidata = result.data;
    if (!wikidata && !result.error) {
      // 基名没命中时补一次变体召回："Snowflake" → "Snowflake Inc."、
      // "State Street" → "State Street Corporation"、"Veeva" → "Veeva Systems"。
      // 变体必须标签严格相等，宁缺勿错。
      const variant = await loadWikidataVariantProfile(company.name, {
        fetchImpl,
        userAgent: WIKIDATA_USER_AGENT,
        limiter: WIKIDATA_LIMITER,
        retries: 4,
        backoffMs: 1500,
      }, { websiteHint: company.website || company.domain });
      if (variant.error) attempts.push({ source: 'wikidata', status: 'error', error: variant.error });
      else if (variant.data) {
        wikidata = variant.data;
        attempts.push({ source: 'wikidata', status: 'hit', error: 'name variant' });
      } else attempts.push(attempt('wikidata', result));
    } else {
      attempts.push(attempt('wikidata', result));
    }
  } else {
    attempts.push({ source: 'wikidata', status: 'skipped', error: null });
  }

  let wikipedia: WikipediaProfile | null = null;
  if (options.sources.wikipedia && wikidata?.enwikiTitle) {
    const result = await loadWikipediaProfile(wikidata.enwikiTitle, {
      fetchImpl,
      userAgent: WIKIPEDIA_USER_AGENT,
      limiter: WIKIPEDIA_LIMITER,
      retries: 4,
      backoffMs: 1500,
    });
    attempts.push(attempt('wikipedia', result));
    wikipedia = result.data;
  } else {
    attempts.push({
      source: 'wikipedia',
      status: 'skipped',
      error: options.sources.wikipedia ? 'no enwiki sitelink' : null,
    });
  }

  // 官网只在描述仍空、且有域名时才抓（大公司官网多半反爬，抓不到不影响别的字段）
  const descriptionKnown = hasDescriptionSource(company)
    || Boolean(wikidata?.description)
    || Boolean(wikipedia?.extract);
  // 老数据里有些公司只填了 website、domain 还空着；website 本身就是官方证据，
  // 直接从它的 host 取可注册域，避免因为缺少 domain 整批跳过官网抓取。
  const siteDomain = company.domain ?? websiteDomain(company.website);
  let site: SiteProfile | null = null;
  if (options.sources.site && siteDomain && !descriptionKnown) {
    site = await loadSiteProfile(company.name, siteDomain, fetchImpl);
    if (site) {
      const hasAny = Boolean(site.description || site.hq || site.sizeBand || site.industries.length);
      attempts.push({ source: 'site', status: hasAny ? 'hit' : 'miss', error: null });
      if (!hasAny) site = null;
    } else {
      attempts.push({ source: 'site', status: 'miss', error: null });
    }
  } else {
    attempts.push({
      source: 'site',
      status: 'skipped',
      error: !options.sources.site ? null : !siteDomain ? 'no domain' : 'description already known',
    });
  }

  const merged = mergeCompanyProfile({
    company,
    sec,
    wikidata,
    wikipedia,
    site,
    now: (options.now?.() ?? new Date()).toISOString(),
  });

  return { company, merged, attempts, sec, wikidata, wikipedia, site };
}

/**
 * 从合并结果推导"这次到底该写什么"，并把列名收敛到这里，
 * 方便跑批脚本和报告共用同一份口径。
 */
export function updatePayload(outcome: EnrichOutcome): Record<string, unknown> {
  return { ...outcome.merged.patch };
}

/** 报告里的一行：字段终值 + 来源 + 错误。 */
export function summarizeOutcome(outcome: EnrichOutcome): Record<string, unknown> {
  const merged = outcome.merged;
  return {
    id: outcome.company.id,
    name: outcome.company.name,
    name_key: companyNameKey(outcome.company.name),
    active_jobs: outcome.company.active_jobs ?? null,
    fields: merged.fields,
    evidence: merged.evidence,
    profile_status: merged.profileStatus,
    enrichment_source: merged.enrichmentSource,
    profile_source_url: merged.profileSourceUrl,
    changed: merged.changed,
    columns: Object.keys(merged.patch),
    attempts: outcome.attempts.filter((item) => item.status !== 'skipped'),
    notes: merged.notes,
  };
}

export type { CompanyRecord, MergeResult, ProfileStatus, EnrichmentSource, FetchResult } from './types';
export { companyNameKey, textOrNull };
export { mergeCompanyProfile, SOURCE_RANK } from './merge';
export { normalizeCompanyName, strictNameKey, deriveSizeBand, canonicalSizeBand, isHttpUrl, isUsableCompanyDescription, normalizeSecTitle } from './normalize';
export { matchSecCik, mapSubmissions, mapEmployeeConcept, mapTickerIndex, padCik, isUsStateCode, hqCountryFromSubmissions, SEC_USER_AGENT } from './sec-edgar';
export {
  matchSearchHit,
  matchSearchCandidates,
  pickOrganizationCandidate,
  mapWikidataEntity,
  mapSearchResponse,
  isOrganizationEntity,
  claimItemIds,
  claimQuantity,
  claimStrings,
  commonsFileUrl,
  buildNameVariants,
  pickVariantCandidates,
  pickOrganizationByWebsite,
  NAME_VARIANT_SUFFIXES,
  ORG_CLASS_QIDS,
  NEVER_CLASS_QIDS,
} from './wikidata';
export type { WikidataEntity } from './wikidata';
export { mapSummary } from './wikipedia';
export { toSiteProfile, candidatePageUrls, isUsableSiteDescription, MIN_DESCRIPTION_LENGTH } from './site';
export type {
  FieldEvidence,
  ProfileFields,
  SecProfile,
  SecSubmissions,
  SecTickerEntry,
  SiteProfile,
  WikidataProfile,
  WikidataSearchHit,
  WikipediaProfile,
} from './types';
