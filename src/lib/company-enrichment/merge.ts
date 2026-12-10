/**
 * 合并层：只补空、不覆盖、逐字段留证。
 *
 * 三条铁律（对应 AGENTS.md「禁止用模型猜测没有官方证据的字段」）：
 *   1. 库里已有的非空值一律视为 curated，优先级最高，绝不覆盖。
 *   2. 每次写入新值必须同时留下 `profile_fields[field]` 证据（来源种类 +
 *      可点开的 URL + 抓取时间）。
 *   3. 没有明确证据绝不写 `listed_status = 'private'`：SEC 命中或 Wikidata
 *      P414 存在才写 'public'，否则保持 'unknown'。
 *
 * 优先级（简报 §merge）：
 *   描述    curated > official_site > wikipedia > wikidata
 *   行业    curated > sec_edgar(sicDescription) > official_site > wikidata
 *   员工数  curated > sec_edgar > wikidata（官网只提供 size_band 文本兜底）
 *   总部    curated > sec_edgar(注册州) > wikidata(P17) > official_site
 *   官网    curated > wikidata(P856) > 由 domain 推出的 https://<domain>
 */

import type {
  CompanyRecord,
  EnrichmentSource,
  FieldEvidence,
  ListedStatus,
  MergeInput,
  MergeResult,
  MergedFields,
  ProfileFields,
} from './types';
import { canonicalSizeBand, hostOfUrl, isHttpUrl, isUsableCompanyDescription, textOrNull, deriveSizeBand } from './normalize';
import { isAtsHost, registrableDomain } from '../company-domain';

/** 本次跑批"最强来源"排序。 */
export const SOURCE_RANK: Record<EnrichmentSource, number> = {
  sec_edgar: 4,
  wikidata: 3,
  wikipedia: 2,
  official_site: 1,
};

export function strongestSource(sources: Iterable<EnrichmentSource>): EnrichmentSource | null {
  let best: EnrichmentSource | null = null;
  for (const source of sources) {
    if (!best || SOURCE_RANK[source] > SOURCE_RANK[best]) best = source;
  }
  return best;
}

/**
 * 由 companies.domain 推官网。
 *
 * 两个坑：
 *   1. jobs 侧的 domain 常是子域（IBM 是 `careers.ibm.com`），直接拼会写出
 *      `https://careers.ibm.com/`；取 registrableDomain 得到 `ibm.com`。
 *   2. 有些 domain 本身就是 ATS（`boards.greenhouse.io` / `jobs.lever.co`），
 *      那不是公司官网，宁可不写。
 */
function websiteFromDomain(domain: string | null | undefined): string | null {
  const host = hostOfUrl(domain ? `https://${domain}` : null);
  if (!host || isAtsHost(host)) return null;
  return `https://${registrableDomain(host)}/`;
}

/** 判断现有 website 是否只是"由 domain 推出的 https://<可注册域>"。 */
function isDerivedWebsite(website: string | null, domain: string | null | undefined): boolean {
  if (!website || !domain) return false;
  const siteHost = hostOfUrl(website);
  const domainHost = hostOfUrl(`https://${domain}`);
  if (!siteHost || !domainHost) return false;
  if (registrableDomain(siteHost) !== registrableDomain(domainHost)) return false;
  try {
    const path = new URL(website).pathname;
    return path === '/' || path === '';
  } catch {
    return false;
  }
}

interface Candidate {
  value: string | null | undefined;
  kind: EnrichmentSource;
  url: string | null | undefined;
}

export function mergeCompanyProfile(input: MergeInput): MergeResult {
  const now = input.now ?? new Date().toISOString();
  const company: CompanyRecord = input.company;
  const sec = input.sec ?? null;
  const wikidata = input.wikidata ?? null;
  const wikipedia = input.wikipedia ?? null;
  const site = input.site ?? null;

  const notes: string[] = [];
  const evidence: ProfileFields = { ...(company.profile_fields ?? {}) };
  const contributed = new Set<EnrichmentSource>();

  /** 记下"这个字段由哪个源提供"，已有证据键保留不覆盖。 */
  const take = (field: string, kind: EnrichmentSource, sourceUrl: string): void => {
    contributed.add(kind);
    if (!sourceUrl || !isHttpUrl(sourceUrl)) return;
    if (!evidence[field]) {
      evidence[field] = { source_kind: kind, source_url: sourceUrl, fetched_at: now };
    } else if (evidence[field].source_kind !== kind) {
      notes.push(`${field}: 保留已有证据（${evidence[field].source_kind}）`);
    }
  };

  /** 按优先级取第一个"有值且有可点开证据 URL"的候选。 */
  const pickCandidate = (field: string, candidates: Candidate[]): Candidate | null => {
    for (const candidate of candidates) {
      const value = textOrNull(candidate.value);
      if (value && candidate.url && isHttpUrl(candidate.url)) {
        take(field, candidate.kind, candidate.url);
        return { ...candidate, value };
      }
    }
    return null;
  };

  /* ------------------------------------------------------- description */
  let description = textOrNull(company.description);
  let descriptionSourceUrl: string | null = null;
  if (!description) {
    const picked = pickCandidate('description', [
      { value: site?.description, kind: 'official_site', url: site?.sourceUrl },
      { value: wikipedia?.extract, kind: 'wikipedia', url: wikipedia?.url },
      {
        value: isUsableCompanyDescription(wikidata?.description) ? wikidata?.description : null,
        kind: 'wikidata',
        url: wikidata?.sourceUrl,
      },
    ]);
    if (picked) {
      description = textOrNull(picked.value);
      descriptionSourceUrl = picked.url ?? null;
    }
  }

  /* ---------------------------------------------------------- industry */
  let industry = textOrNull(company.industry);
  if (!industry) {
    const siteIndustries = site?.industries.length ? site.industries.join(', ') : null;
    const wikidataIndustries = wikidata?.industries.length ? wikidata.industries.join(', ') : null;
    industry = textOrNull(pickCandidate('industry', [
      { value: sec?.sicDescription, kind: 'sec_edgar', url: sec?.sourceUrl },
      { value: siteIndustries, kind: 'official_site', url: site?.sourceUrl },
      { value: wikidataIndustries, kind: 'wikidata', url: wikidata?.sourceUrl },
    ])?.value);
  }

  /* --------------------------------------------------------- employees */
  let employees = company.employees && company.employees > 0 ? company.employees : null;
  if (!employees) {
    if (sec?.employees) {
      employees = sec.employees;
      take('employees', 'sec_edgar', sec.sourceUrl);
    } else if (wikidata?.employees) {
      employees = wikidata.employees;
      take('employees', 'wikidata', wikidata.sourceUrl);
    }
  }

  /* --------------------------------------------------------- size band */
  // 有官方员工数时不再写官网抓来的分档文本（两套口径会互相矛盾），
  // 但要把员工数折算成同一套分档，列表卡片才有"规模"可展示。
  let sizeBand = canonicalSizeBand(company.size_band);
  if (!sizeBand && employees) {
    sizeBand = deriveSizeBand(employees);
  }
  if (!sizeBand && !employees) {
    sizeBand = textOrNull(pickCandidate('size_band', [
      { value: site?.sizeBand, kind: 'official_site', url: site?.sourceUrl },
    ])?.value);
  }

  /* --------------------------------------------------------- hq country */
  let hqCountry = textOrNull(company.hq_country);
  if (!hqCountry) {
    // 注意：SEC 只贡献 hqCountry（美国州码已折算成 'United States'），
    // 绝不把注册州两位码（DE/CA…）写进 hq_country。
    hqCountry = textOrNull(pickCandidate('hq_country', [
      { value: sec?.hqCountry, kind: 'sec_edgar', url: sec?.sourceUrl },
      { value: wikidata?.hqCountry, kind: 'wikidata', url: wikidata?.sourceUrl },
      { value: site?.hq, kind: 'official_site', url: site?.sourceUrl },
    ])?.value);
  }

  /* ------------------------------------------------------------ website */
  let website = textOrNull(company.website);
  const derivedWebsite = websiteFromDomain(company.domain);
  if (!website) {
    if (wikidata?.website && isHttpUrl(wikidata.website)) {
      website = wikidata.website;
      take('website', 'wikidata', wikidata.sourceUrl);
    } else if (derivedWebsite) {
      website = derivedWebsite;
      take('website', 'official_site', derivedWebsite);
    }
  } else if (
    derivedWebsite &&
    isDerivedWebsite(website, company.domain) &&
    wikidata?.website &&
    isHttpUrl(wikidata.website) &&
    hostOfUrl(wikidata.website) !== hostOfUrl(website)
  ) {
    // 自动推导出来的官网可以被官方 P856 替换；人工值不动
    website = wikidata.website;
    take('website', 'wikidata', wikidata.sourceUrl);
  }

  /* ------------------------------------------------------- listed status */
  const currentStatus: ListedStatus = company.listed_status === 'public' || company.listed_status === 'private'
    ? company.listed_status
    : 'unknown';
  let listedStatus: ListedStatus = currentStatus;
  if (currentStatus === 'unknown') {
    if (sec) {
      listedStatus = 'public';
      take('listed_status', 'sec_edgar', sec.sourceUrl);
    } else if (wikidata?.listedStatus === 'public') {
      listedStatus = 'public';
      take('listed_status', 'wikidata', wikidata.sourceUrl);
    }
    // 没有证据就保持 unknown；绝不写 'private'
  }

  let ticker = textOrNull(company.ticker);
  if (!ticker) {
    if (sec?.ticker) {
      ticker = sec.ticker;
      take('ticker', 'sec_edgar', sec.sourceUrl);
    } else if (wikidata?.ticker) {
      ticker = wikidata.ticker;
      take('ticker', 'wikidata', wikidata.sourceUrl);
    }
  }

  let exchange = textOrNull(company.exchange);
  if (!exchange) {
    if (sec?.exchanges[0]) {
      exchange = sec.exchanges[0];
      take('exchange', 'sec_edgar', sec.sourceUrl);
    } else if (wikidata?.exchange) {
      exchange = wikidata.exchange;
      take('exchange', 'wikidata', wikidata.sourceUrl);
    }
  }

  /* ------------------------------------------------------ 官方实体锚点 */
  let wikidataQid = textOrNull(company.wikidata_qid);
  if (!wikidataQid && wikidata) {
    wikidataQid = wikidata.qid;
    take('wikidata_qid', 'wikidata', wikidata.sourceUrl);
  }
  let secCik = textOrNull(company.sec_cik);
  if (!secCik && sec) {
    secCik = sec.cik;
    take('sec_cik', 'sec_edgar', sec.sourceUrl);
  }

  /* --------------------------------------------- logo 只进证据不写库 */
  for (const [index, url] of (wikidata?.logoUrls ?? []).entries()) {
    const key = index === 0 ? 'logo_candidate' : `logo_candidate_${index + 1}`;
    if (!evidence[key]) {
      evidence[key] = { source_kind: 'wikidata', source_url: url, fetched_at: now };
      contributed.add('wikidata');
    }
  }

  /* ------------------------------------------------------ profile status */
  let profileStatus: 'ok' | 'review' | null = null;
  if (company.profile_status === 'ok') profileStatus = 'ok'; // 不降级
  else if (description) profileStatus = 'ok';
  else if (industry || hqCountry || employees || sizeBand) profileStatus = 'review';
  else profileStatus = null;

  const fields: MergedFields = {
    description,
    industry,
    employees,
    size_band: sizeBand,
    hq_country: hqCountry,
    website,
    listed_status: listedStatus,
    ticker,
    exchange,
    wikidata_qid: wikidataQid,
    sec_cik: secCik,
  };

  /* --------------------------------------------------------------- patch */
  const patch: Record<string, unknown> = {};
  const setIfChanged = (column: string, before: unknown, after: unknown): void => {
    const a = before ?? null;
    const b = after ?? null;
    if (a !== b) patch[column] = b;
  };

  setIfChanged('description', textOrNull(company.description), description);
  setIfChanged('industry', textOrNull(company.industry), industry);
  setIfChanged('employees', company.employees ?? null, employees);
  setIfChanged('size_band', canonicalSizeBand(company.size_band), sizeBand);
  setIfChanged('hq_country', textOrNull(company.hq_country), hqCountry);
  setIfChanged('website', textOrNull(company.website), website);
  setIfChanged('listed_status', currentStatus, listedStatus);
  setIfChanged('ticker', textOrNull(company.ticker), ticker);
  setIfChanged('exchange', textOrNull(company.exchange), exchange);
  setIfChanged('wikidata_qid', textOrNull(company.wikidata_qid), wikidataQid);
  setIfChanged('sec_cik', textOrNull(company.sec_cik), secCik);

  const previousEvidence = JSON.stringify(company.profile_fields ?? {});
  if (JSON.stringify(evidence) !== previousEvidence && Object.keys(evidence).length > 0) {
    patch.profile_fields = evidence;
  }

  const profileSourceUrl = descriptionSourceUrl ?? textOrNull(company.profile_source_url);
  if (profileSourceUrl && profileSourceUrl !== textOrNull(company.profile_source_url)) {
    patch.profile_source_url = profileSourceUrl;
  }

  const enrichmentSource = strongestSource(contributed);
  if (enrichmentSource && enrichmentSource !== textOrNull(company.enrichment_source)) {
    patch.enrichment_source = enrichmentSource;
  }

  if (profileStatus && profileStatus !== company.profile_status) {
    patch.profile_status = profileStatus;
  }

  const changed = Object.keys(patch).length > 0;
  if (changed) patch.enriched_at = now;
  else notes.push('无新增字段');

  return {
    fields,
    evidence,
    patch,
    profileStatus,
    enrichmentSource,
    profileSourceUrl,
    changed,
    notes,
  };
}

/** 补一个空字段时需要的证据对象（导出给测试断言形状用）。 */
export function evidenceOf(kind: FieldEvidence['source_kind'], url: string, fetchedAt: string): FieldEvidence {
  return { source_kind: kind, source_url: url, fetched_at: fetchedAt };
}
