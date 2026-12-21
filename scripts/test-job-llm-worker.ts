import assert from 'node:assert/strict';

import {
  llmEnrichmentWorkerEnabled,
  runJobLlmEnrichmentCycle,
} from '../src/lib/job-llm-worker';

interface MockRow {
  id: number;
  is_active: boolean;
  is_closed: boolean;
  description: string | null;
  requirements_structured: Record<string, unknown> | null;
  field_evidence: Record<string, unknown> | null;
  workplace_type: string | null;
  experience_min_years: number | null;
}

function makeMockClient(rows: MockRow[]) {
  const updates: Array<{ id: number; payload: Record<string, unknown> }> = [];

  const from = (_table: string) => {
    const filters: Array<(row: MockRow) => boolean> = [];
    let selectCols = '';
    let singleMode = false;
    let pendingUpdate: Record<string, unknown> | null = null;
    let limitCount = rows.length;

    const builder: Record<string, unknown> = {
      select(cols: string) {
        selectCols = cols;
        return builder;
      },
      update(payload: Record<string, unknown>) {
        pendingUpdate = payload;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((row) => (row as unknown as Record<string, unknown>)[col] === val);
        if (pendingUpdate) {
          return builder;
        }
        return builder;
      },
      not(col: string, _op: string, _val: unknown) {
        filters.push((row) => (row as unknown as Record<string, unknown>)[col] !== null);
        return builder;
      },
      neq(col: string, val: unknown) {
        filters.push((row) => (row as unknown as Record<string, unknown>)[col] !== val);
        return builder;
      },
      order() {
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        singleMode = true;
        return exec();
      },
      then(resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) {
        return exec().then(resolve, reject);
      },
    };

    async function exec() {
      const matched = rows.filter((row) => filters.every((fn) => fn(row)));
      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
          updates.push({ id: row.id, payload: { ...pendingUpdate } });
        }
        return { data: matched, error: null };
      }
      const sliced = matched.slice(0, limitCount).map((row) => {
        if (selectCols === 'requirements_structured,field_evidence') {
          return {
            requirements_structured: structuredClone(row.requirements_structured),
            field_evidence: structuredClone(row.field_evidence),
          };
        }
        return structuredClone(row);
      });
      return { data: singleMode ? sliced[0] ?? null : sliced, error: null };
    }

    return builder;
  };

  return { client: { from } as unknown as NonNullable<Parameters<typeof runJobLlmEnrichmentCycle>[0]>['client'], updates };
}

async function main() {
  // 1. Disabled states (D10 / Q1-2: disabled by default, requires explicit opt-in)
  assert.deepEqual(llmEnrichmentWorkerEnabled({ JOBS_LLM_ENRICH_ENABLED: 'false', DASHSCOPE_API_KEY: 'k' }), {
    enabled: false,
    reason: 'disabled_by_env',
  });
  assert.deepEqual(llmEnrichmentWorkerEnabled({}), {
    enabled: false,
    reason: 'disabled_by_default',
  });
  assert.deepEqual(llmEnrichmentWorkerEnabled({ DASHSCOPE_API_KEY: 'test-key' }), {
    enabled: false,
    reason: 'disabled_by_default',
  });
  assert.deepEqual(llmEnrichmentWorkerEnabled({ JOBS_LLM_ENRICH_ENABLED: 'true' }), {
    enabled: false,
    reason: 'missing_dashscope_key',
  });
  assert.deepEqual(llmEnrichmentWorkerEnabled({ JOBS_LLM_ENRICH_ENABLED: 'true', DASHSCOPE_API_KEY: 'test-key' }), {
    enabled: true,
  });

  const disabledRes = await runJobLlmEnrichmentCycle({ env: { DASHSCOPE_API_KEY: 'test-key' } });
  assert.equal(disabledRes.enabled, false);
  assert.equal(disabledRes.skipped_reason, 'disabled_by_default');

  // 2. End-to-end mock cycle: strips dirty Oracle metadata, replaces noisy regex sections, never writes description/lifecycle
  const rows: MockRow[] = [
    {
      id: 101,
      is_active: true,
      is_closed: false,
      description: [
        '<p>Lead cloud architecture and distributed Python pipelines at Acme Corp.</p>',
        '<p>Skill: Account Management; SkillId: 300009040055285; SectionId: 300000014032001</p>',
        '<p>Requires 3+ years of experience with Python and AWS.</p>',
        '<p>This is a hybrid role based in Austin, TX.</p>',
      ].join('\n'),
      requirements_structured: {
        sections: {
          requirements: ['Skill: Account Management; SkillId: 300009040055285'],
        },
        item_count: 1,
        section_count: 1,
      },
      field_evidence: { version: 1, fields: { salary: { status: 'verified', source: 'official' } } },
      workplace_type: null,
      experience_min_years: null,
    },
    {
      id: 102,
      is_active: true,
      is_closed: false,
      description: [
        'Accounting Manager | DigitalOcean',
        '- Blog',
        '- Docs',
        '- Careers',
        '- Get Support',
        '- Products',
        'Build, deploy, and scale cloud compute resources.',
      ].join('\n'),
      requirements_structured: null,
      field_evidence: null,
      workplace_type: null,
      experience_min_years: null,
    },
  ];

  let fetchCalls = 0;
  let capturedPromptBody = '';
  const mockFetch: typeof fetch = async (_input, init) => {
    fetchCalls += 1;
    capturedPromptBody = String(init?.body ?? '');
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: {
                value: 'Lead cloud architecture and distributed Python pipelines at Acme Corp.',
                evidence: 'Lead cloud architecture and distributed Python pipelines at Acme Corp.',
              },
              sections: {
                responsibilities: [{
                  value: 'Lead cloud architecture and Python pipelines.',
                  evidence: 'Lead cloud architecture and distributed Python pipelines at Acme Corp.',
                }],
                requirements: [{
                  value: '3+ years of experience with Python and AWS.',
                  evidence: 'Requires 3+ years of experience with Python and AWS.',
                }],
              },
              skills: [
                { value: 'Python', evidence: 'Python and AWS' },
                { value: 'AWS', evidence: 'Python and AWS' },
              ],
              meta: {
                workplace_mode: { value: 'hybrid', evidence: 'This is a hybrid role based in Austin, TX.' },
                experience_band: { value: 'mid', evidence: 'Requires 3+ years of experience' },
                min_years_exp: { value: 3, evidence: 'Requires 3+ years of experience' },
                salary_quote: null,
                start_term: null,
                visa_statement: null,
              },
            }),
          },
        }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const { client, updates } = makeMockClient(rows);
  const firstRun = await runJobLlmEnrichmentCycle({
    client,
    batchSize: 5,
    concurrency: 2,
    env: { JOBS_LLM_ENRICH_ENABLED: 'true', DASHSCOPE_API_KEY: 'test-key' },
    fetchImpl: mockFetch,
  });

  assert.equal(firstRun.enabled, true);
  assert.equal(firstRun.selected, 1);
  assert.equal(firstRun.extracted, 1);
  assert.equal(firstRun.promoted, 1);
  assert.equal(firstRun.written, 1);
  assert.equal(firstRun.failed, 0);
  assert.equal(fetchCalls, 1);
  assert.ok(!capturedPromptBody.includes('SkillId:'), 'Dirty Oracle SkillId must be stripped before LLM call');

  assert.equal(updates.length, 1);
  const patch = updates[0].payload;
  assert.equal('description' in patch, false, 'Worker must never touch description');
  assert.equal('is_active' in patch, false, 'Worker must never touch lifecycle columns');
  assert.equal(patch.workplace_type, 'Hybrid');
  assert.equal(patch.experience_min_years, 3);
  const reqStructured = patch.requirements_structured as Record<string, unknown>;
  assert.deepEqual((reqStructured.sections as Record<string, unknown>).requirements, [
    '3+ years of experience with Python and AWS.',
  ]);
  assert.deepEqual((reqStructured.facets as Record<string, unknown>).skills, ['Python', 'AWS']);

  // Second run with same body hash must skip without another LLM call
  const secondRun = await runJobLlmEnrichmentCycle({
    client,
    batchSize: 5,
    env: { JOBS_LLM_ENRICH_ENABLED: 'true', DASHSCOPE_API_KEY: 'test-key' },
    fetchImpl: mockFetch,
  });
  assert.equal(secondRun.selected, 0);
  assert.equal(fetchCalls, 1);

  console.log('test-job-llm-worker: all assertions passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

