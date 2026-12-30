import assert from 'node:assert/strict';
import {
  classifyJobSpecialty,
  expandDomainsToTracks,
  extractTitleParts,
  FINANCE_SPECIALTY_TRACKS,
  OTHER_SPECIALTY_TRACKS,
  SPECIALTY_TRACK_VALUES,
  TECH_SPECIALTY_TRACKS,
  TRACK_POPULAR_SKILLS,
} from '../src/lib/job-specialty';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// 1. Catalog completeness
check('catalog has 14 tech + 9 finance + 6 other = 29 tracks', () => {
  assert.equal(TECH_SPECIALTY_TRACKS.length, 14);
  assert.equal(FINANCE_SPECIALTY_TRACKS.length, 9);
  assert.equal(OTHER_SPECIALTY_TRACKS.length, 6);
  assert.equal(SPECIALTY_TRACK_VALUES.length, 29);
  for (const track of SPECIALTY_TRACK_VALUES) {
    assert.ok(TRACK_POPULAR_SKILLS[track]?.length >= 4, `popular skills missing for ${track}`);
  }
});

// 2. Title splitter unwraps rank/cohort prefixes and isolates department suffixes
check('extractTitleParts handles rank/cohort prefixes & department suffixes', () => {
  assert.equal(extractTitleParts('Vice President; Software Engineer').coreTitle, 'Software Engineer');
  assert.equal(extractTitleParts('VP – Markets Trading (Securitized Products)').coreTitle, 'Markets Trading (Securitized Products)');
  assert.equal(extractTitleParts('Stage 2027 - Data Scientist F/H').coreTitle, 'Data Scientist F/H');
  assert.equal(
    extractTitleParts('Management Accounting Analyst - AI & Data Division General Management Office (AIGMO)').coreTitle,
    'Management Accounting Analyst',
  );
  assert.equal(
    extractTitleParts('2028 Global Investment Banking Summer Analyst Program – Calgary').coreTitle,
    '2028 Global Investment Banking Summer Analyst Program',
  );
  assert.equal(extractTitleParts('Associate: Global Research, Commodity Analyst').coreTitle, 'Global Research, Commodity Analyst');
});

// 3. Real-world production NOISE rejections (must NOT enter Tech or Finance!)
const NO_TECH_OR_FINANCE_CASES: Array<[string, string[]]> = [
  ['Senior Engineer- STP', []],
  ['M&E Engineer', []],
  ['Lead Customer Quality Engineer', []],
  ['Director Analyst - Semiconductor Foundry and Advanced Packaging', []],
  ['Senior CAD Drafter – Lunar Permanence', []],
  ['Structural Analyst III', []],
  ['Fluid System Engineer II', []],
  ['Engineer – Fluid Systems II', []],
  ['Testing and Commissioning Engineer Intern', []],
  ['Field Service Engineer Apprentice', []],
  ['GTO Manufacturing Engineering Co-op, Summer 2027', []],
  ['Process Engineering Intern', []],
  ['Associate, Application Support', []],
  ['Workday Associate Analyst, Data Integrity', []],
  ['Banking Center Manager, Middletown, RI', []],
  ['Financial Center Manager- San Fernando Valley East area', []],
  ['Business Banking Sales Leader', []],
  ['Property Claims Adjuster - Final Mile Home Delivery', []],
  ['Regional Brokerage Consultant', []],
  ['Personal Banking Associate, Summer 2027 (Co-op/Internship)', []],
  ['Senior Clinical Research Associate', []],
  ['Postdoctoral Fellow - Robotics Institute', []],
  ['Call Center Training Specialist II - Tolling Operations', []],
  ['Training Specialist, Last Mile - Training Team', []],
  ['Deposit Product Management - AVP', []],
  ['Associate Global Product Manager, Photon-Counting CT (PCCT)', []],
  ['Director; Sr Securities/ Product Slsprsn', []],
  // Additional real-world leaks caught in 40k live purity audit
  ['Principal Design Engineer- Signal/ Power Integrity', []],
  ['Technician, Frontend Process Engineering', []],
  ['Principal Data Center Design Engineer', []],
  ['Unilever Engineering Manager (d/f/m)', []],
  ['Manager, Regional Security Operations', []],
  ['Security Operations Specialist, DCS', []],
  ['Consultant, Private Equity Administration', []],
  ['Managing Director, Strategic Asset Management', []],
  ['Customer Portfolio Manager', []],
  ['Singapore Manager, Workforce and Portfolio Management', []],
  ['Treasures ARM, Consumer Banking Group & Wealth Management', []],
  ['Integrated Risk Management FS - ServiceNow', []],
];

for (const [title, expected] of NO_TECH_OR_FINANCE_CASES) {
  check(`rejects noise from tech/finance: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.deepEqual(res.tracks, expected, `Expected ${JSON.stringify(expected)} for "${title}", got ${JSON.stringify(res.tracks)}`);
  });
}

// 4. Department-leak isolation (must classify by core role, NOT department suffix)
const DEPT_ISOLATION_CASES: Array<[string, string[]]> = [
  ['Product Solution Architect – Quote to Cash (Salesforce CPQ & CLM)', ['other_sales']],
  ['Physical AI Technical Marketing Engineering Intern', ['other_marketing']],
  ['Management Accounting Analyst - AI & Data Division General Management Office (AIGMO)', ['fin_acct_audit_tax']],
  ['Customer Success Manager - Store AI Solution Section, Incubation Office (INCO)', ['other_sales']],
  ['VP, Colleague Engagement & Programs', ['other_hr']],
  ['Legal Engineer- Corporate Legal', ['other_legal']],
  ['UX Researcher', ['cs_pm_design']],
  ['Senior AI Product Manager, MarTech', ['cs_pm_design']],
  ['Auditor/a Jr Ciberseguridad', ['cs_security']],
  ['Financial Crimes Reporting & Intelligence Analyst', ['fin_risk_actuary']],
  ['Lead Software Engineer -.NET/React (Capital Markets | Counterparty Credit Risk)', ['cs_fullstack']],
  ['Asset & Wealth Management, Wealth Management Operations – Trade Management and Settlement, Analyst', ['other_operations']],
  ['Quantitative Research Intern', ['fin_quant']],
  ['Sr. Technical Program Manager, M&A Security', ['cs_pm_design']],
  ['M&A Accounting and Integration Manager', ['fin_acct_audit_tax']],
  ['Senior Global M&A Tax Manager', ['fin_acct_audit_tax']],
  ['Senior AI Engineering Lead , Asset Wealth Management Private Bank - Vice President', ['cs_ai_ml']],
  ['Technology Internal Audit Lead (Global Technology Audit)', ['cs_security']],
  ['TPU RTL Design Engineer', ['cs_embedded_chip']],
];

for (const [title, expected] of DEPT_ISOLATION_CASES) {
  check(`department isolation: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res)}`);
  });
}

// 5. All 14 Tech & CS sub-tracks positive coverage
const TECH_POSITIVES: Array<[string, string[]]> = [
  ['Vice President; Software Engineer', ['cs_swe']],
  ['Software Development Engineer', ['cs_swe']],
  ['Backend Software Engineer (SRE) Intern (Technical Infrastructure)', ['cs_backend', 'cs_infra_cloud']],
  ['Senior Java Software Engineer', ['cs_backend']],
  ['Frontend Engineer (React / TypeScript)', ['cs_frontend']],
  ['Full-Stack Software Engineer', ['cs_fullstack']],
  ['Senior iOS Engineer', ['cs_mobile']],
  ['Android Mobile Developer', ['cs_mobile']],
  ['Enterprise Software Test Development Engineer (RDSS Intern)', ['cs_qa_sdet']],
  ['Software Development Engineer in Test, Evisort AI', ['cs_qa_sdet']],
  ['Member of Technical Staff (AI Software Engineer, Agent Engine)', ['cs_swe', 'cs_ai_ml']],
  ['Machine Learning Engineer - LLM Post-Training', ['cs_ai_ml']],
  ['Student Researcher - (Seed Model - AI Foundation Model Infrastructure)', ['cs_ai_ml']],
  ['Stage - 6 mois - Data Scientist F/H', ['cs_data_science']],
  ['Senior Specialist, Data Science (AI/ML Spatial Omics), Quantitative Biosciences', ['cs_data_science']],
  ['Data Engineer – Streaming & Data Integration', ['cs_data_eng']],
  ['Analytics Engineer (dbt / Snowflake)', ['cs_data_eng']],
  ['Senior Data Analyst', ['cs_data_analyst']],
  ['Business Intelligence Analyst', ['cs_data_analyst']],
  ['Site Reliability Engineer (Kubernetes)', ['cs_infra_cloud']],
  ['Cloud Security Engineer', ['cs_security']],
  ['CryoCMOS Analog IC Designer, Quantum', ['cs_embedded_chip']],
  ['Quantum CryoCMOS Device Modeling Engineer', ['cs_embedded_chip']],
  ['Embedded Firmware Engineer', ['cs_embedded_chip']],
  ['Senior Product Manager', ['cs_pm_design']],
  ['UX Designer (1 Year Fixed Term)', ['cs_pm_design']],
  ['Technical Program Manager, Core Infra', ['cs_pm_design']],
];

for (const [title, expected] of TECH_POSITIVES) {
  check(`tech positive: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.equal(res.domain, 'tech', `Expected tech domain for "${title}"`);
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res.tracks)}`);
  });
}

// 6. All 9 Finance sub-tracks positive coverage & genuine cross-specialty bridges
const FINANCE_POSITIVES: Array<[string, string[]]> = [
  ['2028 Global Investment Banking Summer Analyst Program – Calgary', ['fin_ibd_cm']],
  ['Investment Banking Division - Vice President, Media & Communications', ['fin_ibd_cm']],
  ['Private Equity Associate', ['fin_pe_vc']],
  ['Corporate Development Manager - M&A Strategy', ['fin_pe_vc']],
  ['Associate - Quant', ['fin_quant']],
  ['Rates Vol Desk Quantitative Analyst', ['fin_quant']],
  ['VP – Markets Trading (Securitized Products / Residential Finance)', ['fin_st_trading']],
  ['Exotic Rates Trader', ['fin_st_trading']],
  ['Equity Research Analyst/ Associate - Medical Technology & Devices', ['fin_am_research']],
  ['Associate: Global Research, Commodity Analyst', ['fin_am_research']],
  ['Senior Vice President, Portfolio Management', ['fin_am_research']],
  ['Manager, FP&A', ['fin_corp_fpa']],
  ['Finance Intern', ['fin_corp_fpa']],
  ['Operational Risk Manager (AVP)', ['fin_risk_actuary']],
  ['AML Operations Control Analyst-KYC', ['fin_risk_actuary']],
  ['Global Corporate Banking Intern', ['fin_corp_banking']],
  ['Japan Tax Project Intern (Country Tax BP - Global) - 2027 Start', ['fin_acct_audit_tax']],
  ['Stage 2027 - Qualité : Audit interne (h/f)', ['fin_acct_audit_tax']],
  ['Senior Technical Accountant', ['fin_acct_audit_tax']],
];

for (const [title, expected] of FINANCE_POSITIVES) {
  check(`finance positive: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.equal(res.domain, 'finance', `Expected finance domain for "${title}"`);
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res.tracks)}`);
  });
}

// 7. Cross-domain Quant Developer bridge hits both Tech & Finance
check('cross-domain quant dev hits both cs_backend and fin_quant', () => {
  const r1 = classifyJobSpecialty({ title: 'Senior C++ Software Engineer – Real Time Trading' });
  assert.deepEqual(r1.tracks, ['cs_backend', 'fin_quant']);

  const r2 = classifyJobSpecialty({ title: 'Front Office Fixed Income Quantitative Developer' });
  assert.ok(r2.tracks.includes('fin_quant'));
  assert.equal(r2.domain, 'finance');
});

// 8. Collapsed other business tracks (6)
const OTHER_POSITIVES: Array<[string, string[]]> = [
  ['Management Consultant - Strategy & Operations', ['other_consulting']],
  ['Associate Technical Consultant - Entry-Level Consulting', ['other_consulting']],
  ['Digital Consulting Analyst', ['other_consulting']],
  ['Product Marketing Manager', ['other_marketing']],
  ['Enterprise Account Executive', ['other_sales']],
  ['Supply Chain Manager', ['other_operations']],
  ['Senior Corporate Counsel', ['other_legal']],
  ['Technical Recruiter', ['other_hr']],
];

for (const [title, expected] of OTHER_POSITIVES) {
  check(`other business positive: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.equal(res.domain, 'other', `Expected other domain for "${title}"`);
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res.tracks)}`);
  });
}

// 8b. Guard: IT support / ERP / pre-sales / retail consultants must NOT enter other_consulting
for (const noisyConsultant of [
  'IT Support Technical Consultant',
  'Salesforce Technical Consultant',
  'SAP Technical Consultant',
  'Solutions Consultant - Enterprise',
  'Retail Beauty Consultant',
]) {
  check(`consulting guard excludes: ${noisyConsultant}`, () => {
    const res = classifyJobSpecialty({ title: noisyConsultant });
    assert.ok(!res.tracks.includes('other_consulting'), `Must not tag "${noisyConsultant}" as other_consulting`);
  });
}

// 8c. Stage S11-1 regression: ByteDance Applied Machine Learning (AML), Trust & Safety,
// Security Risk, ERP, PM, and Solutions Architect must NEVER leak into Finance;
// Financial Analysts in tech departments and Credit Research Interns must NEVER leak into Tech.
const S11_ISOLATION_CASES: Array<[string, string[]]> = [
  ['Applied Machine Learning Orchestration Graduate (AML) - 2027 Start', ['cs_ai_ml']],
  ['Agent Evaluation & Evolution Researcher Graduate (AML-Ark-US) - 2027 Start (PhD)', ['cs_ai_ml']],
  ['Visual Generation & Multimodal Evaluation Researcher Graduate (AML-Ark-US) - 2027 Start (PhD)', ['cs_ai_ml']],
  ['KYC Compliance Product Manager - Global Payment', ['cs_pm_design']],
  ['Machine Learning Engineering Manager, Credit & Underwriting', ['cs_ai_ml']],
  ['Applied Scientist, Internal Audit', ['cs_ai_ml']],
  ['Senior Product Manager, Account Lifecycle, Segmentation, and KYC, ASCS Shipping and Freight', ['cs_pm_design']],
  ['AWS Security Risk Specialist, AWS Security, Risk, and Compliance', []],
  ['Audit Specialist, US ADC Security', []],
  ['Sr Supply Chain Risk Manager, AWS Public Sector Supply Chain', ['other_operations']],
  ['Senior Strategic Risk Manager - Account Security', []],
  ['Model Frontier Risk Analyst', []],
  ['Data Infra & Automation, Risk Analyst - Trust and Safety', []],
  ['Product Risk Manager, AI & Enterprise - Internal Product Risk Review', []],
  ['Global, Private Equity Sr. SA, Global Private Equity Solution Architects', []],
  ['SAP Finance Contract Accounting (FI-CA) Manager – Utilities', []],
  ['Supply Chain Quality Assurance Manager', ['other_operations']],
  ['KYC/CDD/AML Specialist - AI Trainer - Freelance - 8-20 hrs/week - Remote', []],
  ['Credit Research Intern', ['fin_am_research']],
  ['Senior Financial Analyst, Technical Infrastructure (Mandarin, English)', ['fin_corp_fpa']],
  ['Senior Financial Analyst, Advertising Finance, Measurement, Ad Tech, and Data Science', ['fin_corp_fpa']],
  // Genuine ByteDance / Bank AML & Financial Crime roles MUST still match fin_risk_actuary
  ['AML Operation Analyst Intern (Global Payment) - 2027 Start', ['fin_risk_actuary']],
  ['Senior AML Manager, MLRO Office (APAC) - Global Payment', ['fin_risk_actuary']],
  ['AML Operations Control Analyst-KYC', ['fin_risk_actuary']],
];

for (const [title, expected] of S11_ISOLATION_CASES) {
  check(`S11 isolation: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res)}`);
  });
}

// 9. Stage S12-3 regressions: smart multi-segment extraction, SWE black-hole elimination,
// Finance rank-prefix preservation, and 29-bucket false-positive purges.
const S12_3_CASES: Array<[string, string[]]> = [
  // Rescued SWE suffix black holes & missing Tech roles
  ['Software Engineer, Frontend', ['cs_frontend']],
  ['Software Engineer, Security', ['cs_security']],
  ['Software Engineer, Embedded', ['cs_embedded_chip']],
  ['Software Engineer, Test', ['cs_qa_sdet']],
  ['Software Engineer, Backend', ['cs_backend']],
  ['Software Engineer, Infrastructure', ['cs_infra_cloud']],
  ['Software Engineer, Systems', ['cs_swe']],
  ['Forward Deployed Engineer', ['cs_swe']],
  ['HR Applied AI Engineer', ['cs_ai_ml']],
  ['Softwareentwickler Java (m/w/d)', ['cs_swe']],
  ['AI Agent Abuse Prevention – Principal Security Engineer', ['cs_security']],
  ['TikTok LIVE - Product Manager - Revenue Product', ['cs_pm_design']],
  ['AIML Resident - Human Centered Machine Learning', ['cs_ai_ml']],
  ['Staff UX Quantitative Researcher, Ad Sales and Marketing Agentic AI', ['cs_data_science']],
  ['Physical Design AMS Engineer (Intern)', ['cs_embedded_chip']],
  ['IT Auditor', ['cs_security']],
  // Rescued Finance & Other-Biz roles
  ['2026 Summer Analyst - Global Banking & Markets', ['fin_ibd_cm']],
  ['2027 Summer Analyst - Capital Markets', ['fin_ibd_cm']],
  ['Associate - Fixed Income', ['fin_st_trading']],
  ['VP - Equities', ['fin_st_trading']],
  ['Global Banking & Markets, Single Stock Exotic Trading, Associate/Vice President, Hong Kong', ['fin_st_trading']],
  ['Platform Solutions - Richardson - Associate, Data Analytics & Reporting - 10256392', ['cs_data_analyst']],
  ['Tax - Salt Lake City - Associate, Tax Processing - 10288397', ['fin_acct_audit_tax']],
  ['Analyst - Global Fund Services Valuation Control Group', ['fin_am_research']],
  ['FICC Structuring Associate', ['fin_st_trading']],
  ['2027 Summer Analyst - Investment Management', ['fin_am_research']],
  ['Financial Due Diligence (FDD) Senior Associate', ['fin_ibd_cm']],
  ['Regional HR Leader - North America', ['other_hr']],
  ['HR Operations Specialist - Graduate (HR Operations-AMS) - 2027 Start', ['other_hr']],
  ['Talent Acquisition - Project Intern (Data) - 2027 Start', ['other_hr']],
  ['Assistant Chief Counsel, Japan', ['other_legal']],
  ['Strategy Senior Manager | Sales Reinvention | Comms & Media', ['other_consulting']],
  ['Developer Relations Manager Intern, CSP Team – Summer 2027', ['other_marketing']],
  // Purged 29-bucket false positives
  ['HVAC Mobile Engineer', []],
  ['L486 Union Mobile Engineer', []],
  ['Mobile Engineer', []],
  ['QA Specialist 2', []],
  ['Pharmaceutical Affairs / QA specialist H/F', []],
  ['Radar Research Scientist', []],
  ['Security Manager (f/h) - CDI - Paris', []],
  ['Senior Product Manager, CT', []],
  ['Product Manager, Commercial Cards Market Management, Global Transaction Banking - Toronto', []],
  ['VIE - QMS & ECM Coordinator', []],
  ['Private Credit Reporter', []],
  ['Asset Management Specialist', []],
  ['Night Auditor', []],
  ['Inbound QC Auditor - Nights', []],
  ['Sterility Assurance Senior Manager', []],
  ['Tech Risk Officer (Enterprise Computing) - Vice-president', []],
  ['Senior Risk Manager, Counterfeit Crimes Unit', []],
  ['Senior Compliance Specialist, Dangerous Goods', []],
  ['Senior Credit Officer Swiss Mortgages', []],
  ['VP, Lending Platform Technology Lead, Institutional Banking Group Technology', []],
  ['Senior Consultant - Openshift (Red Hat)', []],
  ['Microsoft Entra ID Senior Consultant', []],
  ['Fire Project Manager', []],
  ['Water-Wastewater Project Manager', []],
  ['Retail Sales Manager, Grocery - OAK LAWN (IL)', []],
  ['Catering Sales Manager - The Inn at Penn a Hilton Hotel', []],
];

for (const [title, expected] of S12_3_CASES) {
  check(`S12-3 specialty: ${title}`, () => {
    const res = classifyJobSpecialty({ title });
    assert.deepEqual(res.tracks, expected, `For "${title}", got ${JSON.stringify(res)}`);
  });
}

// 10. Domain expansion helper
check('expandDomainsToTracks expands domain cleanly without duplicates', () => {
  const expanded = expandDomainsToTracks(['finance'], ['cs_backend', 'fin_ibd_cm']);
  assert.equal(expanded.length, FINANCE_SPECIALTY_TRACKS.length + 1);
  assert.ok(expanded.includes('cs_backend'));
  assert.ok(expanded.includes('fin_ibd_cm'));
  assert.ok(expanded.includes('fin_quant'));
});

console.log(`PASS: test-job-specialty (${passed} assertions)`);
