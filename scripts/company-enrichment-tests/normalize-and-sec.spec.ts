/**
 * 名称归一 + 规模分档 + SEC EDGAR 映射（离线）。
 */
import secTickersFixture from '../../fixtures/company-enrichment/sec-company-tickers.json';
import secFixture from '../../fixtures/company-enrichment/sec-submissions.json';

import {
  canonicalSizeBand,
  companyNameKey,
  deriveSizeBand,
  isHttpUrl,
  isUsableCompanyDescription,
  isUsStateCode,
  strictNameKey,
  mapEmployeeConcept,
  mapSubmissions,
  mapTickerIndex,
  matchSecCik,
  normalizeCompanyName,
  normalizeSecTitle,
  padCik,
} from '../../src/lib/company-enrichment';
import { employeesConceptUrl, submissionsUrl } from '../../src/lib/company-enrichment/sec-edgar';
import { assert, check } from './harness';

/* ---------------------------------------------------------- normalization */

check('normalize: & ↔ and + legal suffix', () => {
  assert.equal(normalizeCompanyName('AT&T Inc.'), 'at and t');
});

check('normalize: & + Co suffix leaves no dangling and', () => {
  assert.equal(normalizeCompanyName('JPMorgan Chase & Co.'), 'jpmorgan chase');
});

check('normalize: parenthetical alias removed', () => {
  assert.equal(normalizeCompanyName('IBM (International Business Machines)'), 'ibm');
});

check('normalize: leading The + Company suffix', () => {
  assert.equal(normalizeCompanyName('The Walt Disney Company'), 'walt disney');
});

check('normalize: punctuation and extra spacing', () => {
  assert.equal(normalizeCompanyName('  acme   robotics,  LLC '), 'acme robotics');
});

check('normalize: SEC title strips state suffix', () => {
  assert.equal(normalizeSecTitle('Boeing Co  /DE/'), 'boeing');
});

check('normalize: size band boundaries', () => {
  const cases: Array<[number, string]> = [
    [1, '1-10'], [10, '1-10'], [11, '11-50'], [200, '51-200'], [201, '201-500'],
    [500, '201-500'], [501, '501-1000'], [1000, '501-1000'], [1001, '1001-5000'],
    [5000, '1001-5000'], [5001, '5001-10000'], [10000, '5001-10000'], [10001, '10000+'],
  ];
  for (const [count, band] of cases) assert.equal(deriveSizeBand(count), band, `${count}`);
});

check('normalize: size band rejects empty/negative', () => {
  assert.equal(deriveSizeBand(null), null);
  assert.equal(deriveSizeBand(0), null);
  assert.equal(deriveSizeBand(-5), null);
});

check('normalize: legacy size band canonicalized', () => {
  assert.equal(canonicalSizeBand('10,001+'), '10000+');
  assert.equal(canonicalSizeBand('501-1,000'), '501-1000');
  assert.equal(canonicalSizeBand('51-200'), '51-200');
  assert.equal(canonicalSizeBand(null), null);
});

check('normalize: isHttpUrl', () => {
  assert.equal(isHttpUrl('https://www.ibm.com/'), true);
  assert.equal(isHttpUrl('ftp://ibm.com'), false);
  assert.equal(isHttpUrl('not a url'), false);
  assert.equal(isHttpUrl(null), false);
});

check('normalize: DB join key is lower(btrim(name))', () => {
  assert.equal(companyNameKey('  Acme Robotics '), 'acme robotics');
  assert.equal(companyNameKey('IBM'), 'ibm');
});

/* ------------------------------------------------------------------- SEC */

const tickerIndex = mapTickerIndex(secTickersFixture as unknown);

check('sec: ticker index parses and pads CIK', () => {
  assert.ok(tickerIndex.length >= 10);
  const apple = tickerIndex.find((entry) => entry.ticker === 'AAPL');
  assert.equal(apple?.cik, '000320193');
});

check('sec: padCik keeps 9 digits', () => {
  assert.equal(padCik(320193), '000320193');
  assert.equal(padCik('000320193'), '000320193');
  assert.equal(padCik('CIK 1018724'), '001018724');
});

check('sec: official URLs need 10-digit padding', () => {
  assert.equal(submissionsUrl('001018724'), 'https://data.sec.gov/submissions/CIK0001018724.json');
  assert.equal(
    employeesConceptUrl('001018724'),
    'https://data.sec.gov/api/xbrl/companyconcept/CIK0001018724/dei/EntityNumberOfEmployees.json',
  );
});

check('sec: exact name match', () => {
  assert.equal(matchSecCik(tickerIndex, 'Apple Inc.')?.cik, '000320193');
});

check('sec: state suffix in SEC title still matches', () => {
  assert.equal(matchSecCik(tickerIndex, 'Boeing')?.cik, '000012927');
});

check('sec: ambiguous prefix is rejected', () => {
  assert.equal(matchSecCik(tickerIndex, 'United'), null);
});

check('sec: duplicate CIKs for the same normalized title are rejected', () => {
  assert.equal(matchSecCik(tickerIndex, 'Foo'), null);
});

check('sec: unknown company is a miss', () => {
  assert.equal(matchSecCik(tickerIndex, 'Nonexistent Widgets'), null);
});

check('sec: submissions mapping', () => {
  const mapped = mapSubmissions(secFixture.submissions);
  assert.ok(mapped);
  assert.equal(mapped.sicDescription, 'Retail-Catalog & Mail-Order Houses');
  assert.deepEqual(mapped.tickers, ['AMZN']);
  assert.deepEqual(mapped.exchanges, ['Nasdaq']);
  assert.equal(mapped.stateOfIncorporation, 'DE');
  assert.equal(mapped.hqCountry, 'United States');
  assert.equal(mapped.businessAddress, '410 TERRY AVENUE NORTH, SEATTLE, WA, 98109');
  assert.deepEqual(mapped.formerNames, ['Amazon.com, Inc.']);
});

check('sec: submissions without optional blocks stays null-safe', () => {
  const mapped = mapSubmissions(secFixture.submissionsMinimal);
  assert.ok(mapped);
  assert.equal(mapped.businessAddress, null);
  assert.deepEqual(mapped.tickers, []);
  // 没有地址时退回注册州：CA 也是美国州
  assert.equal(mapped.hqCountry, 'United States');
});

check('sec: foreign business address yields no hq country', () => {
  const mapped = mapSubmissions({
    cik: '0001234567',
    stateOfIncorporation: 'DE',
    addresses: { business: { city: 'TORONTO', stateOrCountry: 'A6', zipCode: 'M5H' } },
  });
  assert.ok(mapped);
  assert.equal(mapped.stateOfIncorporation, 'DE');
  assert.equal(mapped.hqCountry, null);
});

check('sec: US filing address but foreign incorporation is not a US HQ', () => {
  // 12-10 生产实测：Deutsche Bank 的申报地址在纽约，但注册地不是美国州。
  const mapped = mapSubmissions({
    cik: '0001159508',
    stateOfIncorporation: '2M',
    addresses: { business: { city: 'NEW YORK', stateOrCountry: 'NY', zipCode: '10019' } },
  });
  assert.ok(mapped);
  assert.equal(mapped.hqCountry, null);
});

check('normalize: strict identity keeps parentheticals and legal suffixes apart', () => {
  // 12-10 生产实测：这三个标签在 normalizeCompanyName 下都会折叠成
  // "goldman sachs"，但只有第一个才是母公司。
  assert.equal(strictNameKey('Goldman Sachs'), 'goldman sachs');
  assert.notEqual(strictNameKey('Goldman Sachs (Asia) LLC'), strictNameKey('Goldman Sachs'));
  assert.notEqual(strictNameKey('Goldman Sachs & Co. LLC'), strictNameKey('Goldman Sachs'));
});

check('normalize: generic "US company" description is not usable', () => {
  // 12-10 生产实测：Deloitte 的 Wikidata 描述就是 "US company"
  assert.equal(isUsableCompanyDescription('US company'), false);
  assert.equal(isUsableCompanyDescription('UK company'), false);
  assert.equal(isUsableCompanyDescription('Company'), false);
});

check('normalize: a real one-line description is usable', () => {
  assert.equal(isUsableCompanyDescription('American multinational technology corporation'), true);
  assert.equal(isUsableCompanyDescription('Professional services network headquartered in London'), true);
});

check('sec: US state code detection', () => {
  assert.equal(isUsStateCode('DE'), true);
  assert.equal(isUsStateCode('dc'), true);
  assert.equal(isUsStateCode('PR'), true);
  assert.equal(isUsStateCode('A6'), false);
  assert.equal(isUsStateCode('ON'), false);
  assert.equal(isUsStateCode(null), false);
});

check('sec: employee concept picks the latest period', () => {
  assert.equal(mapEmployeeConcept(secFixture.employees), 1525000);
});

check('sec: employee concept empty units', () => {
  assert.equal(mapEmployeeConcept(secFixture.employeesEmpty), null);
  assert.equal(mapEmployeeConcept(null), null);
});

