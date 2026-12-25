import assert from 'node:assert/strict';

import {
  buildOracleHcmDetailUrl,
  greenhouseEnrichmentWorkerEnabled,
  runGreenhouseDescriptionEnrichmentCycle,
} from '../src/lib/job-greenhouse-enrichment-worker';

interface MockRow {
  id: number;
  is_active: boolean;
  is_closed: boolean;
  job_url: string | null;
  external_job_id: string | null;
  source_key: string | null;
  description: string | null;
  field_evidence: Record<string, unknown> | null;
  requirements_structured: Record<string, unknown> | null;
  requirements_structured_at: string | null;
  requirements_parser_version: string | null;
  updated_at?: string;
}

function makeMockClient(rows: MockRow[]) {
  const updates: Array<{ id: number; payload: Record<string, unknown> }> = [];

  const from = (_table: string) => {
    const filters: Array<(row: MockRow) => boolean> = [];
    let pendingUpdate: Record<string, unknown> | null = null;
    let limitCount = rows.length;

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      update(payload: Record<string, unknown>) {
        pendingUpdate = payload;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((row) => (row as unknown as Record<string, unknown>)[col] === val);
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((row) => (row as unknown as Record<string, unknown>)[col] === val);
        return builder;
      },
      ilike(col: string, pattern: string) {
        const clean = pattern.toLowerCase();
        filters.push((row) => {
          const v = (row as unknown as Record<string, unknown>)[col];
          if (typeof v !== 'string') return false;
          const lower = v.toLowerCase();
          if (clean.startsWith('%') && clean.endsWith('%')) {
            return lower.includes(clean.slice(1, -1));
          }
          if (clean.endsWith('%')) {
            return lower.startsWith(clean.slice(0, -1));
          }
          return lower === clean;
        });
        return builder;
      },
      or(expr: string) {
        const clauses = expr.split(',').map((part) => part.trim()).filter(Boolean);
        filters.push((row) => clauses.some((clause) => {
          const m = /^([^.]+)\.ilike\.(.+)$/i.exec(clause);
          if (!m) return false;
          const v = (row as unknown as Record<string, unknown>)[m[1]];
          if (typeof v !== 'string') return false;
          const lower = v.toLowerCase();
          const clean = m[2].toLowerCase();
          if (clean.startsWith('%') && clean.endsWith('%')) return lower.includes(clean.slice(1, -1));
          if (clean.endsWith('%')) return lower.startsWith(clean.slice(0, -1));
          return lower === clean;
        }));
        return builder;
      },
      order() {
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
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
      return {
        data: matched.slice(0, limitCount).map((row) => structuredClone(row)),
        error: null,
      };
    }

    return builder;
  };

  return {
    client: { from } as unknown as NonNullable<Parameters<typeof runGreenhouseDescriptionEnrichmentCycle>[0]>['client'],
    updates,
  };
}

async function main() {
  // 1. Feature flag checks
  assert.deepEqual(greenhouseEnrichmentWorkerEnabled({}), { enabled: true });
  assert.deepEqual(greenhouseEnrichmentWorkerEnabled({ JOBS_GH_ENRICH_ENABLED: 'false' }), {
    enabled: false,
    reason: 'disabled_by_env',
  });
  const disabledResult = await runGreenhouseDescriptionEnrichmentCycle({
    env: { JOBS_GH_ENRICH_ENABLED: '0' },
  });
  assert.equal(disabledResult.enabled, false);
  assert.equal(disabledResult.skipped_reason, 'disabled_by_env');

  // 2. End-to-end mock cycle: fills official body, handles 404 without closing, isolates network errors
  const rows: MockRow[] = [
    {
      id: 694329,
      is_active: true,
      is_closed: false,
      job_url: 'https://job-boards.greenhouse.io/altentechnologyusa/jobs/5322393007',
      external_job_id: 'greenhouse:altentechnologyusa:5322393007',
      source_key: 'greenhouse:altentechnologyusa',
      description: null,
      field_evidence: { version: 1, fields: { location: { status: 'verified' } } },
      requirements_structured: { item_count: 0 },
      requirements_structured_at: '2026-12-10T00:00:00Z',
      requirements_parser_version: 'v1',
    },
    {
      id: 694330,
      is_active: true,
      is_closed: false,
      job_url: 'https://job-boards.greenhouse.io/goneco/jobs/999000111',
      external_job_id: 'greenhouse:goneco:999000111',
      source_key: 'greenhouse:goneco',
      description: null,
      field_evidence: null,
      requirements_structured: null,
      requirements_structured_at: null,
      requirements_parser_version: null,
    },
    {
      id: 694331,
      is_active: true,
      is_closed: false,
      job_url: 'https://job-boards.greenhouse.io/errorco/jobs/888000222',
      external_job_id: 'greenhouse:errorco:888000222',
      source_key: 'greenhouse:errorco',
      description: null,
      field_evidence: null,
      requirements_structured: null,
      requirements_structured_at: null,
      requirements_parser_version: null,
    },
    {
      id: 694395,
      is_active: true,
      is_closed: false,
      job_url: 'https://micron.wd1.myworkdayjobs.com/External/job/Fab-10NX-Singapore/Senior-Photomask-Coordinator-Engineer_JR117278',
      external_job_id: '/job/Fab-10NX-Singapore/Senior-Photomask-Coordinator-Engineer_JR117278',
      source_key: null,
      description: null,
      field_evidence: null,
      requirements_structured: null,
      requirements_structured_at: null,
      requirements_parser_version: null,
    },
  ];

  const { client, updates } = makeMockClient(rows);
  const validBodyHtml =
    '<p>ALTEN Technology USA is seeking a Mechanical Design Engineer in Columbus, Ohio.</p>'
    + '<ul><li>Design electro-mechanical assemblies in SolidWorks and review manufacturing drawings.</li>'
    + '<li>Collaborate with cross-functional engineering teams on prototyping and validation.</li></ul>';

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/altentechnologyusa/jobs/5322393007')) {
      return new Response(JSON.stringify({ title: 'Mechanical Design Engineer', content: validBodyHtml }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/goneco/jobs/999000111')) {
      return new Response('Not Found', { status: 404 });
    }
    if (url.includes('micron.wd1.myworkdayjobs.com/wday/cxs/')) {
      return new Response('Challenge', { status: 429 });
    }
    if (url.includes('wd1.myworkdaysite.com/wday/cxs/micron/External/job/')) {
      return new Response(
        JSON.stringify({
          jobPostingInfo: {
            jobDescription:
              '<p>Micron Technology is hiring a Senior Photomask Coordinator Engineer in Singapore to coordinate mask operations and vendor quality.</p>'
              + '<ul><li>Manage mask tape-out schedules and engineering change orders across fab teams.</li></ul>',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error('simulated network failure');
  };

  const result = await runGreenhouseDescriptionEnrichmentCycle({
    client,
    fetchImpl: mockFetch,
    now: () => '2026-12-10T04:00:00.000Z',
  });

  assert.equal(result.enabled, true);
  assert.equal(result.scanned, 3);
  assert.equal(result.enriched, 1);
  assert.equal(result.not_found, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.workday_scanned, 1);
  assert.equal(result.workday_enriched, 1);
  assert.equal(updates.length, 2);
  assert.equal(updates[0].id, 694329);
  assert.equal(updates[1].id, 694395);
  assert.ok(String(updates[1].payload.description).includes('Micron Technology is hiring'));
  assert.ok(String(updates[0].payload.description).includes('Mechanical Design Engineer'));
  assert.equal(updates[0].payload.requirements_parser_version, 'native-v2');
  assert.equal(updates[0].payload.requirements_structured_at, '2026-12-10T04:00:00.000Z');
  assert.ok(updates[0].payload.requirements_structured && typeof updates[0].payload.requirements_structured === 'object');
  const oracleUrl = buildOracleHcmDetailUrl('https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/jobsearch/job/312455');
  assert.equal(
    oracleUrl,
    'https://eeho.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById%3BId%3D%22312455%22%2CsiteNumber%3Djobsearch',
  );
  assert.equal(buildOracleHcmDetailUrl('https://example.com/jobs/123'), null);
  const { buildWorkdayCxsDetailUrl } = await import('../src/lib/safe-external-fetch');
  assert.equal(
    buildWorkdayCxsDetailUrl('https://wd3.myworkdaysite.com/recruiting/mdlz/External/job/Ennis-Texas-United-States/Role_R-185372'),
    'https://wd3.myworkdaysite.com/wday/cxs/mdlz/External/job/Ennis-Texas-United-States/Role_R-185372',
  );
  const evFields = (updates[0].payload.field_evidence as { fields: Record<string, Record<string, unknown>> }).fields;
  assert.equal(evFields.description.status, 'verified');
  assert.equal(evFields.description.source, 'official_payload');
  assert.equal(evFields.location.status, 'verified');

  // Lifecycle columns must never be touched (especially on 404 or network error)
  for (const row of rows) {
    assert.equal(row.is_active, true);
    assert.equal(row.is_closed, false);
  }
  assert.equal('is_active' in updates[0].payload, false);
  assert.equal('is_closed' in updates[0].payload, false);

  console.log('job-greenhouse-enrichment-worker: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
