import assert from 'node:assert/strict';
import { demoteAggregatorsEnabled, isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';
import { demoteIncompleteJobs } from '@/lib/job-listing-gate';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

// 1. Known aggregator / commission spam classification
for (const agg of ['Jobgether', 'TowardJobs', 'HRtechX', 'CFO Insights', 'AO Garcia Agency', 'OOS Management Corp.', 'BairesDev', 'Outlier']) {
  check(isKnownAggregatorOrSpamCompany(agg), `identifies aggregator: ${agg}`);
}
for (const direct of ['Google', 'Morgan Stanley', 'Amazon', 'Stripe', 'AMD', 'Oracle', 'Databricks']) {
  check(!isKnownAggregatorOrSpamCompany(direct), `preserves direct employer: ${direct}`);
}

eq(demoteAggregatorsEnabled({}), true, 'enabled by default');
eq(demoteAggregatorsEnabled({ JOBS_DEMOTE_AGGREGATORS: 'false' }), false, 'disabled via rollback env flag');

// 2. Stable 4-tier ordering: direct Tier 2 -> direct Tier 1 -> aggregator Tier 2/1 -> Tier 0
const longBody = '<p>Build distributed ingestion systems and mentor engineers across backend teams.</p>';
const sample = [
  { id: 1, company: 'Jobgether', description: longBody, requirements_structured: { llm: { summary: 'Agg T2' } } },
  { id: 2, company: 'Amazon', description: '', requirements_structured: null },
  { id: 3, company: 'Stripe', description: longBody, requirements_structured: null },
  { id: 4, company: 'CFO Insights', description: longBody, requirements_structured: null },
  { id: 5, company: 'Morgan Stanley', description: longBody, requirements_structured: { llm: { summary: 'Direct T2' } } },
  { id: 6, company: 'HRtechX', description: '', requirements_structured: null },
];

const demoted = demoteIncompleteJobs(sample, {});
assert.deepEqual(
  demoted.map((r) => r.id),
  [5, 3, 1, 4, 2, 6],
  'direct Tier 2 -> direct Tier 1 -> aggregator ready -> Tier 0 empty',
);
passed++;

const rollback = demoteIncompleteJobs(sample, { JOBS_DEMOTE_AGGREGATORS: 'false' });
assert.deepEqual(
  rollback.map((r) => r.id),
  [1, 5, 3, 4, 2, 6],
  'rollback puts aggregators back into Tier 2/1 normally',
);
passed++;

console.log(`test-job-aggregator-filter: ${passed} checks passed`);
