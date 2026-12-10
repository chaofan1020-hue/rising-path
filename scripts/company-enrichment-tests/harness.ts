/**
 * 离线测试的公共夹具与断言计数器。
 *
 * 拆成多文件是为了守住"单文件 ≤400 行"：harness 提供商品化的来源画像构造器，
 * 各 spec 只写断言。
 */
import assert from 'node:assert/strict';

import type {
  CompanyRecord,
  SecProfile,
  SiteProfile,
  WikidataProfile,
  WikipediaProfile,
} from '../../src/lib/company-enrichment';

export { assert };

export const FIXED_NOW = '2026-12-10T02:00:00.000Z';

let passed = 0;

export function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
}

export function checks(): number {
  return passed;
}

export function baseCompany(overrides: Partial<CompanyRecord> = {}): CompanyRecord {
  return {
    id: 1,
    name: 'Acme Robotics',
    domain: 'acmerobotics.com',
    description: null,
    industry: null,
    size_band: null,
    hq_country: null,
    website: null,
    listed_status: 'unknown',
    ticker: null,
    exchange: null,
    employees: null,
    wikidata_qid: null,
    sec_cik: null,
    profile_status: 'pending',
    profile_source_url: null,
    profile_fields: null,
    enrichment_source: null,
    enriched_at: null,
    ...overrides,
  };
}

export function secProfile(overrides: Partial<SecProfile> = {}): SecProfile {
  return {
    cik: '001018724',
    name: 'AMAZON COM INC',
    ticker: 'AMZN',
    sicDescription: 'Retail-Catalog & Mail-Order Houses',
    tickers: ['AMZN'],
    exchanges: ['Nasdaq'],
    stateOfIncorporation: 'DE',
    hqCountry: 'United States',
    businessAddress: '410 TERRY AVENUE NORTH, SEATTLE, WA, 98109',
    formerNames: ['Amazon.com, Inc.'],
    employees: 1525000,
    sourceUrl: 'https://data.sec.gov/submissions/CIK001018724.json',
    ...overrides,
  };
}

export function wikidataProfile(overrides: Partial<WikidataProfile> = {}): WikidataProfile {
  return {
    qid: 'Q37156',
    label: 'Acme Robotics',
    description: 'American robotics company',
    industries: ['information technology'],
    employees: 420,
    hqCountry: 'United States',
    website: 'https://www.acme.com/',
    listedStatus: 'public',
    ticker: 'ACME',
    exchange: 'New York Stock Exchange',
    logoUrls: ['https://commons.wikimedia.org/wiki/Special:FilePath/Acme%20logo.svg?width=256'],
    enwikiTitle: 'Acme Robotics',
    sourceUrl: 'https://www.wikidata.org/wiki/Q37156',
    ...overrides,
  };
}

export function wikipediaProfile(overrides: Partial<WikipediaProfile> = {}): WikipediaProfile {
  return {
    title: 'Acme Robotics',
    extract: 'Acme Robotics is an American company that builds warehouse robots for manufacturers.',
    url: 'https://en.wikipedia.org/wiki/Acme_Robotics',
    ...overrides,
  };
}

export function siteProfile(overrides: Partial<SiteProfile> = {}): SiteProfile {
  return {
    description: 'Acme Robotics designs autonomous mobile robots for warehouses and factories.',
    hq: 'San Jose, California',
    sizeBand: '201-500',
    industries: ['Manufacturing'],
    sourceUrl: 'https://acmerobotics.com/about',
    confidence: 'ok',
    ...overrides,
  };
}
