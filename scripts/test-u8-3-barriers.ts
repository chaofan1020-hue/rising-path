/**
 * Unit tests for Stage U8-3:
 *  1. Official Non-US Government Wage Service (GB ONS / AU JSA / SG MOM / DE BA / CA Job Bank)
 *  2. Zero-AI Japan English-Friendly Signal (english_ok_no_jp / english_jd_no_jp_req / jp_required)
 *  3. DE / FR / SG / HK 2026 Statutory Visa Thresholds & Pathway Intelligence
 *  4. Expanded Multilingual job_function Classifier (zero regressions + new EN/DE/FR/NL/SE/ES/IT/PL/JP titles)
 *  5. Deterministic employment_kind Recovery from Title + Official JD Text
 */
import assert from 'node:assert/strict';
import {
  computePublishedVsGovP50Delta,
  extractIntlRegionCode,
  selectBestIntlGovWageRow,
  toIntlGovWageIntelligence,
  type IntlGovWageRow,
} from '@/lib/intl-gov-wage-service';
import {
  buildIntlVisaPathway,
  buildJobDetailIntelligence,
  evaluateVisaSalaryThreshold,
  extractJpEnglishSignal,
} from '@/lib/job-detail-intelligence';
import { classifyJobFunction } from '@/lib/job-function';
import { inferEmploymentKindFromText } from '@/lib/job-employment-kind';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// ------------------------------------------------------------------ 1. Non-US Official Gov Wages

test('extractIntlRegionCode parses Canadian provinces and German Bundesländer accurately', () => {
  assert.equal(extractIntlRegionCode('CA', 'Toronto, Ontario, Canada', 'Toronto'), 'ON');
  assert.equal(extractIntlRegionCode('CA', 'Vancouver, BC', null), 'BC');
  assert.equal(extractIntlRegionCode('CA', 'Montréal, QC, Canada', 'Montréal'), 'QC');
  assert.equal(extractIntlRegionCode('CA', 'Calgary, AB', null), 'AB');
  assert.equal(extractIntlRegionCode('DE', 'Munich, Germany', 'Munich'), 'BY');
  assert.equal(extractIntlRegionCode('DE', 'Frankfurt am Main, Hessen, Germany', 'Frankfurt'), 'HE');
  assert.equal(extractIntlRegionCode('DE', 'Berlin, Germany', 'Berlin'), 'BE');
  assert.equal(extractIntlRegionCode('DE', 'Walldorf, Baden-Württemberg, DE', null), 'BW');
  assert.equal(extractIntlRegionCode('DE', 'Düsseldorf, Nordrhein-Westfalen', null), 'NW');
  assert.equal(extractIntlRegionCode('GB', 'London, United Kingdom', 'London'), null);
});

test('selectBestIntlGovWageRow prefers regional narrow track -> national narrow -> function fallback', () => {
  const rows: IntlGovWageRow[] = [
    {
      country_code: 'DE',
      region_code: 'NAT',
      region_label: 'Germany',
      track_key: 'sde',
      occupation_code: '43414',
      occupation_title: 'Softwareentwicklung',
      currency: 'EUR',
      annual_p25: 60408,
      annual_p50: 75612,
      annual_p75: 92676,
      original_period: 'month',
      sample_size: 202128,
      data_year: '2025',
      agency_code: 'de_ba_entgeltatlas',
      source_name: 'Bundesagentur für Arbeit Entgeltatlas',
      source_url: 'https://web.arbeitsagentur.de/entgeltatlas/',
    },
    {
      country_code: 'DE',
      region_code: 'BY',
      region_label: 'Bayern',
      track_key: 'sde',
      occupation_code: '43414',
      occupation_title: 'Softwareentwicklung',
      currency: 'EUR',
      annual_p25: 66000,
      annual_p50: 82800,
      annual_p75: 96600,
      original_period: 'month',
      sample_size: 42000,
      data_year: '2025',
      agency_code: 'de_ba_entgeltatlas',
      source_name: 'Bundesagentur für Arbeit Entgeltatlas',
      source_url: 'https://web.arbeitsagentur.de/entgeltatlas/',
    },
    {
      country_code: 'DE',
      region_code: 'NAT',
      region_label: 'Germany',
      track_key: 'fn:engineering',
      occupation_code: '25104',
      occupation_title: 'Maschinenbau',
      currency: 'EUR',
      annual_p25: 68088,
      annual_p50: 85008,
      annual_p75: null,
      original_period: 'month',
      sample_size: 40481,
      data_year: '2025',
      agency_code: 'de_ba_entgeltatlas',
      source_name: 'Bundesagentur für Arbeit Entgeltatlas',
      source_url: 'https://web.arbeitsagentur.de/entgeltatlas/',
    },
  ];
  const map = new Map(rows.map((r) => [`${r.country_code}::${r.region_code}::${r.track_key}`, r]));

  const munichSde = selectBestIntlGovWageRow(map, { countryCode: 'DE', regionCode: 'BY', trackKeys: ['sde', 'fn:engineering'] });
  assert.equal(munichSde?.region_code, 'BY');
  assert.equal(munichSde?.annual_p50, 82800);

  const berlinSde = selectBestIntlGovWageRow(map, { countryCode: 'DE', regionCode: 'BE', trackKeys: ['sde', 'fn:engineering'] });
  assert.equal(berlinSde?.region_code, 'NAT');
  assert.equal(berlinSde?.annual_p50, 75612);

  const fnFallback = selectBestIntlGovWageRow(map, { countryCode: 'DE', regionCode: 'BE', trackKeys: ['unknown_track', 'fn:engineering'] });
  assert.equal(fnFallback?.track_key, 'fn:engineering');
  assert.equal(fnFallback?.annual_p75, null);

  assert.equal(selectBestIntlGovWageRow(map, { countryCode: 'US', regionCode: 'CA', trackKeys: ['sde'] }), null);
});

test('computePublishedVsGovP50Delta strictly guards against cross-currency comparison', () => {
  assert.equal(computePublishedVsGovP50Delta(90000, 'EUR', { annual_p50: 75000, currency: 'EUR' }), 20);
  assert.equal(computePublishedVsGovP50Delta(60000, 'EUR', { annual_p50: 75000, currency: 'EUR' }), -20);
  assert.equal(computePublishedVsGovP50Delta(90000, 'USD', { annual_p50: 75000, currency: 'EUR' }), null);
  assert.equal(computePublishedVsGovP50Delta(null, 'EUR', { annual_p50: 75000, currency: 'EUR' }), null);
});

// ------------------------------------------------------------------ 2. Japan English-Friendly Signal

test('extractJpEnglishSignal identifies explicit no-Japanese / English-speaking JP roles', () => {
  const s1 = extractJpEnglishSignal(
    'JP',
    'Senior Backend Engineer (Tokyo)',
    'Join our global engineering org in Tokyo. Our working language is English and no Japanese skills are required.',
  );
  assert.equal(s1?.status, 'english_ok_no_jp');
  assert.ok(s1?.evidenceQuote && /english|japanese/i.test(s1.evidenceQuote));

  const s2 = extractJpEnglishSignal(
    'JP',
    'ML Research Engineer',
    '日本語不要・英語環境で自動運転AIを開発します。Strong Python & PyTorch skills required.',
  );
  assert.equal(s2?.status, 'english_ok_no_jp');

  const s3 = extractJpEnglishSignal(
    'JP',
    'Software Engineer',
    'Requirements: Business-level English. Japanese is a plus (nice to have, not mandatory).',
  );
  assert.equal(s3?.status, 'english_ok_no_jp');
});

test('extractJpEnglishSignal identifies mandatory Japanese (JLPT N1/N2 or JP JD)', () => {
  const s1 = extractJpEnglishSignal(
    'JP',
    'Solutions Architect - Tokyo',
    'Requirements: 5+ years cloud architecture experience. Business-level Japanese (JLPT N1) and English required to work with enterprise clients.',
  );
  assert.equal(s1?.status, 'jp_required');
  assert.equal(s1?.jlptLevel, 'N1');

  const s2 = extractJpEnglishSignal(
    'JP',
    'バックエンドエンジニア',
    '自社SaaSプロダクトのバックエンド開発を担当いただきます。必須要件：GoまたはTypeScriptでの開発経験3年以上。ビジネスレベルの日本語力必須。チームで協力してプロダクトを成長させます。'.repeat(2),
  );
  assert.equal(s2?.status, 'jp_required');

  // Non-JP country returns null
  assert.equal(extractJpEnglishSignal('US', 'Software Engineer', 'No Japanese required'), null);
});

test('extractJpEnglishSignal honestly distinguishes English JD without Japanese req from explicit no-JP', () => {
  const s = extractJpEnglishSignal(
    'JP',
    'Staff Distributed Systems Engineer',
    'We are building next-generation cloud infrastructure in Tokyo. You will design fault-tolerant distributed storage systems in Rust and Go, mentor junior engineers, lead architecture reviews, and collaborate across Seattle, London, and Tokyo engineering hubs. Requirements: 7+ years of systems engineering experience.',
  );
  assert.equal(s?.status, 'english_jd_no_jp_req');
  assert.equal(s?.evidenceQuote, null);
});

// ------------------------------------------------------------------ 3. DE / FR / SG / HK 2026 Visa Thresholds & Pathways

test('evaluateVisaSalaryThreshold supports France 2026 Passeport Talent & Germany shortage flag', () => {
  const frBlue = evaluateVisaSalaryThreshold({
    countryCode: 'FR',
    published: { min: 65000, max: 72000, mid: 68500, currency: 'EUR', interval: 'year', annualMin: 65000, annualMax: 72000, annualMid: 68500 },
  });
  assert.equal(frBlue?.programKey, 'fr_blue_card');
  assert.equal(frBlue?.status, 'meets_standard');
  assert.equal(frBlue?.standardThreshold, 59373);
  assert.equal(frBlue?.graduateThreshold, 39582);

  const frGrad = evaluateVisaSalaryThreshold({
    countryCode: 'FR',
    published: { min: 42000, max: 46000, mid: 44000, currency: 'EUR', interval: 'year', annualMin: 42000, annualMax: 46000, annualMid: 44000 },
  });
  assert.equal(frGrad?.status, 'meets_graduate');

  const deStem = evaluateVisaSalaryThreshold({
    countryCode: 'DE',
    direction: 'sde',
    jobFunction: 'engineering',
    published: { min: 46000, max: 48000, mid: 47000, currency: 'EUR', interval: 'year', annualMin: 46000, annualMax: 48000, annualMid: 47000 },
  });
  assert.equal(deStem?.status, 'meets_graduate');
  assert.equal(deStem?.shortageOccupationEligible, true);
});

test('buildIntlVisaPathway produces accurate 2026 DE/FR/SG/HK pathways & HK language signal', () => {
  const deGov = toIntlGovWageIntelligence({
    country_code: 'DE',
    region_code: 'NAT',
    region_label: 'Germany',
    track_key: 'sde',
    occupation_code: '43414',
    occupation_title: 'Softwareentwicklung',
    currency: 'EUR',
    annual_p25: 60408,
    annual_p50: 75612,
    annual_p75: 92676,
    original_period: 'month',
    sample_size: 202128,
    data_year: '2025',
    agency_code: 'de_ba_entgeltatlas',
    source_name: 'Bundesagentur für Arbeit Entgeltatlas',
    source_url: 'https://web.arbeitsagentur.de/entgeltatlas/',
  });
  const dePath = buildIntlVisaPathway({ countryCode: 'DE', direction: 'sde', jobFunction: 'engineering', intlGovWage: deGov });
  assert.equal(dePath?.pathwayKey, 'de_blue_card');
  assert.equal(dePath?.shortageTrack, true);
  assert.equal(dePath?.govMedianStatus, 'meets_standard');

  const sgGov = toIntlGovWageIntelligence({
    country_code: 'SG',
    region_code: 'NAT',
    region_label: 'Singapore',
    track_key: 'sde',
    occupation_code: '25121',
    occupation_title: 'Software developer',
    currency: 'SGD',
    annual_p25: 71928,
    annual_p50: 93696,
    annual_p75: 133104,
    original_period: 'month',
    sample_size: null,
    data_year: '2025',
    agency_code: 'sg_mom_ows',
    source_name: 'Singapore MOM Occupational Wages',
    source_url: 'https://stats.mom.gov.sg/Pages/Occupational-Wages-Tables2025.aspx',
  });
  const sgPath = buildIntlVisaPathway({ countryCode: 'SG', direction: 'sde', jobFunction: 'engineering', intlGovWage: sgGov });
  assert.equal(sgPath?.pathwayKey, 'sg_ep_compass');
  assert.equal(sgPath?.standardThreshold, 5600);
  assert.equal(sgPath?.govMedianStatus, 'meets_standard');

  const sgFin = buildIntlVisaPathway({ countryCode: 'SG', direction: 'ibd_st', jobFunction: 'finance', intlGovWage: null });
  assert.equal(sgFin?.finservTrack, true);
  assert.equal(sgFin?.standardThreshold, 6200);

  const hkMandarin = buildIntlVisaPathway({
    countryCode: 'HK',
    description: 'Join our Hong Kong equities desk. Fluent English and Mandarin required; Cantonese is a plus for regional coverage across Asia Pacific.',
  });
  assert.equal(hkMandarin?.pathwayKey, 'hk_iang_ttps_gep');
  assert.equal(hkMandarin?.hkLangSignal, 'mandarin_ok');

  const hkCanto = buildIntlVisaPathway({
    countryCode: 'HK',
    description: 'Local client relationship manager in Central Hong Kong. Fluent Cantonese and English required to serve Hong Kong retail clients.',
  });
  assert.equal(hkCanto?.hkLangSignal, 'cantonese_req');

  // Integrated buildJobDetailIntelligence wires intlGovWage, jpEnglishSignal, intlVisaPathway
  const intel = buildJobDetailIntelligence({
    job: {
      title: 'Senior Software Engineer',
      company: 'SAP',
      country_code: 'DE',
      direction: 'sde',
      job_function: 'engineering',
      description: 'Build cloud services in Munich.',
    },
    companyRow: { quality_tier: 'S' },
    salaryBenchmark: null,
    linkCheck: null,
    companyMomentum: null,
    intlGovWage: deGov,
  });
  assert.equal(intel.intlGovWage?.occupationCode, '43414');
  assert.equal(intel.intlVisaPathway?.pathwayKey, 'de_blue_card');
});

// ------------------------------------------------------------------ 4. Expanded Multilingual job_function

test('classifyJobFunction rescues previously unknown high-frequency multilingual titles without regressions', () => {
  // High-frequency English gaps from prod audit
  assert.equal(classifyJobFunction('Technical Writer').jobFunction, 'engineering');
  assert.equal(classifyJobFunction('Security Specialist').jobFunction, 'engineering');
  assert.equal(classifyJobFunction('SAP S/4HANA Lead').jobFunction, 'engineering');
  assert.equal(classifyJobFunction('Senior Consultant').jobFunction, 'operations');
  assert.equal(classifyJobFunction('Implementation Consultant').jobFunction, 'operations');
  assert.equal(classifyJobFunction('Advisory Solution Consultant').jobFunction, 'sales');
  assert.equal(classifyJobFunction('Field Service Representative').jobFunction, 'sales');
  assert.equal(classifyJobFunction('Wealth Advisor').jobFunction, 'finance');
  assert.equal(classifyJobFunction('Senior Cost Manager').jobFunction, 'finance');
  assert.equal(classifyJobFunction('Financial Management Sr - E3').jobFunction, 'finance');
  assert.equal(classifyJobFunction('Subcontract Administration - E2').jobFunction, 'legal');
  assert.equal(classifyJobFunction('Senior People Business Partner').jobFunction, 'hr');
  assert.equal(classifyJobFunction('X-Ray Technologist').jobFunction, 'healthcare');
  assert.equal(classifyJobFunction('Mammography Technologist').jobFunction, 'healthcare');
  assert.equal(classifyJobFunction('Proofreader (Remote, Contract)').jobFunction, 'marketing');
  assert.equal(classifyJobFunction('Market Manager').jobFunction, 'marketing');
  assert.equal(classifyJobFunction('Wheel Repair Technician').jobFunction, 'trades');
  assert.equal(classifyJobFunction('Field Service Power Generation Technician').jobFunction, 'trades');
  assert.equal(classifyJobFunction('Senior Data Center Support Services Technician').jobFunction, 'trades');
  assert.equal(classifyJobFunction('Environmental Specialist').jobFunction, 'operations');
  assert.equal(classifyJobFunction('Multifunctional Manufacturing Supv - L3').jobFunction, 'operations');
  assert.equal(classifyJobFunction('Process Assistant').jobFunction, 'operations');

  // Multilingual European & Japanese gaps
  assert.equal(classifyJobFunction('Eerste Automonteur').jobFunction, 'trades'); // NL
  assert.equal(classifyJobFunction('Ausbildung: Fachlagerist (m/w/d) 2027').jobFunction, 'trades'); // DE
  assert.equal(classifyJobFunction('Ausbildung Kaufmann/-frau für Büromanagement (m/w/d)').jobFunction, 'admin'); // DE
  assert.equal(classifyJobFunction('Systemutvecklare Backend').jobFunction, 'engineering'); // SE
  assert.equal(classifyJobFunction('Programista Java').jobFunction, 'engineering'); // PL
  assert.equal(classifyJobFunction('Técnico de Mantenimiento').jobFunction, 'trades'); // ES
  assert.equal(classifyJobFunction('Responsable Logistique').jobFunction, 'operations'); // FR
  assert.equal(classifyJobFunction('プロセスアシスタント').jobFunction, 'operations'); // JP
  assert.equal(classifyJobFunction('法人営業マネージャー').jobFunction, 'sales'); // JP
  assert.equal(classifyJobFunction('プロダクトデザイナー').jobFunction, 'product_design'); // JP

  // Precision invariants preserved
  assert.equal(classifyJobFunction('Human Resource Manager - Benefits & Payroll').jobFunction, 'hr');
  assert.equal(classifyJobFunction('Product Marketing Manager').jobFunction, 'marketing');
  assert.equal(classifyJobFunction('Data Engineer').jobFunction, 'engineering');
  assert.equal(classifyJobFunction('Data Entry Clerk').jobFunction, 'admin');
});

// ------------------------------------------------------------------ 5. Deterministic employment_kind Recovery

test('inferEmploymentKindFromText recovers unknown employment kinds safely from title & JD', () => {
  assert.equal(inferEmploymentKindFromText('Werkstudent Softwareentwicklung (m/w/d)', null), '实习');
  assert.equal(inferEmploymentKindFromText('2027 Graduate Software Engineer', null), '校招');
  assert.equal(inferEmploymentKindFromText('Customer Advisor (Part-Time)', null), '兼职');
  assert.equal(inferEmploymentKindFromText('Senior Designer (12-Month Fixed-Term Contract)', null), '合同');
  assert.equal(inferEmploymentKindFromText('Account Manager', 'Employment Type: Full-time\nLocation: London'), '社招');
  assert.equal(inferEmploymentKindFromText('Ingénieur Cloud', 'Type de contrat : CDI\nLieu : Paris'), '社招');
  assert.equal(inferEmploymentKindFromText('Ingénieur Cloud', 'Type de contrat : CDD de 12 mois'), '合同');
  assert.equal(inferEmploymentKindFromText('Softwareentwickler', 'Unbefristeter Arbeitsvertrag in Vollzeit (40 Stunden/Woche).'), '社招');
  assert.equal(inferEmploymentKindFromText('バックエンド開発', '雇用形態：正社員（試用期間3ヶ月）'), '社招');
  assert.equal(inferEmploymentKindFromText('バックエンド開発', '雇用形態：契約社員'), '合同');

  // Guard: never guess when JD explicitly says "Full-time or Part-time" ambiguously
  assert.equal(inferEmploymentKindFromText('Store Team Member', 'We offer both full-time and part-time shifts.'), null);
  assert.equal(inferEmploymentKindFromText('Associate', 'Great culture and exciting team.'), null);
});

console.log(`test-u8-3-barriers: ${passed}/${passed} PASSED`);
