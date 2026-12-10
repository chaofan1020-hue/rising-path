/**
 * 公司基础画像（enrichment）的公共类型。
 *
 * 分三层，互不越界：
 *   - 纯映射层（wikidata / sec-edgar / wikipedia / normalize）：只把官方源的
 *     JSON 变成结构体，不联网、不写库，测试可直接喂 fixture。
 *   - 合并层（merge）：只补空、不覆盖、逐字段留证。
 *   - 编排层（index / scripts/company-profile-enrich.ts）：负责网络与写库。
 */

/** 字段证据来源。curated = 库里已有人工/旧脚本写入的值，优先级最高。 */
export type SourceKind = 'curated' | 'sec_edgar' | 'wikidata' | 'wikipedia' | 'official_site';

/** 本次跑批能写入的四种官方/半官方来源。 */
export type EnrichmentSource = Exclude<SourceKind, 'curated'>;

export type ListedStatus = 'public' | 'private' | 'unknown';

export type ProfileStatus = 'pending' | 'ok' | 'review' | 'missing';

/** 逐字段证据：只记来源种类、可点开的 URL、抓取时间。 */
export interface FieldEvidence {
  source_kind: SourceKind;
  source_url: string;
  fetched_at: string;
}

/** `companies.profile_fields` 的形状：字段名 → 证据。 */
export type ProfileFields = Record<string, FieldEvidence>;

/** companies 行里本轮关心的列（0183 迁移之后）。 */
export interface CompanyRecord {
  id: number;
  name: string;
  domain: string | null;
  description: string | null;
  industry: string | null;
  size_band: string | null;
  hq_country: string | null;
  website: string | null;
  listed_status: ListedStatus | string | null;
  ticker: string | null;
  exchange: string | null;
  employees: number | null;
  wikidata_qid: string | null;
  sec_cik: string | null;
  profile_status: ProfileStatus | string;
  profile_source_url: string | null;
  profile_fields: ProfileFields | null;
  enrichment_source: string | null;
  enriched_at: string | null;
  /** 来自 company_job_volume 视图，只在跑批报告里出现。 */
  active_jobs?: number;
}

/** company_tickers.json 的一行。 */
export interface SecTickerEntry {
  /** 9 位补零字符串。 */
  cik: string;
  ticker: string;
  title: string;
}

/** SEC submissions 里本轮要用的字段。 */
export interface SecSubmissions {
  sicDescription: string | null;
  tickers: string[];
  exchanges: string[];
  /** 注册州（SEC 原始两位码，如 'DE'）——只作证据/报告，不写 hq_country。 */
  stateOfIncorporation: string | null;
  /**
   * 总部国家：只有 business address（或注册州）是美国州码时才给
   * 'United States'，其余一律 null。**不把两位州码写进 hq_country**，
   * 否则前端会把 'DE' 显示成德国。
   */
  hqCountry: string | null;
  businessAddress: string | null;
  formerNames: string[];
}

/** SEC 侧合并后的画像。 */
export interface SecProfile extends SecSubmissions {
  cik: string;
  name: string | null;
  ticker: string | null;
  employees: number | null;
  sourceUrl: string;
}

/** Wikidata 搜索结果的一行。 */
export interface WikidataSearchHit {
  id: string;
  label: string;
  description: string | null;
  aliases: string[];
}

/** Wikidata 侧合并后的画像。 */
export interface WikidataProfile {
  qid: string;
  label: string | null;
  description: string | null;
  industries: string[];
  employees: number | null;
  hqCountry: string | null;
  website: string | null;
  /** 只有 P414（股票交易所）存在时才为 'public'，否则 null（无证据）。 */
  listedStatus: 'public' | null;
  ticker: string | null;
  exchange: string | null;
  /** P154 Commons 文件名 → FilePath URL，仅作为证据，不写 logo_url。 */
  logoUrls: string[];
  enwikiTitle: string | null;
  sourceUrl: string;
}

/** Wikipedia REST summary 侧。 */
export interface WikipediaProfile {
  title: string;
  extract: string | null;
  url: string;
}

/** 官网抽取（复用 src/lib/company-profile.ts）侧。 */
export interface SiteProfile {
  description: string | null;
  hq: string | null;
  sizeBand: string | null;
  industries: string[];
  sourceUrl: string;
  confidence: 'ok' | 'review';
}

/** 网络函数统一返回，不抛异常：单源失败不能拖垮整批。 */
export interface FetchResult<T> {
  data: T | null;
  error: string | null;
}

/** 合并后的字段终值（用于报告，不一定全部写库）。 */
export interface MergedFields {
  description: string | null;
  industry: string | null;
  employees: number | null;
  size_band: string | null;
  hq_country: string | null;
  website: string | null;
  listed_status: ListedStatus;
  ticker: string | null;
  exchange: string | null;
  wikidata_qid: string | null;
  sec_cik: string | null;
}

export interface MergeInput {
  company: CompanyRecord;
  sec?: SecProfile | null;
  wikidata?: WikidataProfile | null;
  wikipedia?: WikipediaProfile | null;
  site?: SiteProfile | null;
  /** 测试可注入固定时间。 */
  now?: string;
}

export interface MergeResult {
  fields: MergedFields;
  /** 合并后的全量证据（已有键保留）。 */
  evidence: ProfileFields;
  /** 只含真正变化的列；空对象表示"无事可写"。 */
  patch: Record<string, unknown>;
  profileStatus: 'ok' | 'review' | null;
  enrichmentSource: EnrichmentSource | null;
  profileSourceUrl: string | null;
  changed: boolean;
  notes: string[];
}
