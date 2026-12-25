/**
 * Regression & unit tests for Stage U6-1:
 *  - Zero-AI perks extraction & anti-FP guards (DEI equity, private equity, no relocation)
 *  - Zero-AI spoken-language extraction (english_only, multilingual required/preferred, negated)
 *  - Upgraded salary extraction (between X and Y, European dot-thousands, multi-state window, CHF/JPY/TWD)
 *  - Native-v2 structurer full-text education fallback & facets preservation
 *  - Multi-currency salary benchmark percentiles & Tier-2 country/native-currency/fn fallback ranking
 *
 * Run:
 *   pnpm exec tsx scripts/test-u6-1-richness.ts
 */
import assert from 'node:assert/strict';

import {
  extractLanguagesFromDescription,
  extractPerksFromDescription,
} from '../src/lib/job-perks-languages';
import {
  extractSalaryFromDescription,
  extractWorkplaceFromDescription,
} from '../src/lib/job-text-extractor';
import {
  mergeNativeStructuredRequirements,
  structureJobNative,
} from '../src/lib/job-native-structurer';
import {
  computeSalaryPercentiles,
  selectBestSalaryBenchmark,
  type BenchmarkRow,
} from '../src/lib/salary-benchmark';

let checks = 0;
function check(name: string, condition: unknown, detail = ''): void {
  checks += 1;
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ''}`);
}

// 1. Perks extraction + anti-FP guards
const richPerksJd = [
  'What We Offer:',
  '- Competitive base salary plus RSUs and ESPP',
  '- Sign-on bonus and annual performance bonus',
  '- Relocation assistance package for international candidates',
  '- Comprehensive medical, dental, and vision coverage',
  '- 401(k) matching up to 6% and paid parental leave',
  '- $2,500 learning and development budget plus wellness stipend',
  '- Unlimited PTO and catered lunch in our offices',
].join('\n');
const perks = extractPerksFromDescription(richPerksJd, 12);
for (const expected of [
  'equity',
  'sign_on_bonus',
  'performance_bonus',
  'relocation',
  'retirement',
  'health_insurance',
  'parental_leave',
  'learning_stipend',
  'pto',
  'wellness',
  'free_meals',
] as const) {
  check(`perk_${expected}`, perks.includes(expected), JSON.stringify(perks));
}

// DEI / private equity / negated relocation must NOT false-positive
const fpPerksJd = [
  'We are committed to diversity, equity, and inclusion and pay equity across all teams.',
  'Our private equity and equity research practice advises institutional investors.',
  'Please note we do not offer relocation assistance or sign-on bonus for this role.',
].join('\n');
const fpPerks = extractPerksFromDescription(fpPerksJd, 12);
check('perk_no_dei_equity_fp', !fpPerks.includes('equity'), JSON.stringify(fpPerks));
check('perk_no_negated_relocation', !fpPerks.includes('relocation'), JSON.stringify(fpPerks));
check('perk_no_negated_signon', !fpPerks.includes('sign_on_bonus'), JSON.stringify(fpPerks));

// 2. Spoken language extraction + anti-FP guards
const berlinEngOnly = extractLanguagesFromDescription(
  'Our working language is English. German is not required for this role. Knowledge of French is a plus.',
);
check(
  'lang_english_only',
  berlinEngOnly.some((l) => l.code === 'en' && l.level === 'english_only'),
  JSON.stringify(berlinEngOnly),
);
check(
  'lang_negated_german_blocked',
  !berlinEngOnly.some((l) => l.code === 'de'),
  JSON.stringify(berlinEngOnly),
);
check(
  'lang_french_preferred',
  berlinEngOnly.some((l) => l.code === 'fr' && l.level === 'preferred'),
  JSON.stringify(berlinEngOnly),
);

const tokyoLang = extractLanguagesFromDescription(
  'ビジネスレベルの日本語 (JLPT N1) 必須。Fluent in English is preferred.',
);
check('lang_japanese_req', tokyoLang.some((l) => l.code === 'ja' && l.level === 'required'), JSON.stringify(tokyoLang));

const germanReq = extractLanguagesFromDescription(
  'Dein Profil: Verhandlungssichere Deutschkenntnisse (C1) und fließend Englisch.',
);
check('lang_german_req', germanReq.some((l) => l.code === 'de' && l.level === 'required'), JSON.stringify(germanReq));

const ingBe = extractLanguagesFromDescription('Fluent in French or Dutch, English is an asset.');
check('lang_fr_nl_req', ingBe.some((l) => l.code === 'fr' && l.level === 'required') && ingBe.some((l) => l.code === 'nl' && l.level === 'required'), JSON.stringify(ingBe));
check('lang_en_asset_pref', ingBe.some((l) => l.code === 'en' && l.level === 'preferred'), JSON.stringify(ingBe));

const progLangFp = extractLanguagesFromDescription(
  'Deep proficiency in Java, Python, and Go. Proficiency in Microsoft Office and Excel.',
);
check('lang_no_programming_fp', progLangFp.length === 0, JSON.stringify(progLangFp));

// 3. Upgraded salary extraction (real prod missed patterns)
const salGe = extractSalaryFromDescription(
  'The base pay range for this position is between $98,400.00 and $164,000.00. The Company pays competitively.',
);
check('sal_between_and', salGe?.parsed.annualMin === 98400 && salGe?.parsed.annualMax === 164000, JSON.stringify(salGe));

const salAlgolia = extractSalaryFromDescription('Base Salary Pay Range\n\n€108.000 - €135.000 EUR\n\nFLEXIBLE WORKPLACE');
check('sal_eu_dot_thousands', salAlgolia?.parsed.currency === 'EUR' && salAlgolia?.parsed.annualMin === 108000 && salAlgolia?.parsed.annualMax === 135000, JSON.stringify(salAlgolia));

const salOkta = extractSalaryFromDescription(
  'The base salary range for this role for candidates residing in California, Colorado, Connecticut, Hawaii, Illinois, Maryland, Massachusetts, Minnesota, New Jersey, New York, Vermont, and Washington is between:\n\n$148,000 — $203,000 USD\n\nThe Okta Experience',
);
check('sal_okta_multistate_window', salOkta?.parsed.annualMin === 148000 && salOkta?.parsed.annualMax === 203000, JSON.stringify(salOkta));

const salChaos = extractSalaryFromDescription('SALARY: $100,000 - $140,000\nEquity included.');
check('sal_label_colon', salChaos?.parsed.annualMin === 100000 && salChaos?.parsed.annualMax === 140000, JSON.stringify(salChaos));

const salChowbus = extractSalaryFromDescription('Monthly Stipend\n\nThe salary for this role is $50,000-$80,000 plus sales commission.');
check('sal_for_this_role', salChowbus?.parsed.annualMin === 50000 && salChowbus?.parsed.annualMax === 80000, JSON.stringify(salChowbus));

const salSingleAndVacation = extractSalaryFromDescription('Salary: $100,000 and 20 days of paid vacation.');
check('sal_and_no_vacation_poison', salSingleAndVacation?.parsed.annualMin === 100000 && salSingleAndVacation?.parsed.annualMax === 100000, JSON.stringify(salSingleAndVacation));

const salJpy = extractSalaryFromDescription('Annual salary: JPY 8,000,000 - 12,000,000 per year.');
check('sal_jpy_millions', salJpy?.parsed.currency === 'JPY' && salJpy?.parsed.annualMin === 8_000_000 && salJpy?.parsed.annualMax === 12_000_000, JSON.stringify(salJpy));

const salChf = extractSalaryFromDescription('Base salary: CHF 120,000 - 150,000');
check('sal_chf', salChf?.parsed.currency === 'CHF' && salChf?.parsed.annualMin === 120_000, JSON.stringify(salChf));

const salJpmFp = extractSalaryFromDescription('Manage commercial credit opportunities up to approximately $500,000 for banking clients.');
check('sal_no_credit_fp', salJpmFp === null, JSON.stringify(salJpmFp));

// 4. Workplace upgraded pattern
check(
  'wp_remote_adj_role',
  extractWorkplaceFromDescription('This Regional Associate Director is a remote leadership position.') === 'Remote',
);

// 5. Native-v2 structurer: full-text education fallback without MS Office / BA false positives
const msOfficeOnly = structureJobNative({
  company: 'Acme',
  description: [
    'About the Role',
    '- Build operational dashboards using MS Office and Excel',
    '- Partner with BA teams across Europe',
    '- Deliver quarterly operational reviews with stakeholders',
  ].join('\n'),
});
check('edu_no_ms_office_fp', !msOfficeOnly?.facets.education_level, JSON.stringify(msOfficeOnly?.facets));

const proseDegree = structureJobNative({
  company: 'Acme',
  description: [
    'Overview: We are hiring a robotics engineer in Zurich. Candidates must hold a Bachelor\'s degree in Mechanical Engineering or Computer Science.',
    'What We Offer:',
    '- Equity grant and relocation package',
    '- Our working language is English (no German required)',
  ].join('\n'),
});
check('edu_fulltext_bachelor', proseDegree?.facets.education_level === 'bachelor', JSON.stringify(proseDegree?.facets));
check('struct_perks_attached', proseDegree?.facets.perks?.includes('equity') && proseDegree?.facets.perks?.includes('relocation'), JSON.stringify(proseDegree?.facets));
check('struct_lang_attached', proseDegree?.facets.languages?.some((l) => l.code === 'en' && l.level === 'english_only'), JSON.stringify(proseDegree?.facets));

const mergedLlm = mergeNativeStructuredRequirements(
  { llm: { summary: 'Keep' }, sections: { responsibilities: ['Do X'] }, facets: { skills: ['Python'] } },
  proseDegree!,
);
const mergedFacets = mergedLlm.facets as Record<string, unknown>;
check('merge_fills_perks_and_langs', Array.isArray(mergedFacets.perks) && Array.isArray(mergedFacets.languages));

// 6. Salary benchmark multi-currency & Tier-2 native-currency / fn fallback ranking
const jpyBench = computeSalaryPercentiles(
  [
    { salary_annual_min: 7_000_000, salary_annual_max: 9_000_000, salary_currency: 'JPY', salary_period: 'year' },
    { salary_annual_min: 8_000_000, salary_annual_max: 10_000_000, salary_currency: 'JPY', salary_period: 'year' },
    { salary_annual_min: 10_000_000, salary_annual_max: 12_000_000, salary_currency: 'JPY', salary_period: 'year' },
  ],
  'Sony',
  'JP',
);
check('bench_jpy_tier1', jpyBench?.currency === 'JPY' && jpyBench.p50 === 9_000_000, JSON.stringify(jpyBench));

const tier2Rows: BenchmarkRow[] = [
  { direction: 'SDE', country_code: 'ANY', experience_band: 'mid', currency: 'USD', sample_size: 4000, p25: 120000, p50: 150000, p75: 185000 },
  { direction: 'fn:engineering', country_code: 'GB', experience_band: 'mid', currency: 'GBP', sample_size: 180, p25: 60000, p50: 75000, p75: 92000 },
  { direction: 'fn:engineering', country_code: 'GB', experience_band: 'mid', currency: 'USD', sample_size: 45, p25: 90000, p50: 110000, p75: 130000 },
];
const pickedUk = selectBestSalaryBenchmark(tier2Rows, {
  country: 'GB',
  desiredBand: 'mid',
  exactDirection: 'SDE',
});
check(
  'bench_tier2_prefers_country_native_fn_over_any_usd',
  pickedUk?.scope === 'country' && pickedUk.currency === 'GBP' && pickedUk.p50 === 75000,
  JSON.stringify(pickedUk),
);

console.log(`test-u6-1-richness: ${checks}/${checks} checks passed`);
