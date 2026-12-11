import assert from 'node:assert/strict';
import {
  isGenericSingleToken,
  matchCompaniesToSponsorship,
  mergeUscisAggregates,
  normalizeEmployerBaseName,
  normalizeEmployerName,
  parseCsvLine,
  parseUkSponsorCsv,
  parseUscisH1bCsv,
} from '@/lib/company-sponsorship-matcher';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

// 1. Legal suffix & base normalization
eq(normalizeEmployerName('Databricks, Inc.'), 'databricks', 'strip Inc.');
eq(normalizeEmployerName('Stripe, LLC'), 'stripe', 'strip LLC');
eq(normalizeEmployerName('OpenAI, L.L.C.'), 'openai', 'strip L.L.C.');
eq(normalizeEmployerName('Arm Limited'), 'arm', 'strip Limited');
eq(normalizeEmployerName('Barclays PLC'), 'barclays', 'strip PLC');
eq(normalizeEmployerName('JPMorgan Chase Bank, N.A.'), 'jpmorgan chase bank', 'strip N.A.');
eq(normalizeEmployerName('Acme Holdings Co., Ltd.'), 'acme holdings', 'iteratively strip Co. and Ltd.');
eq(normalizeEmployerBaseName('Snowflake Computing North America, Inc.'), 'snowflake computing', 'strip North America');
eq(normalizeEmployerBaseName('Revolut UK Ltd'), 'revolut', 'strip UK');
eq(normalizeEmployerBaseName('Capital Group LLC'), 'capital group', 'keep non-generic two-word base when core is generic');

// 2. Generic single-token collision guard
for (const generic of ['Capital', 'Tech', 'Global', 'Box', 'One']) {
  check(isGenericSingleToken(generic.toLowerCase()), `generic guard blocks ${generic}`);
}
check(!isGenericSingleToken('databricks'), 'non-generic single token allowed');
check(!isGenericSingleToken('scale ai'), 'multi-token phrase allowed');

// 3. RFC 4180 CSV parser (quoted commas + escaped quotes)
const parsedRow = parseCsvLine('2023,"Stripe, Inc.",120,2,85,1,"San Francisco ""HQ"""');
eq(parsedRow.length, 7, 'CSV column count');
eq(parsedRow[1], 'Stripe, Inc.', 'quoted comma preserved');
eq(parsedRow[6], 'San Francisco "HQ"', 'escaped quotes preserved');

// 4. USCIS H-1B CSV aggregation across years & aliases
const uscisCsv2022 = [
  'Fiscal Year,Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial',
  '2022,"Amazon.com Services, LLC",1000,20,2000,10',
  '2022,"Amazon Web Services, Inc.",500,5,1000,5',
  '2022,"Meta Platforms, Inc.",800,10,1200,5',
  '2022,"Capital USA LLC",5,0,5,0',
  '2022,"One Holdings Corp",3,0,2,0',
].join('\n');

const uscisCsv2023 = [
  'Fiscal Year,Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial',
  '2023,"AMAZON.COM SERVICES LLC",400,10,600,10',
  '2023,"JPMorgan Chase Bank, N.A.",300,5,500,5',
  '2023,"Goldman Sachs & Co. LLC",250,4,350,6',
].join('\n');

const map2022 = parseUscisH1bCsv(uscisCsv2022);
const map2023 = parseUscisH1bCsv(uscisCsv2023);
const mergedUscis = mergeUscisAggregates([map2022, map2023]);

const amazonAgg = mergedUscis.get('amazon');
check(Boolean(amazonAgg), 'Amazon merged across Amazon.com Services & AWS');
eq(amazonAgg?.initialApprovals, 1900, 'Amazon initial approvals summed');
eq(amazonAgg?.continuingApprovals, 3600, 'Amazon continuing approvals summed');
eq(amazonAgg?.filings, 5500, 'Amazon total approved filings summed');
eq(amazonAgg?.approvalRate, 0.9892, 'Amazon approval rate computed accurately');
eq(amazonAgg?.fiscalYears.join(','), '2022,2023', 'Amazon fiscal years merged');

// 5. UK Home Office Skilled Worker CSV filtering & rating preference
const ukCsv = [
  'Organisation Name,Town/City,County,Type & Rating,Route',
  '"Monzo Bank Ltd",London,,Worker (B rating),Skilled Worker',
  '"Monzo Bank Limited",London,,Worker (A rating),Skilled Worker',
  '"Local Charity Org",Manchester,,Worker (A rating),Charity Worker',
  '"Creative Studio UK",Bristol,,Worker (A rating),Creative Worker',
  '"Deliveroo PLC",London,,Worker (A rating),Skilled Worker',
].join('\n');

const ukMap = parseUkSponsorCsv(ukCsv);
check(ukMap.has('monzo bank'), 'UK Skilled Worker included');
eq(ukMap.get('monzo bank')?.licenseRating, 'A rating', 'UK prefers A rating over B rating');
check(!ukMap.has('local charity org'), 'Charity Worker excluded');
check(!ukMap.has('creative studio uk'), 'Creative Worker excluded');
check(ukMap.has('deliveroo'), 'Deliveroo PLC normalized');

// 6. End-to-end matching & country isolation + generic block
const records = matchCompaniesToSponsorship(
  [
    { id: 1, name: 'Amazon' },
    { id: 2, name: 'Meta' },
    { id: 3, name: 'JPMorgan Chase' },
    { id: 4, name: 'Goldman Sachs' },
    { id: 5, name: 'Monzo Bank' },
    { id: 6, name: 'Deliveroo' },
    { id: 7, name: 'Capital' },
    { id: 8, name: 'One' },
  ],
  mergedUscis,
  ukMap,
);

const amazonUs = records.find((r) => r.company_id === 1 && r.country_code === 'US');
const amazonGb = records.find((r) => r.company_id === 1 && r.country_code === 'GB');
check(Boolean(amazonUs), 'Amazon US record created');
check(!amazonGb, 'Amazon not fabricated for GB without UK record');
eq(amazonUs?.program, 'us_h1b', 'Amazon US program');
eq(amazonUs?.initial_approvals_3yr, 1900, 'Amazon US initial_approvals_3yr');

const metaUs = records.find((r) => r.company_id === 2 && r.country_code === 'US');
const jpmUs = records.find((r) => r.company_id === 3 && r.country_code === 'US');
const gsUs = records.find((r) => r.company_id === 4 && r.country_code === 'US');
check(Boolean(metaUs), 'Meta Platforms -> Meta');
check(Boolean(jpmUs), 'JPMorgan Chase Bank, N.A. -> JPMorgan Chase');
check(Boolean(gsUs), 'Goldman Sachs & Co. LLC -> Goldman Sachs');

const monzoGb = records.find((r) => r.company_id === 5 && r.country_code === 'GB');
const monzoUs = records.find((r) => r.company_id === 5 && r.country_code === 'US');
check(Boolean(monzoGb), 'Monzo Bank matched for GB');
check(!monzoUs, 'Monzo Bank not fabricated for US');
eq(monzoGb?.program, 'uk_skilled_worker', 'Monzo program uk_skilled_worker');
eq(monzoGb?.license_rating, 'A rating', 'Monzo license rating');

check(!records.some((r) => r.company_id === 7), 'Generic single token Capital blocked from base match');
check(!records.some((r) => r.company_id === 8), 'Generic single token One blocked from base match');

console.log(`test-company-sponsorship-matcher: ${passed} checks passed`);
