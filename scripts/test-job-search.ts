import assert from 'node:assert/strict';
import {
  buildSearchDirectoryFromEntries,
  suggestFromDirectory,
} from '../src/lib/job-search-directory';
import {
  applyJobSearchPlanToQuery,
  buildPostgresWordRegex,
  parseJobSearchQuery,
  rankJobSearchRows,
} from '../src/lib/job-smart-search';

const sampleDir = buildSearchDirectoryFromEntries([
  { name: 'AMD', jobCount: 1256, logoUrl: 'https://cdn.example/amd.png', ticker: null },
  { name: 'Meta', jobCount: 980, logoUrl: 'https://cdn.example/meta.png', ticker: 'META' },
  { name: 'Google', jobCount: 4625, logoUrl: 'https://cdn.example/google.png', ticker: null },
  { name: 'NVIDIA', jobCount: 1800, logoUrl: 'https://cdn.example/nvda.png', ticker: 'NVDA' },
  { name: 'Stripe', jobCount: 450, logoUrl: null, ticker: null },
  { name: 'Goldman Sachs', jobCount: 2400, logoUrl: null, ticker: 'GS' },
  { name: 'JPMorgan Chase', jobCount: 9217, logoUrl: null, ticker: 'JPM' },
  { name: 'Amazon', jobCount: 23894, logoUrl: null, ticker: 'AMZN' },
  { name: 'Citigroup', jobCount: 5791, logoUrl: null, ticker: 'C' },
  { name: 'ServiceNow', jobCount: 1200, logoUrl: null, ticker: 'NOW' },
  { name: 'Box', jobCount: 210, logoUrl: null, ticker: 'BOX' },
  { name: 'Amdocs', jobCount: 85, logoUrl: null, ticker: null },
  { name: 'Databricks Inc.', jobCount: 520, logoUrl: null, ticker: null },
  { name: 'Veeva', jobCount: 793, logoUrl: null, ticker: 'VEEV' },
  { name: 'Built Technologies', jobCount: 17, logoUrl: null, ticker: null },
  { name: 'Apple', jobCount: 3637, logoUrl: null, ticker: 'AAPL' },
  { name: 'Palantir', jobCount: 410, logoUrl: null, ticker: 'PLTR' },
]);

// 1. Exact employer recognition (case-insensitive, alias, ticker, stripped corporate suffix)
const amdPlan = parseJobSearchQuery('amd', sampleDir);
assert.equal(amdPlan.intent, 'exact_company');
assert.deepEqual(amdPlan.companyNames, ['AMD']);

const metaPlan = parseJobSearchQuery('Meta', sampleDir);
assert.equal(metaPlan.intent, 'exact_company');
assert.deepEqual(metaPlan.companyNames, ['Meta']);

const fbPlan = parseJobSearchQuery('facebook', sampleDir);
assert.equal(fbPlan.intent, 'exact_company');
assert.deepEqual(fbPlan.companyNames, ['Meta']);

const nvdaPlan = parseJobSearchQuery('nvda', sampleDir);
assert.equal(nvdaPlan.intent, 'exact_company');
assert.deepEqual(nvdaPlan.companyNames, ['NVIDIA']);

const jpmPlan = parseJobSearchQuery('jpm', sampleDir);
assert.equal(jpmPlan.intent, 'exact_company');
assert.deepEqual(jpmPlan.companyNames, ['JPMorgan Chase']);

const cnGooglePlan = parseJobSearchQuery('谷歌', sampleDir);
assert.equal(cnGooglePlan.intent, 'exact_company');
assert.deepEqual(cnGooglePlan.companyNames, ['Google']);

const strippedSuffixPlan = parseJobSearchQuery('databricks', sampleDir);
assert.equal(strippedSuffixPlan.intent, 'exact_company');
assert.deepEqual(strippedSuffixPlan.companyNames, ['Databricks Inc.']);

// Stage S10-1: Corporate full-name / legal suffix compatibility
const veevaFullPlan = parseJobSearchQuery('Veeva Systems', sampleDir);
assert.equal(veevaFullPlan.intent, 'exact_company');
assert.deepEqual(veevaFullPlan.companyNames, ['Veeva']);

const veevaIncCompound = parseJobSearchQuery('Veeva Systems Inc. consultant', sampleDir);
assert.equal(veevaIncCompound.intent, 'compound');
assert.deepEqual(veevaIncCompound.companyNames, ['Veeva']);
assert.deepEqual(veevaIncCompound.keywords, ['consultant']);

const builtShortPlan = parseJobSearchQuery('Built', sampleDir);
assert.equal(builtShortPlan.intent, 'exact_company');
assert.deepEqual(builtShortPlan.companyNames, ['Built Technologies']);

const appleIncPlan = parseJobSearchQuery('Apple Inc.', sampleDir);
assert.equal(appleIncPlan.intent, 'exact_company');
assert.deepEqual(appleIncPlan.companyNames, ['Apple']);

const palantirTechPlan = parseJobSearchQuery('Palantir Technologies', sampleDir);
assert.equal(palantirTechPlan.intent, 'exact_company');
assert.deepEqual(palantirTechPlan.companyNames, ['Palantir']);

const metaPlatformsPlan = parseJobSearchQuery('Meta Platforms', sampleDir);
assert.equal(metaPlatformsPlan.intent, 'exact_company');
assert.deepEqual(metaPlatformsPlan.companyNames, ['Meta']);

// Guard: "Google Systems" must remain compound (Google + Systems role), NOT lock to exact_company
const googleSystemsPlan = parseJobSearchQuery('Google Systems', sampleDir);
assert.equal(googleSystemsPlan.intent, 'compound');
assert.deepEqual(googleSystemsPlan.companyNames, ['Google']);
assert.deepEqual(googleSystemsPlan.keywords, ['Systems']);

// Unsafe tickers & ambiguous common words must NOT lock to a single company
assert.equal(parseJobSearchQuery('c', sampleDir).intent, 'keyword');
assert.equal(parseJobSearchQuery('now', sampleDir).intent, 'keyword');
assert.equal(parseJobSearchQuery('box', sampleDir).intent, 'keyword');
assert.equal(parseJobSearchQuery('go', sampleDir).intent, 'keyword');
assert.equal(parseJobSearchQuery('quant', sampleDir).intent, 'keyword');

// 2. City recognition (English, abbreviation, Chinese)
const sfPlan = parseJobSearchQuery('san francisco', sampleDir);
assert.equal(sfPlan.intent, 'exact_city');
assert.equal(sfPlan.cityMatch?.canonical, 'san francisco');

const nycPlan = parseJobSearchQuery('nyc', sampleDir);
assert.equal(nycPlan.intent, 'exact_city');
assert.ok(nycPlan.cityMatch?.cities.includes('New York'));

const londonCnPlan = parseJobSearchQuery('伦敦', sampleDir);
assert.equal(londonCnPlan.intent, 'exact_city');
assert.deepEqual(londonCnPlan.cityMatch?.cities, ['London']);

// 3. Compound queries (company + role, multi-word company + role, role + company, city + role, company + city)
const amdSwe = parseJobSearchQuery('amd software engineer', sampleDir);
assert.equal(amdSwe.intent, 'compound');
assert.deepEqual(amdSwe.companyNames, ['AMD']);
assert.deepEqual(amdSwe.keywords, ['software', 'engineer']);

const gsIntern = parseJobSearchQuery('goldman sachs intern', sampleDir);
assert.equal(gsIntern.intent, 'compound');
assert.deepEqual(gsIntern.companyNames, ['Goldman Sachs']);
assert.deepEqual(gsIntern.keywords, ['intern']);

const roleThenCompany = parseJobSearchQuery('backend engineer stripe', sampleDir);
assert.equal(roleThenCompany.intent, 'compound');
assert.deepEqual(roleThenCompany.companyNames, ['Stripe']);
assert.deepEqual(roleThenCompany.keywords, ['backend', 'engineer']);

const cityRole = parseJobSearchQuery('san francisco quant', sampleDir);
assert.equal(cityRole.intent, 'compound');
assert.equal(cityRole.cityMatch?.canonical, 'san francisco');
assert.deepEqual(cityRole.keywords, ['quant']);

const companyCity = parseJobSearchQuery('google london', sampleDir);
assert.equal(companyCity.intent, 'compound');
assert.deepEqual(companyCity.companyNames, ['Google']);
assert.equal(companyCity.cityMatch?.canonical, 'london');
assert.deepEqual(companyCity.keywords, []);

// 4. Word-boundary & synonym regex rules
assert.equal(buildPostgresWordRegex('go'), '\\m(go|golang)\\M');
assert.equal(buildPostgresWordRegex('quant'), '\\mquant(itative|s)?\\M');
assert.equal(buildPostgresWordRegex('ai'), '\\mai\\M');
assert.equal(buildPostgresWordRegex('sde'), '\\m(sde|swe|software\\s+(development\\s+)?engineer)\\M');
assert.equal(buildPostgresWordRegex('backend'), null);

// 5. PostgREST query builder recording & safe quoting (including commas/parens)
function makeFakeQuery() {
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const q = {
    ops,
    in(col: string, vals: readonly string[]) { ops.push({ op: 'in', args: [col, [...vals]] }); return q; },
    or(expr: string) { ops.push({ op: 'or', args: [expr] }); return q; },
    ilike(col: string, pat: string) { ops.push({ op: 'ilike', args: [col, pat] }); return q; },
    filter(col: string, op: string, val: string) { ops.push({ op: 'filter', args: [col, op, val] }); return q; },
  };
  return q;
}

const qAmd = applyJobSearchPlanToQuery(makeFakeQuery(), amdPlan, { hasCityColumn: true });
assert.deepEqual(qAmd.ops, [{ op: 'in', args: ['company', ['AMD']] }]);

const qAmdSwe = applyJobSearchPlanToQuery(makeFakeQuery(), amdSwe, { hasCityColumn: true });
assert.deepEqual(qAmdSwe.ops, [
  { op: 'in', args: ['company', ['AMD']] },
  { op: 'ilike', args: ['title', '%software%'] },
  { op: 'ilike', args: ['title', '%engineer%'] },
]);

const qComma = applyJobSearchPlanToQuery(
  makeFakeQuery(),
  parseJobSearchQuery('wel,', sampleDir),
  { hasCityColumn: true },
);
assert.equal(qComma.ops[0]?.op, 'or');
assert.equal(qComma.ops[0]?.args[0], 'title.imatch."\\\\mwel\\\\M",company.imatch."\\\\mwel\\\\M"');

const qQuant = applyJobSearchPlanToQuery(
  makeFakeQuery(),
  parseJobSearchQuery('quant', sampleDir),
  { hasCityColumn: true },
);
assert.equal(qQuant.ops[0]?.op, 'or');
assert.ok(String(qQuant.ops[0]?.args[0]).includes('title.imatch."\\\\mquant(itative|s)?\\\\M"'));

// 6. Relevance ranking (exact company / prefix company > title phrase > noise, while sort=posted stays untouched)
const quantRows = [
  { id: 1, company: 'Turner & Townsend', title: 'Senior Cost Manager / Quantity Surveyor' },
  { id: 2, company: 'Millennium', title: 'Quantitative Researcher' },
  { id: 3, company: 'JPMorgan Chase', title: 'Quant Analytics Associate' },
];
const rankedQuant = rankJobSearchRows(quantRows, parseJobSearchQuery('quant', sampleDir), 'relevance');
assert.equal(rankedQuant[rankedQuant.length - 1]?.id, 1, 'Quantity Surveyor must rank last');
assert.notEqual(rankedQuant[0]?.id, 1);

const postedQuant = rankJobSearchRows(quantRows, parseJobSearchQuery('quant', sampleDir), 'posted');
assert.deepEqual(postedQuant.map((r) => r.id), [1, 2, 3], 'sort=posted must preserve exact DB order');

// 7. Suggestions output ordering (AMD exact first, Amdocs prefix second)
const amdSuggest = suggestFromDirectory('amd', sampleDir);
assert.equal(amdSuggest.companies[0]?.name, 'AMD');
assert.equal(amdSuggest.companies[0]?.matchType, 'exact');
assert.equal(amdSuggest.companies[1]?.name, 'Amdocs');
assert.equal(amdSuggest.companies[1]?.matchType, 'prefix');

const nvdaSuggest = suggestFromDirectory('nvda', sampleDir);
assert.equal(nvdaSuggest.companies[0]?.name, 'NVIDIA');
assert.equal(nvdaSuggest.companies[0]?.matchType, 'alias');

const sfSuggest = suggestFromDirectory('san fra', sampleDir);
assert.equal(sfSuggest.cities[0]?.label, 'San Francisco');

console.log('job search query & directory tests passed');
