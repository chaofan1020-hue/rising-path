import assert from 'node:assert/strict';
import {
  classifyShowcaseBrand,
  selectShowcaseJobs,
  type ShowcaseCandidateRow,
} from '../src/lib/home-showcase-select';

const NOW = Date.parse('2026-12-30T04:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running home-showcase unit tests...');

check('classifies flagship Tech & Finance brands and rejects consumer/industrial noise', () => {
  assert.equal(classifyShowcaseBrand('Google')?.bucket, 'tech');
  assert.equal(classifyShowcaseBrand('NVIDIA')?.bucket, 'tech');
  assert.equal(classifyShowcaseBrand('OpenAI')?.bucket, 'tech');
  assert.equal(classifyShowcaseBrand('Goldman Sachs')?.bucket, 'finance');
  assert.equal(classifyShowcaseBrand('JPMorgan Chase')?.bucket, 'finance');
  assert.equal(classifyShowcaseBrand('Jane Street')?.bucket, 'finance');
  assert.equal(classifyShowcaseBrand('Unilever'), null);
  assert.equal(classifyShowcaseBrand('Besan Factory'), null);
  assert.equal(classifyShowcaseBrand(''), null);
});

check('excludes Unilever flood and enforces strictly 1 job per company with Tech <-> Finance interleaving', () => {
  const rows: ShowcaseCandidateRow[] = [
    // Flood of 10 Unilever jobs (like the production bug screenshot)
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: 100 + idx,
      title: `Process Engineer ${idx}`,
      company: 'Unilever',
      specialty_domain: 'tech',
      posted_at: daysAgo(0),
      region: 'Raeford, NC, United States',
      salary_range: '$71K-$107K / yr',
    })),
    // Flood of 6 Amazon jobs — only 1 should survive!
    ...Array.from({ length: 6 }, (_, idx) => ({
      id: 200 + idx,
      title: idx === 2 ? 'Senior Software Development Engineer' : `Warehouse Associate ${idx}`,
      company: 'Amazon',
      specialty_domain: 'tech',
      posted_at: daysAgo(1),
      region: 'Seattle, WA, United States',
      salary_range: idx === 2 ? '$160K - $240K' : null,
    })),
    // Marquee Tech
    { id: 301, title: 'Software Engineer, ML Infrastructure', company: 'Google', specialty_domain: 'tech', first_seen_at: daysAgo(1), region: 'Mountain View, CA, United States', salary_range: '$180K - $250K' },
    { id: 302, title: 'GPU Kernel Software Engineer', company: 'NVIDIA', specialty_domain: 'tech', posted_at: daysAgo(0), region: 'Santa Clara, CA, United States', salary_range: '$190K - $280K' },
    { id: 303, title: 'Research Engineer, Reasoning', company: 'OpenAI', specialty_domain: 'tech', posted_at: daysAgo(5), region: 'San Francisco, CA, United States', salary_range: '$240K - $360K' },
    { id: 304, title: 'Backend Software Engineer, Payments', company: 'Stripe', specialty_domain: 'tech', posted_at: daysAgo(4), region: 'New York, NY, United States', salary_range: '$175K - $245K' },
    // Marquee Finance
    { id: 401, title: 'Investment Banking Analyst, TMT', company: 'Goldman Sachs', specialty_domain: 'finance', first_seen_at: daysAgo(3), region: 'New York, NY, United States', salary_range: '$125K - $150K' },
    { id: 402, title: 'Quantitative Researcher, Equities', company: 'Jane Street', specialty_domain: 'finance', posted_at: daysAgo(6), region: 'New York, NY, United States', salary_range: '$250K - $400K' },
    { id: 403, title: 'VP, Credit Risk & Quantitative Analytics', company: 'JPMorgan Chase', specialty_domain: 'finance', posted_at: daysAgo(1), region: 'London, United Kingdom', salary_range: '£130K - £165K' },
    { id: 404, title: 'Associate, Global Capital Markets', company: 'Morgan Stanley', specialty_domain: 'finance', posted_at: daysAgo(2), region: 'New York, NY, United States', salary_range: '$175K - $210K' },
  ];

  const selected = selectShowcaseJobs(rows, 16, NOW);
  const companies = selected.map((x) => x.row.company);

  assert.equal(companies.includes('Unilever'), false, 'Unilever must never appear');
  assert.equal(new Set(companies).size, companies.length, 'Every single row must be a distinct company');
  assert.equal(companies.filter((c) => c === 'Amazon').length, 1, 'Amazon capped at 1');
  const amazonPick = selected.find((x) => x.row.company === 'Amazon');
  assert.equal(amazonPick?.row.title, 'Senior Software Development Engineer', 'Excludes warehouse noise & picks best role');

  // Strict Tech <-> Finance alternating sequence for paired count
  for (let i = 0; i < 8; i++) {
    assert.equal(selected[i].bucket, i % 2 === 0 ? 'tech' : 'finance', `Slot ${i} alternates Tech/Finance`);
  }
});

check('prefers clean English title over CJK title and newer role with salary within same company', () => {
  const rows: ShowcaseCandidateRow[] = [
    { id: 501, title: 'ソフトウェアエンジニア（東京）', company: 'Google', specialty_domain: 'tech', first_seen_at: daysAgo(0), region: 'Tokyo, Japan' },
    { id: 502, title: 'Staff Software Engineer, Cloud AI', company: 'Google', specialty_domain: 'tech', first_seen_at: daysAgo(2), region: 'New York, NY, United States', salary_range: '$210K - $295K' },
    { id: 503, title: 'Facilities Custodian', company: 'Google', specialty_domain: 'tech', first_seen_at: daysAgo(0), region: 'Sunnyvale, CA, United States' },
  ];
  const selected = selectShowcaseJobs(rows, 10, NOW);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].row.id, 502);
});

check('rejects non-tech/non-finance specialty_domain rows even at marquee companies', () => {
  const rows: ShowcaseCandidateRow[] = [
    { id: 601, title: 'Store Specialist', company: 'Apple', specialty_domain: 'other', posted_at: daysAgo(0), region: 'Austin, TX, United States' },
    { id: 602, title: 'Branch Relationship Banker', company: 'JPMorgan Chase', specialty_domain: null, posted_at: daysAgo(0), region: 'Chicago, IL, United States' },
    { id: 603, title: 'Silicon Design Verification Engineer', company: 'Apple', specialty_domain: 'tech', posted_at: daysAgo(2), region: 'Cupertino, CA, United States', salary_range: '$185K - $275K' },
  ];
  const selected = selectShowcaseJobs(rows, 10, NOW);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].row.id, 603);
});

console.log(`All ${passed} home-showcase tests PASSED.`);
