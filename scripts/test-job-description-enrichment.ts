/**
 * Assertions for the Greenhouse description enrichment.
 *
 *   pnpm exec tsx scripts/test-job-description-enrichment.ts
 *
 * The fixtures are shapes taken from real Greenhouse payloads: the body arrives
 * as escaped HTML (`&lt;p&gt;…`, `&lt;li&gt;…`), and the same posting appears
 * under three URL forms (job-boards, boards, and the embed widget).
 */
import assert from 'node:assert/strict';

import { NATIVE_STRUCTURER_VERSION } from '../src/lib/job-native-structurer';
import {
  MIN_DESCRIPTION_LENGTH,
  descriptionPatch,
  extractGreenhouseDescription,
  greenhouseApiUrl,
  greenhouseJobUrl,
  mergeDescriptionEvidence,
  needsDescription,
  needsDescriptionRefresh,
  parseGreenhouseTarget,
} from '../src/lib/job-description-enrichment';

// ---------------------------------------------------------------- URL parsing
assert.deepEqual(
  parseGreenhouseTarget({ job_url: 'https://job-boards.greenhouse.io/dunnhumby/jobs/8209609003' }),
  { token: 'dunnhumby', jobId: '8209609003' },
);
assert.deepEqual(
  parseGreenhouseTarget({ job_url: 'https://boards.greenhouse.io/purestorage/jobs/8418923' }),
  { token: 'purestorage', jobId: '8418923' },
);
assert.deepEqual(
  parseGreenhouseTarget({
    job_url: 'https://boards.greenhouse.io/embed/job_app?for=couchbaseinc&token=4733693006',
  }),
  { token: 'couchbaseinc', jobId: '4733693006' },
);
// external_job_id wins because it is written by the collector, not reconstructed.
assert.deepEqual(
  parseGreenhouseTarget({
    job_url: 'https://example.com/careers/123',
    external_job_id: 'greenhouse:couchbaseinc:4733693006',
  }),
  { token: 'couchbaseinc', jobId: '4733693006' },
);
assert.equal(parseGreenhouseTarget({ job_url: 'https://jobs.lever.co/foo/abc' }), null);
assert.equal(parseGreenhouseTarget({ job_url: null, external_job_id: null }), null);
assert.equal(parseGreenhouseTarget({ job_url: 'not a url' }), null);
// A Greenhouse-looking path on a lookalike host is not an official source.
assert.equal(parseGreenhouseTarget({ job_url: 'https://evil-greenhouse.io/x/jobs/1' }), null);
assert.deepEqual(
  parseGreenhouseTarget({
    job_url: 'https://job-boards.eu.greenhouse.io/isaraerospacese/jobs/4421912101',
  }),
  { token: 'isaraerospacese', jobId: '4421912101' },
);
assert.deepEqual(
  parseGreenhouseTarget({
    job_url: 'https://www.digitalocean.com/careers/position/apply/?gh_jid=8470977',
    source_key: 'greenhouse:digitalocean98',
  }),
  { token: 'digitalocean98', jobId: '8470977' },
);

assert.equal(
  greenhouseApiUrl({ token: 'dunnhumby', jobId: '8209609003' }),
  'https://boards-api.greenhouse.io/v1/boards/dunnhumby/jobs/8209609003',
);
assert.equal(
  greenhouseJobUrl({ token: 'dunnhumby', jobId: '8209609003' }),
  'https://job-boards.greenhouse.io/dunnhumby/jobs/8209609003',
);

// ------------------------------------------------------------ payload decoding
const longBody = `${'<p>We are hiring a senior engineer to build the platform.</p>'
  .repeat(1)}<ul><li>Own the ingestion pipeline end to end.</li><li>Ship reliable services with tests and metrics.</li>`
  + `<li>Partner with product and data teams on roadmap.</li></ul><p>${'More context about the team and the mission. '.repeat(6)}</p>`;
const escaped = longBody.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const parsed = extractGreenhouseDescription({ title: 'Senior Engineer', content: escaped });
assert.ok(parsed, 'escaped HTML body should parse');
assert.ok(parsed.text.length >= MIN_DESCRIPTION_LENGTH);
assert.equal(parsed.title, 'Senior Engineer');
assert.ok(!parsed.text.includes('&lt;'), 'entities must be decoded');
assert.ok(parsed.text.includes('Own the ingestion pipeline end to end.'));
assert.ok(parsed.text.includes('•'), 'list items keep a bullet boundary for the parser');

// Same body delivered as raw HTML (some consumers unescape first).
const raw = extractGreenhouseDescription({ content: longBody });
assert.ok(raw);
assert.equal(raw.text, parsed.text, 'escaped and raw HTML normalize to the same text');

assert.equal(extractGreenhouseDescription({ content: '' }), null);
assert.equal(extractGreenhouseDescription({ content: '<p>Too short.</p>' }), null);
assert.equal(extractGreenhouseDescription(null), null);
assert.equal(extractGreenhouseDescription({ content: 42 }), null);
// Damaged bodies (encoding lost upstream) are rejected instead of stored.
assert.equal(extractGreenhouseDescription({ content: '??????? '.repeat(80) }), null);
// Collector evidence accidentally stored as content must not become a JD.
const evidenceBlob = JSON.stringify({
  source_evidence: { widget: 'x' },
  structured_field_sources: {},
  padding: 'x'.repeat(400),
});
assert.equal(extractGreenhouseDescription({ content: evidenceBlob }), null);

// -------------------------------------------------------------- empty-state
assert.equal(needsDescription(null), true);
assert.equal(needsDescription(''), true);
assert.equal(needsDescription('   \n '), true);
assert.equal(needsDescription('Real body'), false);
assert.equal(needsDescriptionRefresh(null), true);
assert.equal(needsDescriptionRefresh('Accounting Manager | DigitalOcean\n- Blog\n- Docs\n- Careers\n' + 'x'.repeat(200)), true);
assert.equal(needsDescriptionRefresh('We are seeking a Mechanical Design Engineer to design electro-mechanical assemblies.'), false);

// ----------------------------------------------------------------- evidence
const existing = {
  version: 1,
  source_type: 'official_ats',
  fields: {
    salary: { status: 'verified', source: 'official_payload' },
    deadline: { status: 'pending_recheck', source: 'official_description' },
  },
};
const merged = mergeDescriptionEvidence(existing, 'https://job-boards.greenhouse.io/x/jobs/1', '2026-12-08T00:00:00.000Z');
const mergedFields = merged.fields as Record<string, Record<string, unknown>>;
assert.equal(mergedFields.salary.status, 'verified', 'other fields survive the merge');
assert.equal(mergedFields.deadline.status, 'pending_recheck');
assert.equal(mergedFields.description.status, 'verified');
assert.equal(mergedFields.description.source, 'official_payload');
assert.equal(mergedFields.description.evidence_url, 'https://job-boards.greenhouse.io/x/jobs/1');
assert.equal(merged.version, 1);

// Missing / malformed existing evidence still produces a valid object.
const fromNothing = mergeDescriptionEvidence(null, 'https://job-boards.greenhouse.io/x/jobs/2', '2026-12-08T00:00:00.000Z');
assert.equal((fromNothing.fields as Record<string, unknown>).description != null, true);
const fromArray = mergeDescriptionEvidence([1, 2, 3], 'https://job-boards.greenhouse.io/x/jobs/3', '2026-12-08T00:00:00.000Z');
assert.equal((fromArray.fields as Record<string, unknown>).description != null, true);

// -------------------------------------------------------------- patch shape
const patch = descriptionPatch({
  text: 'A real body',
  existingEvidence: existing,
  evidenceUrl: 'https://job-boards.greenhouse.io/x/jobs/1',
  verifiedAt: '2026-12-08T01:02:03.000Z',
});
assert.equal(patch.description, 'A real body');
assert.equal(patch.updated_at, '2026-12-08T01:02:03.000Z');
// The three structured columns must be invalidated together, otherwise the
// parser cron keeps treating the row as parsed.
assert.equal(patch.requirements_structured, null);
assert.equal(patch.requirements_structured_at, null);
assert.equal(patch.requirements_parser_version, null);
// Lifecycle columns are never part of the patch.
for (const lifecycle of ['is_active', 'is_closed', 'display_status', 'last_seen_at']) {
  assert.equal(lifecycle in patch, false, `${lifecycle} must not be written`);
}

// When existingRow is passed, missing salary/experience/workplace/sponsorship/native-v2 are filled additively
const additivePatch = descriptionPatch({
  text: [
    'About the role',
    '- Build resilient backend services and APIs',
    '- Partner with product and infrastructure teams',
    'Requirements',
    '- 3+ years of experience with Python and PostgreSQL',
    '- Bachelor\'s degree in Computer Science',
    'Base Salary Range: $120,000 - $150,000 per year. This is a hybrid work role. We provide visa sponsorship including H-1B.',
  ].join('\n'),
  existingEvidence: existing,
  evidenceUrl: 'https://job-boards.greenhouse.io/x/jobs/9',
  verifiedAt: '2026-12-10T01:02:03.000Z',
  existingRow: {
    title: 'Senior Backend Engineer',
    company: 'Acme Corp',
    salary_range: null,
    experience_min_years: null,
    experience_max_years: null,
    experience_text: null,
    workplace_type: 'Remote', // already set -> must NOT be overwritten
    sponsorship: 'unknown',
  },
});
assert.equal(additivePatch.salary_range, '$120,000 - $150,000 per year');
assert.equal(additivePatch.salary_source, 'official_description');
assert.equal(additivePatch.salary_min, 120000);
assert.equal(additivePatch.salary_max, 150000);
assert.equal(additivePatch.experience_min_years, 3);
assert.equal(additivePatch.sponsorship, 'yes');
assert.equal(additivePatch.requirements_parser_version, NATIVE_STRUCTURER_VERSION);
assert.equal(additivePatch.requirements_structured_at, '2026-12-10T01:02:03.000Z');
assert.ok(additivePatch.requirements_structured && typeof additivePatch.requirements_structured === 'object');
assert.equal('workplace_type' in additivePatch, false, 'existing workplace_type must not be overwritten');

console.log('job-description-enrichment: all assertions passed');
