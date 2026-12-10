/**
 * Offline assertions for the LLM extraction promotion layer. No network, no
 * database.
 *
 *   pnpm run test:job-llm-promotion
 *
 * Each case models one way an additive backfill can go wrong: filling a section
 * the parser already produced, overflowing the card with skills, writing a
 * column without a quote, pairing a real quote with a different year count, or
 * dropping a neighbour's field evidence.
 */
import assert from 'node:assert/strict';

import type { LlmStructuredPayload } from '../src/lib/job-llm-extraction';
import {
  MAX_PROMOTED_SECTION_ITEMS,
  countStructuredSections,
  isLlmCurrent,
  isPromotableWrite,
  mergeFieldEvidence,
  planPromotions,
  summarizeSkips,
} from '../src/lib/job-llm-promotion';
import type { LlmPromotionStructured } from '../src/lib/job-llm-promotion';

function llm(overrides: Partial<LlmStructuredPayload> = {}): LlmStructuredPayload {
  return {
    version: 'jd-llm-v1',
    at: '2026-12-09T00:00:00.000Z',
    input_hash: 'hash-a',
    summary: 'Senior backend role building the ingestion platform.',
    sections: {
      responsibilities: ['Own the ingestion pipeline end to end.', 'Partner with product and data teams.'],
      requirements: ['5+ years of experience with TypeScript and Node.js.'],
      preferred: ['Experience with Kubernetes.'],
    },
    skills: ['TypeScript', 'Node.js', 'Kubernetes'],
    meta: {
      workplace_mode: 'hybrid',
      experience_band: 'senior',
      min_years_exp: 5,
      salary_quote: '$150,000 to $180,000 per year',
      start_term: 'Summer 2026',
      visa_statement: 'sponsor',
    },
    evidence: {
      summary: 'We are hiring a Senior Backend Engineer to build our ingestion platform.',
      'meta.workplace_mode': 'This role is hybrid, based in Austin, TX.',
      'meta.min_years_exp': '5+ years of experience with TypeScript and Node.js.',
      'meta.salary_quote': 'competitive salary of $150,000 to $180,000 per year',
    },
    ...overrides,
  };
}

const EMPTY_COLUMNS = { workplace_type: null, experience_min_years: null };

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

test('fills missing and empty sections, never touches a parsed one', () => {
  const structured: LlmPromotionStructured = {
    sections: { responsibilities: ['Parser already found this'] },
    item_count: 1,
    section_count: 1,
  };
  const plan = planPromotions({ structured, llm: llm(), columns: EMPTY_COLUMNS });
  assert.deepEqual(plan.structuredPatch?.sections?.responsibilities, ['Parser already found this']);
  assert.deepEqual(plan.structuredPatch?.sections?.requirements, [
    '5+ years of experience with TypeScript and Node.js.',
  ]);
  assert.deepEqual(plan.structuredPatch?.sections?.preferred, ['Experience with Kubernetes.']);
  assert.equal(plan.structuredPatch?.sections?.physical, undefined);
  assert.ok(plan.promoted.includes('sections.requirements'));
  assert.ok(!plan.promoted.includes('sections.responsibilities'));
  assert.ok(plan.skipped.some((s) => s.field === 'sections.responsibilities' && s.reason === 'existing_items'));
  assert.ok(plan.skipped.some((s) => s.field === 'sections.physical' && s.reason === 'no_llm_items'));

  // An empty array counts as missing.
  const empty = planPromotions({
    structured: { sections: { responsibilities: [] } },
    llm: llm(),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(empty.structuredPatch?.sections?.responsibilities?.length, 2);
});

test('section items are deduped, non-empty and capped at 12', () => {
  const noisy = llm({
    sections: {
      responsibilities: [
        'A real item', 'a real item', '   ', '', 'Second item',
        ...Array.from({ length: 20 }, (_v, index) => `Item ${index}`),
      ],
    },
    skills: [],
  });
  const plan = planPromotions({ structured: null, llm: noisy, columns: EMPTY_COLUMNS });
  const items = plan.structuredPatch?.sections?.responsibilities ?? [];
  assert.equal(items.length, MAX_PROMOTED_SECTION_ITEMS);
  assert.equal(items[0], 'A real item');
  assert.equal(items.filter((item) => item.toLowerCase() === 'a real item').length, 1);
  assert.ok(items.every((item) => item.trim().length > 0));
});

test('fills facets.skills only when empty, deduped and capped at 8', () => {
  const noisy = llm({
    skills: ['TypeScript', 'typescript', 'SQL', 'Redis', 'Kafka', 'Docker', 'AWS', 'GCP', 'Go', 'Java'],
  });
  const plan = planPromotions({
    structured: { facets: { experience_min_years: 3, education_level: 'bachelor' } },
    llm: noisy,
    columns: EMPTY_COLUMNS,
  });
  const skills = plan.structuredPatch?.facets?.skills ?? [];
  assert.equal(skills.length, 8);
  assert.equal(skills[0], 'TypeScript');
  // Neighbouring facets survive verbatim.
  assert.equal(plan.structuredPatch?.facets?.experience_min_years, 3);
  assert.equal(plan.structuredPatch?.facets?.education_level, 'bachelor');

  const existing = planPromotions({
    structured: { facets: { skills: ['Parser skill'] } },
    llm: noisy,
    columns: EMPTY_COLUMNS,
  });
  assert.deepEqual(existing.structuredPatch?.facets?.skills, ['Parser skill']);
  assert.ok(!existing.promoted.includes('facets.skills'));
  assert.ok(existing.skipped.some((s) => s.field === 'facets.skills' && s.reason === 'existing_items'));
});

test('skills longer than 80 chars are dropped', () => {
  const long = llm({ skills: ['x'.repeat(81), 'TypeScript'] });
  const plan = planPromotions({ structured: null, llm: long, columns: EMPTY_COLUMNS });
  assert.deepEqual(plan.structuredPatch?.facets?.skills, ['TypeScript']);
});

test('workplace_type is written only when the column is empty, and normalised', () => {
  const remote = planPromotions({
    structured: null,
    llm: llm({
      meta: { ...llm().meta, workplace_mode: 'remote' },
      evidence: { ...llm().evidence, 'meta.workplace_mode': 'This is a fully remote role.' },
    }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(remote.columnPatch?.workplace_type, 'Remote');
  assert.equal(remote.evidencePatch?.fields && (remote.evidencePatch.fields as Record<string, { quote: string; source: string; status: string }>).workplace_type.quote,
    'This is a fully remote role.');

  const onsite = planPromotions({
    structured: null,
    llm: llm({
      meta: { ...llm().meta, workplace_mode: 'onsite' },
      evidence: { ...llm().evidence, 'meta.workplace_mode': 'This role is on-site in Austin, TX.' },
    }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(onsite.columnPatch?.workplace_type, 'Onsite');

  const existing = planPromotions({
    structured: null,
    llm: llm(),
    columns: { workplace_type: 'On-site', experience_min_years: null },
  });
  assert.equal(existing.columnPatch?.workplace_type, undefined);
  assert.ok(existing.skipped.some((s) => s.field === 'workplace_type' && s.reason === 'column_present'));
});

test('workplace_type without a verified quote is never written', () => {
  const noEvidence = planPromotions({
    structured: null,
    llm: llm({ evidence: {} }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(noEvidence.columnPatch, undefined);
  assert.ok(noEvidence.skipped.some((s) => s.field === 'workplace_type' && s.reason === 'no_evidence_quote'));

  const noMode = planPromotions({
    structured: null,
    llm: llm({ meta: { ...llm().meta, workplace_mode: null } }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(noMode.columnPatch?.workplace_type, undefined);
  assert.ok(!noMode.promoted.includes('workplace_type'));
  assert.ok(noMode.skipped.some((s) => s.field === 'workplace_type' && s.reason === 'no_verified_evidence'));
});

test('workplace quote must name the arrangement, not merely exist', () => {
  const mismatched = planPromotions({
    structured: null,
    llm: llm({
      meta: { ...llm().meta, workplace_mode: 'remote' },
      evidence: { ...llm().evidence, 'meta.workplace_mode': 'This role is hybrid, based in Austin, TX.' },
    }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(mismatched.columnPatch?.workplace_type, undefined);
  assert.ok(mismatched.skipped.some((s) => s.field === 'workplace_type' && s.reason === 'evidence_mismatch'));

  // An onboarding sentence is not a statement about the work arrangement.
  const onboarding = planPromotions({
    structured: null,
    llm: llm({
      meta: { ...llm().meta, workplace_mode: 'onsite' },
      evidence: {
        ...llm().evidence,
        'meta.workplace_mode': 'Your journey begins with an immersive, in-person onboarding experience.',
      },
    }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(onboarding.columnPatch?.workplace_type, undefined);
  assert.ok(onboarding.skipped.some((s) => s.field === 'workplace_type' && s.reason === 'evidence_mismatch'));
});

test('experience_min_years must be in range and appear in the quote', () => {  const ok = planPromotions({ structured: null, llm: llm(), columns: EMPTY_COLUMNS });
  assert.equal(ok.columnPatch?.experience_min_years, 5);

  const mismatched = planPromotions({
    structured: null,
    llm: llm({ meta: { ...llm().meta, min_years_exp: 7 } }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(mismatched.columnPatch?.experience_min_years, undefined);
  assert.ok(mismatched.skipped.some((s) => s.field === 'experience_min_years' && s.reason === 'number_not_in_quote'));

  const tooMany = planPromotions({
    structured: null,
    llm: llm({
      meta: { ...llm().meta, min_years_exp: 51 },
      evidence: { ...llm().evidence, 'meta.min_years_exp': '51+ years of experience' },
    }),
    columns: EMPTY_COLUMNS,
  });
  assert.equal(tooMany.columnPatch?.experience_min_years, undefined);
  assert.ok(tooMany.skipped.some((s) => s.field === 'experience_min_years' && s.reason === 'out_of_range'));

  const existing = planPromotions({
    structured: null,
    llm: llm(),
    columns: { workplace_type: null, experience_min_years: 2 },
  });
  assert.equal(existing.columnPatch?.experience_min_years, undefined);
  assert.ok(existing.skipped.some((s) => s.field === 'experience_min_years' && s.reason === 'column_present'));
});

test('sponsorship, salary, max years and lifecycle columns never reach a patch', () => {
  const plan = planPromotions({ structured: null, llm: llm(), columns: EMPTY_COLUMNS });
  const forbidden = [
    'sponsorship', 'sponsorship_status', 'salary_range', 'salary_min', 'salary_max',
    'experience_max_years', 'valid_through', 'is_active', 'is_closed', 'display_status',
    'last_seen_at', 'description', 'updated_at',
  ];
  const structuredKeys = Object.keys(plan.structuredPatch ?? {}).filter((key) => key !== 'llm');
  for (const key of forbidden) {
    assert.ok(!structuredKeys.includes(key), `structuredPatch leaked ${key}`);
    assert.ok(!Object.keys(plan.columnPatch ?? {}).includes(key), `columnPatch leaked ${key}`);
    assert.ok(!Object.keys((plan.evidencePatch?.fields ?? {}) as Record<string, unknown>).includes(key),
      `evidence leaked ${key}`);
    assert.ok(!plan.promoted.includes(key), `promoted leaked ${key}`);
  }
  // The only columns the module may write.
  assert.deepEqual(Object.keys(plan.columnPatch ?? {}).sort(), ['experience_min_years', 'workplace_type']);
});

test('field_evidence merge keeps existing fields and top-level keys', () => {
  const existing = {
    version: 2,
    source_type: 'official_ats',
    source_url: 'https://example.com/jobs/1',
    fields: {
      description: { status: 'verified', source: 'official_payload' },
      location: { status: 'pending_recheck', source: null },
    },
  };
  const plan = planPromotions({ structured: null, llm: llm(), columns: EMPTY_COLUMNS, fieldEvidence: existing });
  const merged = plan.evidencePatch as {
    version: number;
    source_type: string;
    fields: Record<string, { status: string; source: string; quote: string; verified_at: string }>;
  };
  assert.equal(merged.version, 2);
  assert.equal(merged.source_type, 'official_ats');
  assert.deepEqual(merged.fields.description, { status: 'verified', source: 'official_payload' });
  assert.deepEqual(merged.fields.location, { status: 'pending_recheck', source: null });
  assert.equal(merged.fields.workplace_type.status, 'verified');
  assert.equal(merged.fields.workplace_type.source, 'official_description');
  assert.equal(merged.fields.workplace_type.verified_at, '2026-12-09T00:00:00.000Z');
  assert.equal(merged.fields.experience_min_years.source, 'official_description');

  // Pure helper: same contract, and the input object is not mutated.
  const direct = mergeFieldEvidence({ fields: { a: 1 } }, {
    b: { quote: 'q', verifiedAt: '2026-12-09T00:00:00.000Z' },
  });
  assert.deepEqual((direct.fields as Record<string, unknown>).a, 1);
  assert.deepEqual(existing.fields.location, { status: 'pending_recheck', source: null });
});

test('promotion is idempotent: the second pass plans nothing', () => {
  const first = planPromotions({ structured: null, llm: llm(), columns: EMPTY_COLUMNS });
  assert.ok(first.structuredPatch);
  const applied: LlmPromotionStructured = {
    ...first.structuredPatch!,
    llm: llm(),
  };
  const second = planPromotions({
    structured: applied,
    llm: llm(),
    columns: {
      workplace_type: first.columnPatch?.workplace_type ?? null,
      experience_min_years: first.columnPatch?.experience_min_years ?? null,
    },
    fieldEvidence: first.evidencePatch,
  });
  assert.equal(second.structuredPatch, undefined);
  assert.equal(second.columnPatch, undefined);
  assert.equal(second.evidencePatch, undefined);
  assert.deepEqual(second.promoted, []);
  assert.ok(second.skipped.every((s) => s.reason !== 'no_llm_payload'));
});

test('no llm payload yields an empty plan with reasons', () => {
  const plan = planPromotions({ structured: { sections: { requirements: ['x'] } }, llm: null, columns: EMPTY_COLUMNS });
  assert.equal(plan.structuredPatch, undefined);
  assert.equal(plan.columnPatch, undefined);
  assert.equal(plan.evidencePatch, undefined);
  assert.deepEqual(plan.promoted, []);
  assert.ok(plan.skipped.length >= 4);
  assert.ok(plan.skipped.every((s) => s.reason === 'no_llm_payload'));
});

test('item_count / section_count keep the parser semantics after a fill', () => {
  const structured: LlmPromotionStructured = {
    sections: { benefits: ['Health insurance'] },
    item_count: 1,
    section_count: 1,
  };
  const plan = planPromotions({ structured, llm: llm(), columns: EMPTY_COLUMNS });
  assert.equal(plan.structuredPatch?.item_count, 5);
  assert.equal(plan.structuredPatch?.section_count, 4);
  assert.deepEqual(countStructuredSections({ responsibilities: ['a', 'b'], preferred: [], benefits: ['c'] }), {
    item_count: 3,
    section_count: 2,
  });
});

test('llm block is preserved verbatim in the structured patch', () => {
  const payload = llm();
  const plan = planPromotions({ structured: { llm: payload }, llm: payload, columns: EMPTY_COLUMNS });
  assert.deepEqual(plan.structuredPatch?.llm, payload);
  assert.equal(plan.structuredPatch?.llm?.input_hash, 'hash-a');
  assert.equal(plan.structuredPatch?.llm?.meta.salary_quote, '$150,000 to $180,000 per year');
});

test('planning does not mutate its inputs', () => {
  const structured: LlmPromotionStructured = { sections: { benefits: ['keep'] }, facets: {} };
  const payload = llm();
  const snapshot = JSON.stringify({ structured, payload });
  planPromotions({ structured, llm: payload, columns: EMPTY_COLUMNS });
  assert.equal(JSON.stringify({ structured, payload }), snapshot);
});

test('write guard and skip histogram stay additive-only', () => {
  assert.equal(isPromotableWrite({
    requirements_structured: {}, field_evidence: {},
    workplace_type: 'Remote', experience_min_years: 5,
  }), true);
  assert.equal(isPromotableWrite({ is_active: true }), false);
  assert.equal(isPromotableWrite({ sponsorship: 'yes' }), false);

  assert.equal(isLlmCurrent({ llm: llm() }, 'jd-llm-v1', 'hash-a'), true);
  assert.equal(isLlmCurrent({ llm: llm() }, 'jd-llm-v1', 'hash-b'), false);
  assert.equal(isLlmCurrent({ llm: llm() }, 'jd-llm-v2', 'hash-a'), false);
  assert.equal(isLlmCurrent(null, 'jd-llm-v1', 'hash-a'), false);

  const counts = summarizeSkips([
    planPromotions({ structured: null, llm: llm(), columns: EMPTY_COLUMNS }),
    planPromotions({ structured: null, llm: null, columns: EMPTY_COLUMNS }),
  ]);
  assert.equal(counts['workplace_type:column_present'], undefined);
  assert.equal(counts['workplace_type:no_llm_payload'], 1);
  assert.ok(Object.values(counts).every((count) => count > 0));
});

test('jd-llm-v2 replaces noisy parser sections and skills while leaving description intact', () => {
  const dirtyStructured: LlmPromotionStructured = {
    sections: {
      requirements: ['Skill: Account Management; SkillId: 300009040055285', 'to 24/7 Mission-Critical).'],
      responsibilities: ['Old marketing blurb paragraph'],
    },
    facets: {
      skills: ['processes', 'tooling'],
    },
    item_count: 3,
    section_count: 2,
  };
  const v2Payload = llm({
    version: 'jd-llm-v2',
    mode: 'v2',
    sections: {
      responsibilities: ['Lead enterprise cloud delivery engagements'],
      requirements: ['5+ years managing enterprise software delivery'],
    },
    skills: ['Python', 'SQL', 'AWS'],
  });

  const plan = planPromotions({
    structured: dirtyStructured,
    llm: v2Payload,
    columns: EMPTY_COLUMNS,
  });
  assert.deepEqual(plan.structuredPatch?.sections?.responsibilities, ['Lead enterprise cloud delivery engagements']);
  assert.deepEqual(plan.structuredPatch?.sections?.requirements, ['5+ years managing enterprise software delivery']);
  assert.deepEqual(plan.structuredPatch?.facets?.skills, ['Python', 'SQL', 'AWS']);
  assert.ok(plan.promoted.includes('sections.requirements'));
  assert.ok(plan.promoted.includes('facets.skills'));
  assert.equal(isPromotableWrite({ requirements_structured: plan.structuredPatch }), true);

  // Re-running with already-promoted v2 sections must be an idempotent no-op for sections/skills.
  const second = planPromotions({
    structured: plan.structuredPatch,
    llm: v2Payload,
    columns: { workplace_type: 'Hybrid', experience_min_years: 5 },
  });
  assert.deepEqual(second.promoted, []);
  assert.equal(second.structuredPatch, undefined);
});

console.log(`\n${passed} PASS, ${failures.length} FAIL`);
if (failures.length > 0) process.exitCode = 1;
