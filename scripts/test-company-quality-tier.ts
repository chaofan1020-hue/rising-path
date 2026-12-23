import assert from 'node:assert/strict';
import {
  classifyCompanyQualityTier,
  diversifyPageByCompany,
  isMarqueeSTierBrand,
  qualityRankingEnabled,
  tierToRank,
} from '@/lib/company-quality-tier';

let passed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed += 1;
}
function ok(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed += 1;
}

eq(qualityRankingEnabled({}), true, 'quality ranking enabled by default');
eq(qualityRankingEnabled({ JOBS_QUALITY_RANKING: 'false' }), false, 'quality ranking rollback switch works');
eq(tierToRank('S'), 3, 'S -> 3');
eq(tierToRank('A'), 2, 'A -> 2');
eq(tierToRank('B'), 1, 'B -> 1');
eq(tierToRank('C'), 0, 'C -> 0');

// Tier S marquee brands across Tech, AI, Finance, Quant, Consulting, Europe, APAC, Fortune 500
for (const brand of [
  'Google',
  'Apple',
  'NVIDIA',
  'OpenAI',
  'Anthropic',
  'Stripe',
  'Databricks',
  'Goldman Sachs',
  'JPMorgan Chase',
  'Morgan Stanley',
  'Jane Street',
  'Optiver',
  'Citadel Securities',
  'McKinsey & Company',
  'Boston Consulting Group',
  'ASML',
  'Canva',
  'Atlassian',
  'Grab',
  'Sony',
  'Nintendo',
  'RTX (Raytheon)',
  'EY',
  'UBS',
  'Revolut',
  'Mistral AI',
  'Samsara',
  'Nebius',
  'Fivetran',
]) {
  ok(isMarqueeSTierBrand(brand), `recognizes Tier S brand: ${brand}`);
  eq(classifyCompanyQualityTier({ name: brand, hasOwnLogo: true }).tier, 'S', `classifies ${brand} as Tier S`);
}

// Public high-scale company promoted to S even if not in manual list
eq(
  classifyCompanyQualityTier({
    name: 'Some Global Public Giant',
    listedStatus: 'public',
    activeJobs: 500,
    hasOwnLogo: true,
  }).tier,
  'S',
  'high-scale public company gets Tier S',
);

// Tier A: public company OR official licensed sponsor OR mature direct employer with logo+bio+50 jobs
eq(
  classifyCompanyQualityTier({ name: 'Regional Listed Tech', listedStatus: 'public', activeJobs: 20, hasOwnLogo: true }).tier,
  'A',
  'public company gets Tier A',
);
eq(
  classifyCompanyQualityTier({ name: 'Sponsored Scaleup', isLicensedSponsor: true, activeJobs: 15, hasOwnLogo: true }).tier,
  'A',
  'government licensed sponsor gets Tier A',
);
eq(
  classifyCompanyQualityTier({ name: 'Established Private Co', activeJobs: 80, hasOwnLogo: true, hasDescription: true }).tier,
  'A',
  'established private employer with logo+bio+50+ jobs gets Tier A',
);

// Tier B: normal direct employer with logo + bio or >=10 jobs
eq(
  classifyCompanyQualityTier({ name: 'Growth Startup', activeJobs: 12, hasOwnLogo: true }).tier,
  'B',
  'growth startup with own logo gets Tier B',
);

// Tier C: small incomplete long-tail company
eq(
  classifyCompanyQualityTier({ name: 'Tiny Unknown Shop', activeJobs: 3, hasOwnLogo: false, hasDescription: false }).tier,
  'C',
  'small incomplete company gets Tier C',
);

// Diversity pass caps each company at 2 on page 1 without losing overflow rows
const diversified = diversifyPageByCompany(
  [
    { id: 1, company: 'Google' },
    { id: 2, company: 'Google' },
    { id: 3, company: 'Google' },
    { id: 4, company: 'Stripe' },
    { id: 5, company: 'NVIDIA' },
  ],
  2,
);
assert.deepEqual(
  diversified.map((x) => x.id),
  [1, 2, 4, 5, 3],
  'diversifyPageByCompany caps company at 2 and preserves overflow',
);

// Round-robin overflow avoids consecutive clumping when fewer companies exist than slots
const roundRobin = diversifyPageByCompany(
  [
    { id: 1, company: 'A' },
    { id: 2, company: 'A' },
    { id: 3, company: 'A' },
    { id: 4, company: 'A' },
    { id: 5, company: 'B' },
    { id: 6, company: 'B' },
    { id: 7, company: 'B' },
    { id: 8, company: 'B' },
  ],
  2,
);
assert.deepEqual(
  roundRobin.map((x) => x.id),
  [1, 2, 5, 6, 3, 7, 4, 8],
  'diversifyPageByCompany round-robins overflow across companies',
);
passed += 2;
passed += 1;

console.log(`test-company-quality-tier: ${passed}/${passed} assertions passed`);
