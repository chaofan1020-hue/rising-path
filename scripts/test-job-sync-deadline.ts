/**
 * Feed-sync must not erase a deadline that the official page recheck verified.
 *
 * What this protects: the feed cannot see deadlines rendered only on the company
 * page. Before this guard, every feed poll wrote `valid_through: null` over the
 * maintained value while the evidence merge kept the `verified` record — 7,861
 * active jobs ended up claiming a verified deadline with no date.
 */

import { toJobPayload, type ExistingJob, type JobSyncRecord } from '@/lib/job-sync';

let passed = 0;
const failures: string[] = [];

function eq(name: string, actual: unknown, expected: unknown): void {
  if (Object.is(actual, expected)) {
    passed += 1;
    return;
  }
  failures.push(`${name} — expected ${String(expected)}, got ${String(actual)}`);
}

const description = 'We are hiring a backend engineer to build and operate payment services at scale. '.repeat(2);

function feedRecord(overrides: Partial<JobSyncRecord> = {}): JobSyncRecord {
  return {
    title: 'Backend Engineer',
    company: 'ACME',
    region: 'New York, NY',
    direction: 'engineering',
    audience: '留学生',
    job_type: 'full-time',
    description,
    overview: null,
    responsibilities: null,
    requirements: description,
    nice_to_have: null,
    salary_range: null,
    employment_type: null,
    employment_category: null,
    experience_min_years: null,
    experience_max_years: null,
    experience_text: null,
    workplace_type: null,
    deadline_source: null,
    salary_source: null,
    location_source: null,
    field_evidence: {
      version: 1,
      fields: {
        deadline: { status: 'pending_recheck', source: null, evidence_url: null },
      },
    },
    job_url: 'https://example.com/jobs/1',
    source_url: 'https://example.com/jobs/1',
    sponsorship: 'unknown',
    is_active: true,
    is_closed: false,
    source_system: 'collector_feed',
    external_job_id: 'job-1',
    valid_through: null,
    feed_has_date_posted: false,
    ...overrides,
  };
}

function maintainedJob(overrides: Partial<ExistingJob> = {}): ExistingJob {
  return {
    id: 1,
    job_url: 'https://example.com/jobs/1',
    company: 'ACME',
    source_system: 'collector_feed',
    external_job_id: 'job-1',
    valid_through: '2026-12-31T23:59:59.999Z',
    deadline_source: 'official_link_description',
    field_evidence: {
      version: 1,
      fields: {
        deadline: {
          status: 'verified',
          source: 'official_link_description',
          evidence_url: 'https://example.com/jobs/1',
        },
      },
    },
    is_active: true,
    is_closed: false,
    ...overrides,
  };
}

// 1. Official verified deadline survives a feed poll that has none.
const preserved = toJobPayload(feedRecord(), maintainedJob());
eq('verified deadline value preserved', preserved.valid_through, '2026-12-31T23:59:59.999Z');
eq('verified deadline source preserved', preserved.deadline_source, 'official_link_description');

// 2. An inferred/feed deadline without an official source still gets cleared.
const cleared = toJobPayload(feedRecord(), maintainedJob({
  valid_through: '2026-10-01T00:00:00.000Z',
  deadline_source: null,
  field_evidence: { fields: { deadline: { status: 'rejected_legacy', source: null } } },
}));
eq('untrusted deadline is not preserved', cleared.valid_through, null);
eq('untrusted deadline source is not preserved', cleared.deadline_source, null);

// 3. A trusted feed deadline wins over the stored one.
const replaced = toJobPayload(
  feedRecord({
    valid_through: '2027-01-15T23:59:59.999Z',
    deadline_source: 'official_payload',
    field_evidence: { fields: { deadline: { status: 'verified', source: 'official_payload' } } },
  }),
  maintainedJob(),
);
eq('feed deadline replaces stored', replaced.valid_through, '2027-01-15T23:59:59.999Z');
eq('feed deadline source replaces stored', replaced.deadline_source, 'official_payload');

// 4. A verified record that lost its value does not resurrect a column value
//    from a non-official source.
const nullSource = toJobPayload(feedRecord(), maintainedJob({
  valid_through: '2026-12-31T23:59:59.999Z',
  deadline_source: null,
  field_evidence: { fields: { deadline: { status: 'verified', source: 'official_link_description' } } },
}));
eq('null column source blocks restore', nullSource.valid_through, null);

// 5. Official deadline_source survives re-sync even when legacy field_evidence omitted nested deadline.status
const noNestedEvidence = toJobPayload(
  feedRecord(),
  maintainedJob({
    valid_through: '2027-02-28T23:59:59.000Z',
    deadline_source: 'official_payload',
    field_evidence: { version: 1, fields: {} },
  }),
);
eq('official deadline survives missing nested field_evidence', noNestedEvidence.valid_through, '2027-02-28T23:59:59.000Z');
eq('official deadline_source survives missing nested field_evidence', noNestedEvidence.deadline_source, 'official_payload');

// 6. Verified sponsorship (`no` / `yes`) survives a list-only feed poll that sends `unknown`
const preservedSponsorNo = toJobPayload(
  feedRecord({ description: null, sponsorship: 'unknown' }),
  maintainedJob({
    description: '• This position is not eligible for Visa sponsorship • Posting Location: Beaufort, SC',
    sponsorship: 'no',
    field_evidence: {
      version: 1,
      fields: {
        sponsorship: {
          status: 'verified',
          source: 'official_description',
          reason: 'explicit_no',
          quote: 'This position is not eligible for Visa sponsorship',
        },
      },
    },
  }),
);
eq('verified sponsorship=no survives feed poll with unknown', preservedSponsorNo.sponsorship, 'no');

// 7. When existing row had description with explicit refusal but sponsorship was stuck at unknown,
//    toJobPayload derives sponsorship=no and records verified evidence.
const derivedSponsorNo = toJobPayload(
  feedRecord({ description: null, sponsorship: 'unknown' }),
  maintainedJob({
    description: 'Wells Fargo is hiring a Personal Banker in Beaufort, SC. This position is not eligible for Visa sponsorship. Apply online today for full consideration.',
    sponsorship: 'unknown',
  }),
);
eq('preserved description derives sponsorship=no', derivedSponsorNo.sponsorship, 'no');
const derivedEv = (derivedSponsorNo.field_evidence?.fields as Record<string, { status?: string; reason?: string }> | undefined)?.sponsorship;
eq('derived sponsorship evidence status is verified', derivedEv?.status, 'verified');
eq('derived sponsorship evidence reason is explicit_no', derivedEv?.reason, 'explicit_no');

// 8. Explicit incoming sponsorship still replaces stored value
const replacedSponsor = toJobPayload(
  feedRecord({ sponsorship: 'yes' }),
  maintainedJob({ sponsorship: 'no' }),
);
eq('explicit incoming sponsorship wins', replacedSponsor.sponsorship, 'yes');

if (failures.length > 0) {
  console.log(`FAILED (${failures.length})`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}

console.log(`job-sync deadline preservation tests passed (${passed})`);
