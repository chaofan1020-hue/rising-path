import assert from 'node:assert/strict';

import {
  demoteIncompleteJobs,
  jobReadinessTier,
  readyFirstGateEnabled,
  shouldApplyReadyFirstGate,
} from '../src/lib/job-listing-gate';

// 1. Default ON, opt-out switch
assert.equal(readyFirstGateEnabled({}), true);
assert.equal(readyFirstGateEnabled({ JOBS_READY_FIRST_GATE: 'false' }), false);
assert.equal(readyFirstGateEnabled({ JOBS_READY_FIRST_GATE: '0' }), false);
assert.equal(readyFirstGateEnabled({ JOBS_READY_FIRST_GATE: 'off' }), false);
assert.equal(readyFirstGateEnabled({ JOBS_READY_FIRST_GATE: 'true' }), true);

// 2. Readiness tiers
const longBody = '<p>Build distributed ingestion systems and mentor engineers across backend teams.</p>';
assert.equal(jobReadinessTier({ description: null }), 0);
assert.equal(jobReadinessTier({ description: '' }), 0);
assert.equal(jobReadinessTier({ description: 'Too short' }), 0);
assert.equal(jobReadinessTier({ description: longBody }), 1);
assert.equal(jobReadinessTier({
  description: longBody,
  requirements_structured: { sections: { responsibilities: ['Build distributed systems'] } },
}), 2);
assert.equal(jobReadinessTier({
  description: longBody,
  requirements_structured: { llm: { summary: 'Backend Engineer building ingestion systems.' } },
}), 2);

// 3. Stable demotion preserves relative order inside each tier
const ordered = demoteIncompleteJobs([
  { id: 1, description: '', requirements_structured: null },
  { id: 2, description: longBody, requirements_structured: null },
  { id: 3, description: longBody, requirements_structured: { llm: { summary: 'Ready A' } } },
  { id: 4, description: null, requirements_structured: null },
  { id: 5, description: longBody, requirements_structured: { sections: { requirements: ['5+ years'] } } },
  { id: 6, description: longBody, requirements_structured: null },
]);
assert.deepEqual(ordered.map((r) => r.id), [3, 5, 2, 6, 1, 4]);

// 4. Gate activation scope
assert.equal(shouldApplyReadyFirstGate({
  status: 'active', search: '', company: '', exactCompaniesCount: 0, sort: 'new', offset: 0, env: {},
}), true);
assert.equal(shouldApplyReadyFirstGate({
  status: 'active', search: 'engineer', company: '', exactCompaniesCount: 0, sort: 'new', offset: 0, env: {},
}), false);
assert.equal(shouldApplyReadyFirstGate({
  status: 'active', search: '', company: 'Dell', exactCompaniesCount: 0, sort: 'new', offset: 0, env: {},
}), false);
assert.equal(shouldApplyReadyFirstGate({
  status: 'closed', search: '', company: '', exactCompaniesCount: 0, sort: 'new', offset: 0, env: {},
}), false);
assert.equal(shouldApplyReadyFirstGate({
  status: 'active', search: '', company: '', exactCompaniesCount: 0, sort: 'salary', offset: 0, env: {},
}), false);

console.log('test-job-listing-gate: all assertions passed');
