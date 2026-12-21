import assert from 'node:assert/strict';
import {
  blockAggregatorsEnabled,
  demoteAggregatorsEnabled,
  isBlockedAggregatorSource,
  isBlockedAggregatorSourceKey,
  isBlockedAggregatorUrl,
  isKnownAggregatorOrSpamCompany,
  postgrestNotInBlockedAggregatorsValue,
} from '@/lib/job-aggregator-filter';
import { demoteIncompleteJobs } from '@/lib/job-listing-gate';
import { normalizeFeedItem, normalizeSkipReason, type JobsFeedItem } from '@/lib/jobs-feed';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

// 1. Known aggregator / staffing / gig / sandbox classification
for (const agg of [
  'Jobgether',
  'TowardJobs',
  'HRtechX',
  'CFO Insights',
  'AO Garcia Agency',
  'OOS Management Corp.',
  'BairesDev',
  'Outlier',
  'Liquid Personnel',
  'Clera',
  'Wing Assistant',
  'Lever Implementation Training Environment',
  'Third-Party Job Posts',
  'Crisp Recruit',
  'Cogent Talent Solutions',
  'Hire Hangar',
  'Aisles & Abroad',
]) {
  check(isKnownAggregatorOrSpamCompany(agg), `identifies aggregator: ${agg}`);
}

// Direct employers MUST NEVER be false-positived (including DICE FM, Scale AI, United Media)
for (const direct of [
  'Google',
  'Morgan Stanley',
  'Amazon',
  'Stripe',
  'AMD',
  'Oracle',
  'Databricks',
  'DICE',
  'Scale AI',
  'United Media',
  'ZipRecruiter',
  'RTX (Raytheon)',
  'Micron Technology',
]) {
  check(!isKnownAggregatorOrSpamCompany(direct), `preserves direct employer: ${direct}`);
}

// 2. Source-key & URL blocking (resilient to display-name changes)
check(isBlockedAggregatorSourceKey('lever:jobgether'), 'blocks lever:jobgether');
check(isBlockedAggregatorSourceKey('ASHBY:CLERA'), 'case-insensitive source_key check');
check(isBlockedAggregatorSourceKey('lever:leverdemo-8'), 'blocks Lever demo sandbox');
check(!isBlockedAggregatorSourceKey('greenhouse:dicefm-careers'), 'allows DICE FM board');
check(!isBlockedAggregatorSourceKey('greenhouse:stripe'), 'allows Stripe board');

check(isBlockedAggregatorUrl('https://jobs.lever.co/jobgether/2d51b860-4775-4cfd'), 'blocks Lever jobgether URL');
check(isBlockedAggregatorUrl('https://job-boards.greenhouse.io/liquidpersonnel/jobs/8238701003'), 'blocks GH liquidpersonnel URL');
check(isBlockedAggregatorUrl('https://jobs.ashbyhq.com/Clera/6275e9f0-a42c-4de3-8676'), 'blocks Ashby Clera URL');
check(isBlockedAggregatorUrl('https://www.dice.com/job-detail/12345'), 'blocks dice.com job board URL');
check(!isBlockedAggregatorUrl('https://job-boards.eu.greenhouse.io/dicefm-careers/jobs/5078533101'), 'allows DICE FM URL');
check(!isBlockedAggregatorUrl('https://stripe.com/jobs/search?gh_jid=8247120'), 'allows direct employer URL');

check(
  isBlockedAggregatorSource({
    company: 'Renamed Brand',
    sourceKey: 'lever:jobgether',
    sourceUrl: 'https://jobs.lever.co/jobgether/abc',
  }),
  'blocks renamed company via sourceKey/URL',
);
check(
  !isBlockedAggregatorSource({
    company: 'DICE',
    sourceKey: 'greenhouse:dicefm-careers',
    sourceUrl: 'https://job-boards.eu.greenhouse.io/dicefm-careers/jobs/5078533101',
  }),
  'allows DICE FM completely',
);

// 3. Env flags & rollback
eq(demoteAggregatorsEnabled({}), true, 'demote enabled by default');
eq(demoteAggregatorsEnabled({ JOBS_DEMOTE_AGGREGATORS: 'false' }), false, 'demote disabled via rollback env flag');
eq(blockAggregatorsEnabled({}), true, 'hard block enabled by default');
eq(blockAggregatorsEnabled({ JOBS_BLOCK_AGGREGATORS: 'false' }), false, 'hard block disabled via rollback env flag');
check(postgrestNotInBlockedAggregatorsValue().includes('"Jobgether"'), 'SQL not.in list contains Jobgether');
check(postgrestNotInBlockedAggregatorsValue().includes('"AO Garcia Agency"'), 'SQL not.in list contains AO Garcia Agency');

// 4. Feed ingest hard gate (Q1-1)
const aggFeedItem: JobsFeedItem = {
  id: 'jg-1',
  external_job_id: 'lever:jobgether:1',
  source_key: 'lever:jobgether',
  title: 'Senior Software Engineer',
  company_name: 'Jobgether',
  source_url: 'https://jobs.lever.co/jobgether/1234',
  location: 'New York, NY, United States',
  country: 'United States',
  description: 'Remote role curated by Jobgether.',
  status: 'open',
};
eq(normalizeFeedItem(aggFeedItem), null, 'ingest hard-rejects Jobgether');
eq(normalizeSkipReason(aggFeedItem), 'blocked_aggregator', 'skip reason is blocked_aggregator');

process.env.JOBS_BLOCK_AGGREGATORS = 'false';
try {
  check(normalizeFeedItem(aggFeedItem) !== null, 'JOBS_BLOCK_AGGREGATORS=false rolls back ingest hard gate');
  eq(normalizeSkipReason(aggFeedItem), null, 'rollback clears skip reason');
} finally {
  delete process.env.JOBS_BLOCK_AGGREGATORS;
}

// 5. Legacy stable 4-tier ordering in listing gate remains intact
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
