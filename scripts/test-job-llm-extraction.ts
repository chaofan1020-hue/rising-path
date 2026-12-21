/**
 * Offline assertions for grounded JD extraction. No network, no database.
 *
 *   pnpm run test:job-llm-extraction
 *
 * The fixture models the three failure modes that matter on this data: a model
 * that paraphrases instead of quoting, a model that invents a salary or a visa
 * stance, and a model that wraps valid JSON in prose.
 */
import assert from 'node:assert/strict';

import {
  LLM_EXTRACTION_V2_VERSION,
  LLM_EXTRACTION_VERSION,
  LLM_META_VERSION,
  buildStructuredPatch,
  hashJdText,
  normalizeJdText,
  parseExtractionPayload,
  verifyEvidence,
  type RawExtraction,
  type VerifiedExtraction,
} from '../src/lib/job-llm-extraction';
import { mergeConcurrentSections } from '../src/lib/job-llm-write-merge';

const JD = `<h2>About the role</h2>
<p>We are hiring a Senior Backend Engineer to build our ingestion platform.</p>
<ul>
  <li>Own the ingestion pipeline end to end.</li>
  <li>Partner with product and data teams.</li>
</ul>
<h3>Requirements</h3>
<ul>
  <li>5+ years of experience with TypeScript and Node.js.</li>
  <li>Bachelor's degree in Computer Science or related field.</li>
</ul>
<h3>Preferred</h3>
<ul><li>Experience with Kubernetes.</li></ul>
<h3>Physical</h3><p>Ability to lift 20 pounds.</p>
<p>Benefits include a competitive salary of $150,000 to $180,000 per year.</p>
<p>This role is hybrid, based in Austin, TX. Visa sponsorship is available for this position.</p>
<p>Start date: Summer 2026.</p>`;

const valid: RawExtraction = {
  summary: {
    value: 'Senior backend role building the ingestion platform.',
    evidence: 'We are hiring a Senior Backend Engineer to build our ingestion platform.',
  },
  sections: {
    responsibilities: [
      { value: 'Own the ingestion pipeline end to end.', evidence: '<li>Own the ingestion pipeline end to end.</li>' },
      { value: 'Partner with product and data teams.', evidence: 'Partner with product and data teams.' },
    ],
    requirements: [
      {
        value: '5+ years of experience with TypeScript and Node.js.',
        evidence: '5+ years of experience with TypeScript and Node.js.',
      },
      {
        value: "Bachelor's degree in Computer Science or related field.",
        evidence: "Bachelor's degree in Computer Science or related field.",
      },
    ],
    preferred: [{ value: 'Experience with Kubernetes.', evidence: 'Experience with Kubernetes.' }],
    physical: [{ value: 'Ability to lift 20 pounds.', evidence: 'Ability to lift 20 pounds.' }],
  },
  skills: [
    { value: 'TypeScript', evidence: 'TypeScript and Node.js' },
    { value: 'Kubernetes', evidence: 'Experience with Kubernetes' },
  ],
  meta: {
    workplace_mode: { value: 'hybrid', evidence: 'This role is hybrid' },
    experience_band: { value: 'senior', evidence: 'Senior Backend Engineer' },
    min_years_exp: { value: 5, evidence: '5+ years of experience' },
    salary_quote: {
      value: '$150,000 to $180,000 per year',
      evidence: 'competitive salary of $150,000 to $180,000 per year',
    },
    start_term: { value: 'Summer 2026', evidence: 'Start date: Summer 2026.' },
    visa_statement: { value: 'sponsor', evidence: 'Visa sponsorship is available' },
  },
};

function clone(): RawExtraction {
  return structuredClone(valid);
}

let passed = 0;
const failures: string[] = [];

function test(name: string, run: () => void): void {
  try {
    run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}`);
    console.error(error instanceof Error ? error.stack : String(error));
  }
}

test('normalizeJdText strips tags/entities and collapses whitespace', () => {
  assert.equal(normalizeJdText('<p>Hello&nbsp;&amp;&nbsp;welcome</p>'), 'Hello & welcome');
  assert.equal(normalizeJdText('&lt;li&gt;Escaped&lt;/li&gt;  body'), 'Escaped body');
  assert.equal(normalizeJdText('  <div>\n\nHi\t\tthere</div>  '), 'Hi there');
  assert.equal(normalizeJdText(''), '');
});

test('hashJdText ignores markup and whitespace differences', () => {
  assert.equal(hashJdText('<p>a  b</p>'), hashJdText('a b'));
  assert.notEqual(hashJdText('a b'), hashJdText('a c'));
});

test('valid extraction keeps every field whose quote exists', () => {
  const result = verifyEvidence(valid, JD);
  assert.equal(result.summary, 'Senior backend role building the ingestion platform.');
  assert.deepEqual(result.sections.responsibilities, [
    'Own the ingestion pipeline end to end.',
    'Partner with product and data teams.',
  ]);
  assert.equal(result.sections.requirements?.length, 2);
  assert.equal(result.sections.preferred?.length, 1);
  assert.equal(result.sections.physical?.length, 1);
  assert.deepEqual(result.skills, ['TypeScript', 'Kubernetes']);
  assert.equal(result.meta.workplace_mode, 'hybrid');
  assert.equal(result.meta.experience_band, 'senior');
  assert.equal(result.meta.min_years_exp, 5);
  assert.equal(result.meta.salary_quote, '$150,000 to $180,000 per year');
  assert.equal(result.meta.start_term, 'Summer 2026');
  assert.equal(result.meta.visa_statement, 'sponsor');
  assert.deepEqual(result.rejected, []);
});

test('fabricated salary is dropped even when the quote looks plausible', () => {
  const invented = clone();
  invented.meta!.salary_quote = { value: '$250,000', evidence: 'We pay $250,000 per year.' };
  const inventedResult = verifyEvidence(invented, JD);
  assert.equal(inventedResult.meta.salary_quote, null);
  assert.ok(inventedResult.rejected.includes('meta.salary_quote'));

  // Real quote, swapped figure: the value itself must also appear in the body.
  const swapped = clone();
  swapped.meta!.salary_quote = {
    value: '$250,000',
    evidence: 'competitive salary of $150,000 to $180,000 per year',
  };
  assert.equal(verifyEvidence(swapped, JD).meta.salary_quote, null);
});

test('salary phrase without an amount is not a salary quote', () => {
  const vague = clone();
  vague.meta!.salary_quote = { value: 'competitive salary', evidence: 'competitive salary' };
  assert.equal(verifyEvidence(vague, JD).meta.salary_quote, null);
});

test('evidence differing only by whitespace/HTML tags still passes', () => {
  const spaced = clone();
  spaced.sections!.requirements![0].evidence =
    '5+   years of\nexperience with   <strong>TypeScript</strong> and Node.js.';
  spaced.meta!.workplace_mode = { value: 'hybrid', evidence: 'This   role is\n<b>hybrid</b>' };
  const result = verifyEvidence(spaced, JD);
  assert.equal(result.sections.requirements?.[0], '5+ years of experience with TypeScript and Node.js.');
  assert.equal(result.meta.workplace_mode, 'hybrid');
});

test('fabricated visa conclusion is dropped', () => {
  const invented = clone();
  invented.meta!.visa_statement = { value: 'no_sponsorship', evidence: 'We cannot sponsor visas.' };
  const result = verifyEvidence(invented, JD);
  assert.equal(result.meta.visa_statement, null);
  assert.ok(result.rejected.includes('meta.visa_statement'));
});

test('invalid enum and mismatched years are dropped independently', () => {
  const bad = clone();
  bad.meta!.workplace_mode = { value: 'remote-ish', evidence: 'This role is hybrid' };
  bad.meta!.min_years_exp = { value: 7, evidence: '5+ years of experience' };
  const result = verifyEvidence(bad, JD);
  assert.equal(result.meta.workplace_mode, null);
  assert.equal(result.meta.min_years_exp, null);
  // Unrelated fields are unaffected: verification is per field.
  assert.equal(result.meta.experience_band, 'senior');
  assert.ok(result.rejected.includes('meta.workplace_mode'));
  assert.ok(result.rejected.includes('meta.min_years_exp'));
});

test('missing evidence (null field) is allowed and not counted as rejected', () => {
  const sparse = clone();
  sparse.summary = null;
  sparse.sections!.preferred = [];
  sparse.meta!.salary_quote = null;
  const result = verifyEvidence(sparse, JD);
  assert.equal(result.summary, null);
  assert.equal(result.sections.preferred, undefined);
  assert.equal(result.meta.salary_quote, null);
  assert.ok(!result.rejected.includes('summary'));
});

test('parseExtractionPayload handles fenced JSON and surrounding prose', () => {
  const body = JSON.stringify(valid);
  const fenced = parseExtractionPayload('```json\n' + body + '\n```');
  assert.ok(fenced);
  assert.equal(verifyEvidence(fenced, JD).meta.min_years_exp, 5);

  const prose = parseExtractionPayload(`Here is the result:\n${body}\nHope this helps.`);
  assert.ok(prose);
  assert.equal(verifyEvidence(prose, JD).skills.length, 2);

  const bare = parseExtractionPayload(body);
  assert.ok(bare);
});

test('parseExtractionPayload rejects non-JSON and non-extraction JSON', () => {
  assert.equal(parseExtractionPayload('I cannot help with that.'), null);
  assert.equal(parseExtractionPayload(''), null);
  assert.equal(parseExtractionPayload('[]'), null);
  assert.equal(parseExtractionPayload('{}'), null);
  assert.equal(parseExtractionPayload('null'), null);
});

test('patch preserves parser output and adds the llm key', () => {
  const existing = {
    sections: { responsibilities: ['Existing parser item'] },
    facets: { skills: ['SQL'], experience_min_years: 3 },
    item_count: 4,
    section_count: 1,
  };
  const verified: VerifiedExtraction = verifyEvidence(valid, JD);
  const patch = buildStructuredPatch(existing, verified, {
    version: 'jd-llm-v1',
    inputHash: 'hash-a',
    at: '2026-12-09T00:00:00.000Z',
  });
  assert.ok(patch);
  assert.deepEqual(patch.sections, existing.sections);
  assert.deepEqual(patch.facets, existing.facets);
  assert.equal(patch.item_count, 4);
  assert.equal(patch.section_count, 1);
  assert.equal(patch.llm?.version, 'jd-llm-v1');
  assert.equal(patch.llm?.input_hash, 'hash-a');
  assert.equal(patch.llm?.at, '2026-12-09T00:00:00.000Z');
  assert.equal(patch.llm?.summary, verified.summary);
  assert.equal(patch.llm?.meta.visa_statement, 'sponsor');
  assert.ok(patch.llm?.evidence.summary);
});

test('same version and hash returns null (idempotent), changes rebuild', () => {
  const verified: VerifiedExtraction = verifyEvidence(valid, JD);
  const first = buildStructuredPatch(null, verified, { version: 'jd-llm-v1', inputHash: 'hash-a' });
  assert.ok(first);
  assert.equal(buildStructuredPatch(first, verified, { version: 'jd-llm-v1', inputHash: 'hash-a' }), null);

  const newBody = buildStructuredPatch(first, verified, { version: 'jd-llm-v1', inputHash: 'hash-b' });
  assert.ok(newBody);
  assert.equal(newBody.llm?.input_hash, 'hash-b');

  // A prompt-version bump re-extracts even when the body is unchanged.
  const newVersion = buildStructuredPatch(first, verified, { version: 'jd-llm-v2', inputHash: 'hash-a' });
  assert.ok(newVersion);
  assert.equal(newVersion.llm?.version, 'jd-llm-v2');
});

test('patch builder does not mutate the existing payload', () => {
  const existing = {
    sections: { responsibilities: ['keep me'] },
    facets: { skills: ['SQL'] },
    llm: null,
  };
  const verified: VerifiedExtraction = verifyEvidence(valid, JD);
  buildStructuredPatch(existing, verified, { version: 'jd-llm-v1', inputHash: 'hash-a' });
  assert.deepEqual(existing.sections, { responsibilities: ['keep me'] });
  assert.deepEqual(existing.facets, { skills: ['SQL'] });
  assert.equal(existing.llm, null);
});

test('meta payload parses: summary + skills + 6 meta fields, no sections', () => {
  const body = JSON.stringify({
    summary: {
      value: 'Senior backend role building the ingestion platform.',
      evidence: 'We are hiring a Senior Backend Engineer to build our ingestion platform.',
    },
    skills: [
      { value: 'TypeScript', evidence: 'TypeScript and Node.js' },
      { value: 'Kubernetes', evidence: 'Experience with Kubernetes' },
    ],
    meta: {
      workplace_mode: { value: 'hybrid', evidence: 'This role is hybrid' },
      experience_band: { value: 'senior', evidence: 'Senior Backend Engineer' },
      min_years_exp: { value: 5, evidence: '5+ years of experience' },
      salary_quote: { value: '$150,000 to $180,000 per year', evidence: 'competitive salary of $150,000 to $180,000 per year' },
      start_term: { value: 'Summer 2026', evidence: 'Start date: Summer 2026.' },
      visa_statement: { value: 'sponsor', evidence: 'Visa sponsorship is available' },
    },
  });
  const parsed = parseExtractionPayload(body);
  assert.ok(parsed);
  assert.equal(parsed.sections, undefined);
  const result = verifyEvidence(parsed, JD);
  assert.equal(result.summary, 'Senior backend role building the ingestion platform.');
  assert.deepEqual(result.skills, ['TypeScript', 'Kubernetes']);
  assert.equal(result.meta.workplace_mode, 'hybrid');
  assert.equal(result.meta.min_years_exp, 5);
});

test('meta payload without sections verifies cleanly and yields empty sections', () => {
  const metaOnly: RawExtraction = {
    summary: valid.summary,
    skills: valid.skills,
    meta: valid.meta,
  };
  const result = verifyEvidence(metaOnly, JD);
  assert.deepEqual(result.sections, {});
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.skills, ['TypeScript', 'Kubernetes']);
});

test('fabricated skill evidence is dropped, neighbours survive', () => {
  const invented = parseExtractionPayload(JSON.stringify({
    skills: [
      { value: 'Rust', evidence: 'We write Rust and Go every day.' },
      { value: 'TypeScript', evidence: 'TypeScript and Node.js' },
    ],
  }));
  assert.ok(invented);
  const result = verifyEvidence(invented, JD);
  assert.deepEqual(result.skills, ['TypeScript']);
  assert.ok(result.rejected.includes('skills[0]'));
});

test('meta and full modes keep separate idempotency keys and never drop sections', () => {
  const verified: VerifiedExtraction = verifyEvidence(valid, JD);
  const full = buildStructuredPatch(null, verified, { version: LLM_EXTRACTION_VERSION, inputHash: 'hash-a' });
  assert.ok(full);
  assert.equal(full.llm?.mode, 'full');
  assert.equal(full.llm?.version, 'jd-llm-v1');

  const metaExtraction = { ...verified, sections: {}, mode: 'meta' as const };
  const meta = buildStructuredPatch(full, metaExtraction, { version: LLM_META_VERSION, inputHash: 'hash-a' });
  assert.ok(meta);
  assert.equal(meta.llm?.version, 'jd-meta-v1');
  assert.equal(meta.llm?.mode, 'meta');
  // The meta pass emits no sections, so the full pass's sections must survive.
  assert.deepEqual(meta.llm?.sections, verified.sections);
  // Same (version, hash) is a no-op; the full version key is still `current`.
  assert.equal(
    buildStructuredPatch(meta, metaExtraction, { version: LLM_META_VERSION, inputHash: 'hash-a' }),
    null,
  );
  assert.ok(buildStructuredPatch(meta, verified, { version: LLM_EXTRACTION_VERSION, inputHash: 'hash-a' }));
  // A meta pass on a fresh row writes no `sections` key at all.
  const fresh = buildStructuredPatch(null, metaExtraction, { version: LLM_META_VERSION, inputHash: 'hash-b' });
  assert.equal(fresh?.llm?.sections, undefined);
});

test('a concurrent section fill survives a stale rebase', () => {
  const planned = { requirements: ['ours'] };
  const merged = mergeConcurrentSections(
    planned,
    { preferred: ['filled by another pass'], requirements: ['theirs'] },
    new Set(['sections.requirements']),
  );
  // The key this plan writes stays ours; the key it never touched is adopted.
  assert.deepEqual(merged.sections.requirements, ['ours']);
  assert.deepEqual(merged.sections.preferred, ['filled by another pass']);
  assert.equal(merged.changed, true);
  assert.equal(mergeConcurrentSections({ requirements: ['x'] }, { requirements: ['y'] }, new Set()).changed, false);
});

test('v2 drops generic noise skills and rejects conflicting workplace quotes', () => {
  const ambiguousJd = `${JD}\n<p>Work arrangement: Onsite/Hybrid/Remote depending on location.</p>`;
  const noisy = clone();
  noisy.skills = [
    { value: 'processes', evidence: 'Own the ingestion pipeline end to end.' },
    { value: 'startup', evidence: 'Partner with product and data teams.' },
    { value: 'TypeScript', evidence: 'TypeScript and Node.js' },
  ];
  noisy.meta!.workplace_mode = {
    value: 'onsite',
    evidence: 'Onsite/Hybrid/Remote depending on location.',
  };
  const verified = verifyEvidence(noisy, ambiguousJd);
  assert.deepEqual(verified.skills, ['TypeScript']);
  assert.ok(verified.rejected.includes('skills[0]'));
  assert.ok(verified.rejected.includes('skills[1]'));
  assert.equal(verified.meta.workplace_mode, null);
  assert.ok(verified.rejected.includes('meta.workplace_mode'));

  const v2Patch = buildStructuredPatch(null, { ...verified, mode: 'v2' }, {
    version: LLM_EXTRACTION_V2_VERSION,
    inputHash: 'hash-v2',
  });
  assert.equal(v2Patch?.llm?.version, 'jd-llm-v2');
  assert.equal(v2Patch?.llm?.mode, 'v2');
});

test('Q1-2 deterministic guard blocks LLM from inverting U.S. Person / ITAR into sponsor', () => {
  const rtxJd = `<p>AI Engineer at RTX. This job requires a U.S. Person. A U.S. Person is a lawful permanent resident as defined in 8 U.S.C. 1101(a)(20).</p>`;
  const inverted: RawExtraction = {
    meta: {
      visa_statement: {
        value: 'sponsor',
        evidence: 'This job requires a U.S. Person.',
      },
    },
  };
  const verified = verifyEvidence(inverted, rtxJd);
  assert.equal(verified.meta.visa_statement, null);
  assert.ok(verified.rejected.includes('meta.visa_statement'));
});

console.log(`\n${passed} PASS, ${failures.length} FAIL`);
if (failures.length > 0) process.exitCode = 1;
