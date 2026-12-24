import assert from 'node:assert/strict';
import {
  cleanCompanyNameForMatching,
  isGenericSingleToken,
  matchCompaniesToSponsorship,
  mergeUscisAggregates,
  mergeUscisWithDol,
  normalizeEmployerBaseName,
  normalizeEmployerName,
  parseCaLmiaCsv,
  parseCsvLine,
  parseDolLcaCsv,
  parseNlIndHtml,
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
check(ukMap.has('monzo'), 'UK Skilled Worker included');
eq(ukMap.get('monzo')?.licenseRating, 'A rating', 'UK prefers A rating over B rating');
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

// 7. E1-1 enterprise legal-entity aliases & unique subsidiary matching + ambiguity guard
const enterpriseCsv = [
  'Fiscal Year,Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial',
  '2023,"ORACLE AMERICA, INC.",450,5,1200,10',
  '2023,"CITIBANK, N.A.",120,2,400,5',
  '2023,"CITIGROUP GLOBAL MARKETS INC.",80,1,200,3',
  '2023,"ROBERT BOSCH LLC",90,1,150,2',
  '2023,"WELLS FARGO BANK, N.A.",200,4,550,6',
  '2023,"CAPITAL ONE SERVICES, LLC",310,3,620,4',
  '2023,"ABBOTT LABORATORIES",140,2,260,3',
  '2023,"STATE STREET BANK AND TRUST COMPANY",85,1,180,2',
  '2023,"JOHNSON & JOHNSON SERVICES, INC.",160,2,340,4',
  '2023,"HITACHI VANTARA LLC",60,1,110,2',
  '2023,"LABORATORY CORPORATION OF AMERICA",45,0,90,1',
  '2023,"TD BANK, N.A.",55,1,95,2',
  '2023,"ADVANCED MICRO DEVICES, INC.",210,3,490,5',
  '2023,"PALANTIR TECHNOLOGIES INC.",75,1,140,2',
  '2023,"NEBULA TECHNOLOGIES INC.",10,0,15,0',
  '2023,"NEBULA SOLUTIONS LLC",8,0,12,0',
].join('\n');

const entMap = parseUscisH1bCsv(enterpriseCsv);
const entRecords = matchCompaniesToSponsorship(
  [
    { id: 101, name: 'Oracle' },
    { id: 102, name: 'Citigroup' },
    { id: 103, name: 'Citi' },
    { id: 104, name: 'Bosch' },
    { id: 105, name: 'Wells Fargo' },
    { id: 106, name: 'Capital One' },
    { id: 107, name: 'Abbott' },
    { id: 108, name: 'State Street' },
    { id: 109, name: 'Johnson & Johnson' },
    { id: 110, name: 'Hitachi' },
    { id: 111, name: 'Labcorp' },
    { id: 112, name: 'TD Bank' },
    { id: 113, name: 'AMD' },
    { id: 114, name: 'Palantir' },
    { id: 115, name: 'Nebula' },
  ],
  entMap,
  new Map(),
);

const byId = new Map(entRecords.map((r) => [r.company_id, r]));
check(byId.has(101), 'ORACLE AMERICA, INC. -> Oracle');
check(byId.has(102) && byId.get(102)?.filings_3yr === 800, 'CITIBANK + CITIGROUP GLOBAL MARKETS -> Citigroup summed');
check(byId.has(103), 'Citi alias also resolves cleanly');
check(byId.has(104), 'ROBERT BOSCH LLC -> Bosch');
check(byId.has(105), 'WELLS FARGO BANK, N.A. -> Wells Fargo');
check(byId.has(106), 'CAPITAL ONE SERVICES, LLC -> Capital One');
check(byId.has(107), 'ABBOTT LABORATORIES -> Abbott');
check(byId.has(108), 'STATE STREET BANK AND TRUST -> State Street');
check(byId.has(109), 'JOHNSON & JOHNSON SERVICES -> Johnson & Johnson');
check(byId.has(110), 'HITACHI VANTARA LLC -> Hitachi');
check(byId.has(111), 'LABORATORY CORPORATION OF AMERICA -> Labcorp');
check(byId.has(112), 'TD BANK, N.A. -> TD Bank');
check(byId.has(113), 'ADVANCED MICRO DEVICES -> AMD');
check(byId.has(114), 'Unique subsidiary PALANTIR TECHNOLOGIES -> Palantir');
check(!byId.has(115), 'Ambiguous subsidiary base Nebula blocked when both Technologies & Solutions exist');

// Prototype property names in real company lists must never crash matcher
const protoRecords = matchCompaniesToSponsorship(
  [
    { id: 201, name: 'Constructor' },
    { id: 202, name: 'toString' },
  ],
  entMap,
  new Map(),
);
eq(protoRecords.length, 0, 'Prototype key company names handled safely without crash');

// 8. V2-1 dirty company name cleanup
eq(cleanCompanyNameForMatching('DoorDash High Volume'), 'DoorDash', 'Strip High Volume');
eq(cleanCompanyNameForMatching('Joe & the Juice / United States'), 'Joe & the Juice', 'Strip country qualifier');
eq(cleanCompanyNameForMatching('Wolt - English'), 'Wolt', 'Strip language qualifier');
eq(cleanCompanyNameForMatching('Find your role: Open positions at Nebius'), 'Nebius', 'Strip Find your role prefix');
eq(cleanCompanyNameForMatching('Mercedes-Benz'), 'Mercedes-Benz', 'Preserve genuine hyphenated brands');

// 9. V2-1 DOL LCA parser + non-overlapping FY merge + NL IND HTML + CA LMIA CSV
const dolCsv = [
  'CASE_STATUS,VISA_CLASS,EMPLOYER_NAME,DECISION_DATE',
  'Certified,H-1B,"ORACLE AMERICA, INC.",2024-06-15',
  'Certified,H-1B,"ORACLE AMERICA, INC.",2023-03-10',
  'Denied,H-1B,"ORACLE AMERICA, INC.",2024-07-01',
  'Certified - Withdrawn,H-1B,"ORACLE AMERICA, INC.",2024-07-02',
  'Certified,H-1B,"ANOTHER AI STARTUP INC",2025-02-01',
  'Certified,E-3,"SYDNEY TECH PTY LTD",2024-11-10',
].join('\n');

const dolMap = parseDolLcaCsv(dolCsv);
check(dolMap.get('oracle')?.filings === 2, 'DOL parser counts only Certified H-1B/E-3 across 2023 & 2024');
check(dolMap.get('another ai startup')?.filings === 1, 'DOL parser captures FY2025 startup');
check(dolMap.has('sydney tech'), 'DOL parser captures Certified E-3');

const mergedUsDol = mergeUscisWithDol(entMap, [dolMap]);
// entMap had Oracle FY2023 with 1650 filings; DOL FY2023 must NOT be double-counted, only FY2024 (+1) added!
eq(mergedUsDol.get('oracle')?.filings, 1651, 'Non-overlapping DOL FY2024 merges cleanly without double-counting FY2023');
check(mergedUsDol.get('oracle')?.fiscalYears.includes('2024'), 'Fiscal years updated with 2024');

const nlHtml = `
  <table>
    <thead><tr><th>Organisation</th><th>KvK number</th></tr></thead>
    <tbody>
      <tr><td>Adyen N.V.</td><td>34259528</td></tr>
      <tr><td>ASML Netherlands B.V.</td><td>17085815</td></tr>
      <tr><td>Booking.com B.V.</td><td>31047344</td></tr>
    </tbody>
  </table>
`;
const nlMap = parseNlIndHtml(nlHtml);
check(nlMap.has('adyen'), 'NL IND parses Adyen');
check(nlMap.has('asml'), 'NL IND normalizes ASML Netherlands B.V.');
check(nlMap.has('booking.com'), 'NL IND normalizes Booking.com B.V.');

const caCsv = [
  'Employer,Province,Program Stream,Approved Positions,Year',
  '"Shopify Inc.",ON,High-Wage,12,2024',
  '"Wealthsimple Technologies Inc.",ON,Global Talent Stream,4,2025',
].join('\n');
const caMap = parseCaLmiaCsv(caCsv);
eq(caMap.get('shopify')?.approvedPositions, 12, 'CA LMIA sums Shopify positions');
eq(caMap.get('wealthsimple technologies')?.approvedPositions, 4, 'CA LMIA parses Wealthsimple');

const multiRecords = matchCompaniesToSponsorship(
  [
    { id: 301, name: 'Adyen' },
    { id: 302, name: 'Shopify / Canada' },
    { id: 303, name: 'Find your role: Open positions at Nebius' },
  ],
  new Map(),
  new Map(),
  {},
  { nlMap, caMap },
);
check(multiRecords.some((r) => r.company_id === 301 && r.country_code === 'NL' && r.program === 'nl_ind_sponsor'), 'NL match emitted');
check(multiRecords.some((r) => r.company_id === 302 && r.country_code === 'CA' && r.program === 'ca_lmia' && r.filings_3yr === 12), 'CA LMIA match emitted with cleaned name');

// 10. U5-3A short curated target (EY), Canada/Netherlands/Europe base stripping & enterprise aliases
const u53UsCsv = [
  'Fiscal Year,Employer,Initial Approval,Initial Denial,Continuing Approval,Continuing Denial',
  '2023,"ERNST & YOUNG U.S. LLP",1000,10,4000,20',
  '2023,"OPTUM SERVICES, INC.",300,5,900,10',
  '2023,"THE BANK OF NEW YORK MELLON",120,2,350,4',
  '2023,"WSP USA INC.",180,3,420,5',
].join('\n');
const u53UkCsv = [
  'Organisation Name,Town/City,County,Type & Rating,Route',
  '"Ernst & Young",London,,Worker (A rating),Skilled Worker',
  '"TikTok Information Technologies UK Limited",London,,Worker (A rating),Skilled Worker',
  '"Jane Street Europe Limited",London,,Worker (A rating),Skilled Worker',
  '"Facebook UK",London,,Worker (A rating),Skilled Worker',
].join('\n');
const u53CaCsv = [
  'Employer,Province,Program Stream,Approved Positions,Year',
  '"Royal Bank of Canada",ON,High-Wage,36,2025',
  '"Amazon Development Centre Canada ULC",BC,Global Talent Stream,436,2025',
  '"Ubisoft Divertissements Inc.",QC,High-Wage,144,2025',
].join('\n');
const u53Records = matchCompaniesToSponsorship(
  [
    { id: 401, name: 'EY' },
    { id: 402, name: 'UnitedHealth Group' },
    { id: 403, name: 'BNY Mellon' },
    { id: 404, name: 'WSP' },
    { id: 405, name: 'TikTok' },
    { id: 406, name: 'Jane Street' },
    { id: 407, name: 'Meta' },
    { id: 408, name: 'RBC' },
    { id: 409, name: 'Amazon' },
    { id: 410, name: 'Ubisoft' },
    { id: 411, name: 'AI' },
  ],
  parseUscisH1bCsv(u53UsCsv),
  parseUkSponsorCsv(u53UkCsv),
  {},
  { caMap: parseCaLmiaCsv(u53CaCsv) },
);
check(u53Records.some((r) => r.company_id === 401 && r.country_code === 'US' && r.filings_3yr === 5000), 'U5-3A EY (2-char curated target) matches US Ernst & Young U.S. LLP');
check(u53Records.some((r) => r.company_id === 401 && r.country_code === 'GB'), 'U5-3A EY matches UK Ernst & Young');
check(u53Records.some((r) => r.company_id === 402 && r.country_code === 'US'), 'U5-3A UnitedHealth Group matches Optum Services');
check(u53Records.some((r) => r.company_id === 403 && r.country_code === 'US'), 'U5-3A BNY Mellon matches The Bank of New York Mellon');
check(u53Records.some((r) => r.company_id === 404 && r.country_code === 'US'), 'U5-3A WSP matches WSP USA');
check(u53Records.some((r) => r.company_id === 405 && r.country_code === 'GB'), 'U5-3A TikTok matches TikTok Information Technologies UK');
check(u53Records.some((r) => r.company_id === 406 && r.country_code === 'GB'), 'U5-3A Jane Street matches Jane Street Europe');
check(u53Records.some((r) => r.company_id === 407 && r.country_code === 'GB'), 'U5-3A Meta matches Facebook UK');
check(u53Records.some((r) => r.company_id === 408 && r.country_code === 'CA' && r.filings_3yr === 36), 'U5-3A RBC matches Royal Bank of Canada CA LMIA');
check(u53Records.some((r) => r.company_id === 409 && r.country_code === 'CA' && r.filings_3yr === 436), 'U5-3A Amazon matches Amazon Development Centre Canada');
check(u53Records.some((r) => r.company_id === 410 && r.country_code === 'CA' && r.filings_3yr === 144), 'U5-3A Ubisoft matches Ubisoft Divertissements');
check(!u53Records.some((r) => r.company_id === 411), 'U5-3A generic 2-char AI remains blocked');

console.log(`test-company-sponsorship-matcher: ${passed} checks passed`);
