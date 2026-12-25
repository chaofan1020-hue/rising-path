import assert from 'node:assert/strict';
import {
  matchCompaniesToSponsorship,
  parseAuAccreditedNames,
  parseIeDeteRows,
  parseNzAewvRows,
} from '@/lib/company-sponsorship-matcher';
import {
  buildSponsorshipLookupIndex,
  lookupCompanySponsorship,
  lookupCompanySponsorshipAllCountries,
  qualifiesForLikelySponsor,
  toCompanySponsorshipHistory,
} from '@/lib/company-sponsorship-service';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';
import { inferEarlyCareerKindFromTitle, normalizeEmploymentKind } from '@/lib/job-employment-kind';
import { classifyJobFunction } from '@/lib/job-function';

let checks = 0;
function ok(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  checks++;
}
function eq<T>(a: T, b: T, msg: string) {
  assert.equal(a, b, msg);
  checks++;
}

// 1. Official IE DETE / AU Home Affairs / NZ INZ matching & country-scoping
{
  const ieMap = parseIeDeteRows([
    { name: 'IQVIA RDS IRELAND LTD', year: '2025', permits: 14 },
    { name: 'IQVIA RDS IRELAND LTD', year: '2026', permits: 9 },
    { name: '3M Healthcare EMEA Export Limited', year: '2025', permits: 5 },
    { name: 'Stripe Payments Europe Limited', year: '2026', permits: 42 },
  ]);
  const auMap = parseAuAccreditedNames([
    'BMW Australia Ltd.',
    'ZURICH FINANCIAL SERVICES AUSTRALIA LIMITED',
    'Atlassian Pty Ltd',
  ]);
  const nzMap = parseNzAewvRows([
    { name: 'ATLAS COPCO( N.Z.) LIMITED', rating: 'High Volume employer accreditation' },
    { name: 'Xero (NZ) Limited', rating: 'Standard employer accreditation' },
  ]);

  const companies = [
    { id: 101, name: 'IQVIA' },
    { id: 102, name: 'Atlassian' },
    { id: 103, name: 'Atlas Copco' },
    { id: 104, name: 'BMW' },
    { id: 105, name: 'Xero' },
  ];

  const matched = matchCompaniesToSponsorship(companies, new Map(), new Map(), {}, { ieMap, auMap, nzMap });
  const byKey = new Map(matched.map((r) => [`${r.company_id}:${r.country_code}`, r]));

  const iqviaIe = byKey.get('101:IE');
  ok(iqviaIe, 'IQVIA matches IE DETE');
  eq(iqviaIe!.program, 'ie_dete_permit', 'IQVIA IE program');
  eq(iqviaIe!.filings_3yr, 23, 'IQVIA IE sums 2025 + 2026 permits');
  assert.deepEqual(iqviaIe!.fiscal_years, ['2025', '2026']);
  checks++;

  const atlassianAu = byKey.get('102:AU');
  ok(atlassianAu, 'Atlassian matches AU Accredited');
  eq(atlassianAu!.program, 'au_accredited_sponsor', 'Atlassian AU program');

  const bmwAu = byKey.get('104:AU');
  ok(bmwAu, 'BMW Australia matches BMW');

  const atlasNz = byKey.get('103:NZ');
  ok(atlasNz, 'Atlas Copco NZ matches Atlas Copco');
  eq(atlasNz!.program, 'nz_aewv_accredited', 'Atlas Copco NZ program');
  ok(/High Volume/i.test(atlasNz!.license_rating ?? ''), 'preserves High Volume rating');

  const xeroNz = byKey.get('105:NZ');
  ok(xeroNz, 'Xero NZ matches Xero');

  // Strict country scoping & service integration
  const idx = buildSponsorshipLookupIndex(
    matched.map((r) => ({ ...r, company_name: companies.find((c) => c.id === r.company_id)?.name })),
  );
  ok(lookupCompanySponsorship(idx, 101, 'IQVIA', 'IE'), 'IE lookup hits IE');
  eq(lookupCompanySponsorship(idx, 101, 'IQVIA', 'US'), null, 'IE record never leaks onto US');
  eq(lookupCompanySponsorship(idx, 102, 'Atlassian', 'GB'), null, 'AU record never leaks onto GB');
  ok(qualifiesForLikelySponsor(lookupCompanySponsorship(idx, 101, 'IQVIA', 'IE')), 'IE qualifies');
  ok(qualifiesForLikelySponsor(lookupCompanySponsorship(idx, 102, 'Atlassian', 'AU')), 'AU qualifies');
  ok(qualifiesForLikelySponsor(lookupCompanySponsorship(idx, 103, 'Atlas Copco', 'NZ')), 'NZ qualifies');

  const histAu = toCompanySponsorshipHistory(lookupCompanySponsorship(idx, 102, 'Atlassian', 'AU'));
  ok(histAu && histAu.program === 'au_accredited_sponsor' && histAu.similarRolesLastThreeYears >= 1, 'AU history');
  const allIe = lookupCompanySponsorshipAllCountries(idx, 101, 'IQVIA');
  eq(allIe.length, 1, 'lookupCompanySponsorshipAllCountries includes IE');
  eq(allIe[0].country_code, 'IE', 'all-countries IE code');
}

// 2. EU / APAC multilingual visa sponsorship parser
const visaCases: Array<[string, string, 'yes' | 'no' | 'unknown']> = [
  ['de-blue-card-yes', 'Wir bieten volle Visumsunterstützung und Hilfe bei der Blauen Karte EU für internationale Entwickler.', 'yes'],
  ['de-reloc-visa-yes', 'Unterstützung beim Visumsantrag und Relocation-Paket für Bewerber außerhalb der EU.', 'yes'],
  ['de-no-visa', 'Leider können wir für diese Stelle keine Visumsunterstützung anbieten.', 'no'],
  ['fr-passeport-talent-yes', 'Nous proposons un accompagnement complet pour le Passeport Talent et les démarches de visa.', 'yes'],
  ['fr-no-visa', 'Ce poste ne propose pas de visa de travail pour les candidats hors UE.', 'no'],
  ['jp-visa-yes', '海外からの応募歓迎！就労ビザ取得のサポートあり、リロケーション支援も充実しています。', 'yes'],
  ['jp-visa-no', 'ビザサポート不可。日本での就労資格をお持ちの方限定です。', 'no'],
  ['sg-ep-yes', 'We provide Employment Pass sponsorship for strong international software engineers relocating to Singapore.', 'yes'],
  ['sg-citizen-only', 'Due to regulatory requirements, this role is open to Singapore Citizens and Permanent Residents only.', 'no'],
  ['au-482-yes', 'Subclass 482 visa sponsorship is available for eligible senior engineers in Sydney.', 'yes'],
  ['au-working-rights-no', 'Candidates must hold full and unrestricted working rights in Australia with no sponsorship available.', 'no'],
  ['nz-aewv-yes', 'We are an accredited sponsor able to sponsor AEWV visas for experienced clinicians.', 'yes'],
  ['ie-csep-yes', 'We offer Critical Skills Employment Permit sponsorship for Dublin-based roles.', 'yes'],
  ['ie-stamp4-no', 'Applicants must hold a valid Stamp 4 without requiring sponsorship.', 'no'],
  ['neutral-mention', 'You will collaborate across our offices in Berlin, Paris, Tokyo, and Sydney.', 'unknown'],
];
for (const [label, text, expected] of visaCases) {
  const res = parseSponsorshipFromText(text);
  eq(res.state, expected, `visa[${label}] got ${res.state} (${res.reason}: ${res.quote})`);
}

// 3. Multilingual early-career title promotion & raw mapping
eq(normalizeEmploymentKind('Werkstudent'), '实习', 'raw Werkstudent');
eq(normalizeEmploymentKind('Alternance'), '实习', 'raw Alternance');
eq(normalizeEmploymentKind('新卒'), '校招', 'raw 新卒');

const earlyCases: Array<[string, '实习' | '校招' | null]> = [
  ['Werkstudent Software Engineering (m/w/d)', '实习'],
  ['Pflichtpraktikum Data Analytics (w/m/d)', '实习'],
  ['Ausbildung Mechatroniker/-in (m/w/d) in 2027', '实习'],
  ['Stage Ingénieur IA H/F - 6 mois', '实习'],
  ['Alternance - Data Analyst (H/F)', '实习'],
  ['Apprentissage Développeur Full Stack', '实习'],
  ['Summer Analyst - Investment Banking 2027', '实习'],
  ['ソフトウェアエンジニア サマーインターン', '实习'],
  ['2027 Graduate Software Engineer', '校招'],
  ['New Grad Backend Engineer - Dublin', '校招'],
  ['Early Career Rotational Analyst', '校招'],
  ['【27卒・新卒】バックエンドエンジニア', '校招'],
  // Anti-FP guards
  ['Stage Manager - Live Production', null],
  ['Senior Account Executive (Early-Stage Startups)', null],
  ['Director of Internships & Campus Recruiting', null],
  ['Senior Graduate School Admissions Advisor', null],
  ['Internal Audit Manager', null],
  ['Senior Software Engineer', null],
];
for (const [title, expected] of earlyCases) {
  eq(inferEarlyCareerKindFromTitle(title), expected, `early[${title}]`);
}

// 4. Upgraded job_function classifier (stem-bug fixes + high-volume unknown rescues)
const fnCases: Array<[string, string]> = [
  ['Phlebotomist', 'healthcare'],
  ['Pharmacy Technician', 'healthcare'],
  ['CT Technologist', 'healthcare'],
  ['Radiologic Technologist', 'healthcare'],
  ['Augenoptikermeister (m/w/d)', 'healthcare'],
  ['Health Information Specialist I', 'healthcare'],
  ['Direct Support Professional (DSP)', 'healthcare'],
  ['Maintenance Supervisor', 'trades'],
  ['Warehouse Operator', 'trades'],
  ['Quality Technician', 'trades'],
  ['Brake and Tire Technician', 'trades'],
  ['Contrôleur Technique Automobile', 'trades'],
  ['Ausbildung Mechatroniker/-in (m/w/d) in 2027', 'trades'],
  ['Lkw Fahrer – Nahverkehr (m/w/d)', 'trades'],
  ['Roadway Engineers and Designers', 'engineering'],
  ['US-Technical Specialist', 'engineering'],
  ['SAP Consultant', 'engineering'],
  ['Underwriter II', 'finance'],
  ['Senior Actuary', 'finance'],
  ['Investment Advisor', 'finance'],
  ['Licensed Private Client Banker', 'finance'],
  ['Litigation Assistant', 'legal'],
  ['Client Associate', 'sales'],
  ['Associé des ventes', 'sales'],
  ['Brand Ambassador', 'marketing'],
  ['Community Manager', 'marketing'],
  ['Quality Manager', 'operations'],
  ['Property Manager', 'operations'],
  ['Construction Manager', 'operations'],
  ['Service Manager', 'operations'],
  ['Deployment Strategist', 'operations'],
  ['Management Consultant', 'operations'],
  ['Child Development Specialist', 'education'],
  ['Customer Care Representative', 'admin'],
];
for (const [title, expected] of fnCases) {
  eq(classifyJobFunction(title).jobFunction, expected, `job_function[${title}]`);
}

console.log(`test-u6-3-richness: ALL ${checks} checks passed`);
