/**
 * Stage U7-2 unit tests:
 *  1. Full-DB faceted filter contract (`skill`, `perk`, `lang`, `cohort`, aliases, 400 validation, cache keys)
 *  2. Bilingual EN/ZH role abbreviation synonyms + unspaced CJK compound splitting + title-only guard + relevance ranking
 *  3. Similar-jobs multi-signal ranker (skill overlap, seniority/level compatibility & intern-vs-senior penalty, diversity cap)
 *
 *   pnpm exec tsx scripts/test-u7-2-filters-search-similar.ts
 */
import assert from 'node:assert/strict';

import {
  COHORT_FILTER_VALUES,
  LANGUAGE_FILTER_VALUES,
  PERK_VALUES,
  inspectJobFilterParams,
  normalizeSkillFilterValue,
  parseJobFilters,
  serializeJobFilters,
  toFilterDescriptors,
} from '../src/lib/job-filter-params';
import { buildJobsListCacheKey } from '../src/lib/jobs-list-cache';
import {
  buildSearchDirectoryFromEntries,
  suggestFromDirectory,
} from '../src/lib/job-search-directory';
import {
  applyJobSearchPlanToQuery,
  buildPostgresWordRegex,
  isTitleOnlySynonym,
  parseJobSearchQuery,
  rankJobSearchRows,
} from '../src/lib/job-smart-search';
import {
  inferSeniorityTier,
  rankSimilarJobCandidates,
  scoreSimilarCandidate,
  type SimilarJobSignalInput,
} from '../src/lib/job-similar-ranker';

/* ================================================= 1. Faceted Filter Contract */

// Skill normalization & safe alias expansion
assert.equal(normalizeSkillFilterValue('Python'), 'python');
assert.equal(normalizeSkillFilterValue('  Golang '), 'go');
assert.equal(normalizeSkillFilterValue('k8s'), 'kubernetes');
assert.equal(normalizeSkillFilterValue('TS'), 'typescript');
assert.equal(normalizeSkillFilterValue('C++'), 'c++');
assert.equal(normalizeSkillFilterValue('C#'), 'c#');
assert.equal(normalizeSkillFilterValue('CI/CD'), 'ci/cd');
assert.equal(normalizeSkillFilterValue('PowerBI'), 'power bi');
assert.equal(normalizeSkillFilterValue('ML'), 'machine learning');
assert.equal(normalizeSkillFilterValue('NodeJS'), 'node.js');
assert.equal(normalizeSkillFilterValue('全部'), null);
assert.equal(normalizeSkillFilterValue('python);DROP TABLE'), null);
assert.equal(normalizeSkillFilterValue('a'.repeat(49)), null);

// Valid multi-select parsing for skill, perk, lang, cohort (URL-encoded C++ -> C%2B%2B)
const ok = inspectJobFilterParams(
  new URLSearchParams('skill=Python,k8s,C%2B%2B&perk=equity,relocation&lang=english_only,zh&cohort=summer_2027,coop'),
);
assert.deepEqual(ok.invalid, []);
assert.deepEqual(ok.filters.skills, ['python', 'kubernetes', 'c++']);
assert.deepEqual(ok.filters.perks, ['equity', 'relocation']);
assert.deepEqual(ok.filters.languages, ['english_only', 'zh']);
assert.deepEqual(ok.filters.cohorts, ['summer_2027', 'coop']);

// Serialization round-trip
const ser = serializeJobFilters(ok.filters);
assert.equal(ser.get('skill'), 'python,kubernetes,c++');
assert.equal(ser.get('perk'), 'equity,relocation');
assert.equal(ser.get('lang'), 'english_only,zh');
assert.equal(ser.get('cohort'), 'summer_2027,coop');

// SQL descriptors use overlaps (OR) for skill/lang/cohort and contains (AND) for perk
const descs = toFilterDescriptors(ok.filters);
assert.ok(descs.some((d) => d.op === 'overlaps' && d.column === 'skill_tags' && d.values.includes('python')));
assert.ok(descs.some((d) => d.op === 'contains' && d.column === 'perk_tags' && d.values.includes('equity')));
assert.ok(descs.some((d) => d.op === 'overlaps' && d.column === 'language_tags' && d.values.includes('english_only')));
assert.ok(descs.some((d) => d.op === 'overlaps' && d.column === 'cohort_tags' && d.values.includes('summer_2027')));

// Invalid values rejected cleanly with structured errors
for (const [qs, param] of [
  ['skill=foo;bar', 'skill'],
  ['perk=free_lamborghini', 'perk'],
  ['lang=klingon', 'lang'],
  ['cohort=summer_1999', 'cohort'],
] as const) {
  const res = inspectJobFilterParams(new URLSearchParams(qs));
  assert.equal(res.invalid.length, 1, `expected invalid for ${qs}`);
  assert.equal(res.invalid[0]?.param, param);
}

// Cache key normalization is order- and case-insensitive across repeated or comma forms
assert.equal(
  buildJobsListCacheKey(new URLSearchParams('skill=Python&skill=SQL&perk=relocation,equity&lang=zh,english_only&cohort=coop,summer_2027')),
  buildJobsListCacheKey(new URLSearchParams('skill=sql,python&perk=equity&perk=relocation&lang=english_only&lang=zh&cohort=summer_2027&cohort=coop')),
);
assert.notEqual(
  buildJobsListCacheKey(new URLSearchParams('skill=python')),
  buildJobsListCacheKey(new URLSearchParams('skill=java')),
);
assert.equal(PERK_VALUES.length, 11);
assert.ok(LANGUAGE_FILTER_VALUES.includes('english_only'));
assert.ok(COHORT_FILTER_VALUES.includes('summer_2027'));

// Duplicate/over-cap skill cap at 10
const manySkills = parseJobFilters(new URLSearchParams('skill=a,b,c,d,e,f,g,h,i,j,k,l'));
assert.equal(manySkills.skills.length, 10);

/* ================================================= 2. Bilingual Search Synonyms */

const dir = buildSearchDirectoryFromEntries([
  { name: 'Google', jobCount: 4000, logoUrl: null, ticker: null },
  { name: 'Goldman Sachs', jobCount: 2400, logoUrl: null, ticker: 'GS' },
  { name: 'Stripe', jobCount: 450, logoUrl: null, ticker: null },
  { name: 'HSBC', jobCount: 1400, logoUrl: null, ticker: null },
  { name: 'DBS Bank', jobCount: 1450, logoUrl: null, ticker: null },
]);

// English abbreviations expand cleanly & stay title-only where appropriate
assert.ok(buildPostgresWordRegex('mle')?.includes('machine\\s+learning\\s+engineer'));
assert.ok(buildPostgresWordRegex('sde')?.includes('software\\s+(development\\s+)?engineer'));
assert.ok(buildPostgresWordRegex('ibd')?.includes('investment\\s+banking'));
assert.ok(buildPostgresWordRegex('sre')?.includes('site\\s+reliability'));
assert.ok(buildPostgresWordRegex('ds')?.includes('data\\s+scien(tist|ce)'));
assert.ok(buildPostgresWordRegex('da')?.includes('data\\s+analy(st|tics)'));
assert.ok(buildPostgresWordRegex('de')?.includes('data\\s+engineer'));
assert.equal(isTitleOnlySynonym('de'), true);
assert.equal(isTitleOnlySynonym('pe'), true);
assert.equal(isTitleOnlySynonym('后端'), true);

// Chinese single-term role synonyms
assert.ok(buildPostgresWordRegex('后端')?.includes('back[- ]?end'));
assert.ok(buildPostgresWordRegex('大模型')?.includes('large\\s+language\\s+model'));
assert.ok(buildPostgresWordRegex('投行')?.includes('investment\\s+banking'));
assert.ok(buildPostgresWordRegex('暑期实习')?.includes('summer\\s+intern'));
assert.ok(buildPostgresWordRegex('数分')?.includes('data\\s+analy'));

// Unspaced CJK compound queries split company/city + role(s)
const googleBe = parseJobSearchQuery('谷歌后端', dir);
assert.equal(googleBe.intent, 'compound');
assert.deepEqual(googleBe.companyNames, ['Google']);
assert.deepEqual(googleBe.keywords, ['后端']);

const gsQuant = parseJobSearchQuery('高盛量化', dir);
assert.equal(gsQuant.intent, 'compound');
assert.deepEqual(gsQuant.companyNames, ['Goldman Sachs']);
assert.deepEqual(gsQuant.keywords, ['量化']);

const londonDa = parseJobSearchQuery('伦敦数据分析', dir);
assert.equal(londonDa.intent, 'compound');
assert.equal(londonDa.cityMatch?.canonical, 'london');
assert.deepEqual(londonDa.keywords, ['数据分析']);

const nycIbIntern = parseJobSearchQuery('纽约投行实习', dir);
assert.equal(nycIbIntern.intent, 'compound');
assert.equal(nycIbIntern.cityMatch?.canonical, 'new york');
assert.deepEqual(nycIbIntern.keywords, ['投行', '实习']);

// PostgREST generation uses title-only imatch for Chinese synonyms & abbreviations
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

const qMle = applyJobSearchPlanToQuery(makeFakeQuery(), parseJobSearchQuery('mle', dir), { hasCityColumn: true });
assert.equal(qMle.ops[0]?.op, 'or');
assert.ok(String(qMle.ops[0]?.args[0]).startsWith('title.imatch.'));
assert.ok(!String(qMle.ops[0]?.args[0]).includes('company.imatch'), 'titleOnly synonym must not scan company');

const qGoogleBe = applyJobSearchPlanToQuery(makeFakeQuery(), googleBe, { hasCityColumn: true });
assert.equal(qGoogleBe.ops[0]?.op, 'in');
assert.deepEqual(qGoogleBe.ops[0]?.args, ['company', ['Google']]);
assert.equal(qGoogleBe.ops[1]?.op, 'filter');
assert.equal(qGoogleBe.ops[1]?.args[0], 'title');

// Relevance ranking understands EN abbreviations & ZH terms
const mleRanked = rankJobSearchRows(
  [
    { id: 1, company: 'Acme', title: 'Technical Writer' },
    { id: 2, company: 'OpenAI', title: 'Machine Learning Engineer, Post-Training' },
  ],
  parseJobSearchQuery('大模型', dir),
  'relevance',
);
assert.equal(mleRanked.length, 2);

const ibRanked = rankJobSearchRows(
  [
    { id: 1, company: 'Acme', title: 'Operations Coordinator' },
    { id: 2, company: 'Goldman Sachs', title: 'Investment Banking Analyst' },
  ],
  parseJobSearchQuery('投行', dir),
  'relevance',
);
assert.equal(ibRanked[0]?.id, 2, 'Investment Banking Analyst must outrank unrelated row for 投行');

// Target-market city & role suggestions
const taipeiSuggest = suggestFromDirectory('台北', dir);
assert.equal(taipeiSuggest.cities[0]?.label, 'Taipei');
const dbsPlan = parseJobSearchQuery('星展', dir);
assert.equal(dbsPlan.intent, 'exact_company');
assert.deepEqual(dbsPlan.companyNames, ['DBS Bank']);

/* ================================================= 3. Similar-Jobs Ranker */

// Seniority tier inference
assert.equal(inferSeniorityTier({ id: 1, title: 'Software Engineering Intern', employment_kind: '实习' }), 0);
assert.equal(inferSeniorityTier({ id: 2, title: 'New Grad Software Engineer', employment_kind: '校招' }), 1);
assert.equal(inferSeniorityTier({ id: 3, title: 'Software Engineer II', experience_min_years: 3 }), 2);
assert.equal(inferSeniorityTier({ id: 4, title: 'Senior Backend Engineer', experience_min_years: 6 }), 3);
assert.equal(inferSeniorityTier({ id: 5, title: 'Staff Machine Learning Engineer', experience_min_years: 9 }), 4);
assert.equal(inferSeniorityTier({ id: 6, title: 'VP of Engineering' }), 4);

const internSeed: SimilarJobSignalInput = {
  id: 100,
  title: 'Machine Learning Engineer Intern - Summer 2027',
  company: 'Stripe',
  direction: 'ML/AI',
  direction_code: 'ml_ai',
  job_function: 'data',
  region: 'San Francisco, CA, United States',
  city: 'San Francisco',
  country_code: 'US',
  employment_kind: '实习',
  requirements_structured: { facets: { skills: ['Python', 'PyTorch', 'SQL', 'LLM'] } },
};

const candidates: SimilarJobSignalInput[] = [
  // Candidate 1: Director with 0 shared skills -> heavy seniority mismatch penalty
  {
    id: 201,
    title: 'Director of Machine Learning Platform',
    company: 'BigCorp',
    direction: 'ML/AI',
    direction_code: 'ml_ai',
    job_function: 'data',
    city: 'San Francisco',
    country_code: 'US',
    employment_kind: '社招',
    experience_min_years: 10,
    requirements_structured: { facets: { skills: ['Java', 'Kubernetes'] } },
  },
  // Candidate 2: Intern with 3 shared skills in same track & city -> MUST rank #1!
  {
    id: 202,
    title: 'AI / Machine Learning Intern',
    company: 'Databricks',
    direction: 'ML/AI',
    direction_code: 'ml_ai',
    job_function: 'data',
    city: 'San Francisco',
    country_code: 'US',
    employment_kind: '实习',
    requirements_structured: { facets: { skills: ['Python', 'PyTorch', 'LLM', 'CUDA'] } },
  },
  // Candidate 3: New Grad (adjacent tier) with 2 shared skills
  {
    id: 203,
    title: 'New Grad ML Engineer',
    company: 'Anthropic',
    direction: 'ML/AI',
    direction_code: 'ml_ai',
    job_function: 'data',
    city: 'New York',
    country_code: 'US',
    employment_kind: '校招',
    experience_min_years: 0,
    requirements_structured: { facets: { skills: ['Python', 'PyTorch'] } },
  },
  // Candidate 4, 5, 6: Same employer flooding test (3 roles at Acme) -> capped at 2!
  {
    id: 204,
    title: 'ML Research Intern A',
    company: 'Acme AI',
    direction_code: 'ml_ai',
    country_code: 'US',
    employment_kind: '实习',
    requirements_structured: { facets: { skills: ['Python', 'SQL'] } },
  },
  {
    id: 205,
    title: 'ML Research Intern B',
    company: 'Acme AI',
    direction_code: 'ml_ai',
    country_code: 'US',
    employment_kind: '实习',
    requirements_structured: { facets: { skills: ['Python', 'SQL'] } },
  },
  {
    id: 206,
    title: 'ML Research Intern C',
    company: 'Acme AI',
    direction_code: 'ml_ai',
    country_code: 'US',
    employment_kind: '实习',
    requirements_structured: { facets: { skills: ['Python', 'SQL'] } },
  },
  // Candidate 7: Another peer company
  {
    id: 207,
    title: 'Data Science Intern',
    company: 'Snowflake',
    direction_code: 'data',
    job_function: 'data',
    country_code: 'US',
    employment_kind: '实习',
    requirements_structured: { facets: { skills: ['Python', 'SQL'] } },
  },
];

const ranked = rankSimilarJobCandidates(internSeed, candidates, 5, 2);
assert.equal(ranked.length, 5);
assert.equal(ranked[0]?.row.id, 202, 'Intern with 3 shared skills in same city must rank #1');
assert.equal(ranked[0]?.reason, 'skill_match');
assert.deepEqual(ranked[0]?.sharedSkills, ['Python', 'PyTorch', 'LLM']);
assert.equal(ranked[0]?.levelMatch, true);

// Director (201) must rank below intern/new-grad peers
const directorIdx = ranked.findIndex((r) => r.row.id === 201);
const newGradIdx = ranked.findIndex((r) => r.row.id === 203);
assert.ok(newGradIdx >= 0 && (directorIdx === -1 || newGradIdx < directorIdx), 'New Grad must outrank Director for an Intern seed');

// Diversity cap: Acme AI appears at most 2 times in top 5
const acmeCount = ranked.filter((r) => r.row.company === 'Acme AI').length;
assert.ok(acmeCount <= 2, `expected <= 2 Acme AI roles, got ${acmeCount}`);

// Score sanity: exact level match without skills gives `level_match` reason
const levelOnly = scoreSimilarCandidate(
  { id: 1, title: 'Senior Product Manager', direction_code: 'pm', country_code: 'US', experience_min_years: 6 },
  { id: 2, title: 'Senior Product Manager, Payments', company: 'Adyen', direction_code: 'pm', country_code: 'US', experience_min_years: 5 },
);
assert.equal(levelOnly.levelMatch, true);
assert.equal(levelOnly.reason, 'level_match');

console.log('Stage U7-2 filter/search/similar unit tests passed (all assertions OK)');
