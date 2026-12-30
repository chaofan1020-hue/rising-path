import assert from 'node:assert/strict';
import {
  buildDiversityPoolKey,
  findDominantCompaniesInBlock,
  getDiversifiedPoolCached,
  interleavePagesByCompany,
  resetDiversityPoolCacheForTests,
} from '@/lib/job-page-diversity';

function runTest(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`PASS: ${name}`))
    .catch((err) => {
      console.error(`FAIL: ${name}`);
      throw err;
    });
}

async function main() {
  await runTest('eliminates single-company domination across pages 1..5 with zero duplicates', () => {
    // Simulate a realistic batch-synced catalog where Santander has 120 rows,
    // Gartner has 60 rows, plus 18 other Tier-S companies with 10 rows each (360 rows total).
    type Row = { id: number; company: string };
    const raw: Row[] = [];
    let id = 1;
    for (let i = 0; i < 120; i += 1) raw.push({ id: id++, company: 'Santander' });
    for (let i = 0; i < 60; i += 1) raw.push({ id: id++, company: 'Gartner' });
    for (let c = 1; c <= 18; c += 1) {
      for (let i = 0; i < 10; i += 1) raw.push({ id: id++, company: `Company-${c}` });
    }

    const interleaved = interleavePagesByCompany(raw, 20, 2);
    assert.equal(interleaved.length, raw.length);

    // Zero duplicate IDs across the entire pool
    const idSet = new Set(interleaved.map((r) => r.id));
    assert.equal(idSet.size, raw.length);

    // Pages 1..10 (first 200 rows) must each have >= 10 distinct companies and <= 2 per company
    for (let page = 0; page < 10; page += 1) {
      const slice = interleaved.slice(page * 20, (page + 1) * 20);
      const byCompany = new Map<string, number>();
      for (const r of slice) byCompany.set(r.company, (byCompany.get(r.company) ?? 0) + 1);
      assert.ok(
        byCompany.size >= 10,
        `page ${page + 1} expected >= 10 distinct companies, got ${byCompany.size}`,
      );
      for (const [co, cnt] of byCompany.entries()) {
        assert.ok(cnt <= 2, `page ${page + 1} company ${co} exceeded cap=2 (got ${cnt})`);
      }
    }

    // Even when only 2 companies remain in the tail, they alternate instead of clumping
    const tail = interleaved.slice(200, 240);
    let maxRun = 1;
    let curRun = 1;
    for (let i = 1; i < tail.length; i += 1) {
      if (tail[i].company === tail[i - 1].company) {
        curRun += 1;
        maxRun = Math.max(maxRun, curRun);
      } else {
        curRun = 1;
      }
    }
    assert.ok(maxRun <= 2, `expected alternating tail, got consecutive run of ${maxRun}`);
  });

  await runTest('handles narrow filters with only 3 companies gracefully without dropping rows', () => {
    const raw = [
      ...Array.from({ length: 15 }, (_, i) => ({ id: i + 1, company: 'Google' })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: i + 101, company: 'Meta' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: i + 201, company: 'Stripe' })),
    ];
    const out = interleavePagesByCompany(raw, 20, 2);
    assert.equal(out.length, 30);
    assert.equal(new Set(out.map((r) => r.id)).size, 30);
    // First 6 slots must be strictly interleaved across all 3 companies
    const firstSix = out.slice(0, 6).map((r) => r.company);
    assert.deepEqual(firstSix, ['Google', 'Meta', 'Stripe', 'Google', 'Meta', 'Stripe']);
  });

  await runTest('detects dominant companies only when distinct employer count is too low', () => {
    const dominated = [
      ...Array.from({ length: 80 }, () => ({ company: 'Santander' })),
      ...Array.from({ length: 40 }, () => ({ company: 'Verizon' })),
      { company: 'Visa' },
    ];
    assert.deepEqual(findDominantCompaniesInBlock(dominated, 12, 15), ['Santander', 'Verizon']);

    const healthy = Array.from({ length: 15 }, (_, i) => ({ company: `Employer-${i}` }));
    assert.deepEqual(findDominantCompaniesInBlock(healthy, 12, 15), []);
  });

  await runTest('shares cached block across pages 1..50 via offset-independent pool key', async () => {
    resetDiversityPoolCacheForTests();
    const p1 = new URLSearchParams('limit=40&summary=1&lite=1&fold=1&offset=0');
    const p2 = new URLSearchParams('limit=40&summary=1&lite=1&fold=1&offset=40&page=3');
    assert.equal(buildDiversityPoolKey(p1, 0), buildDiversityPoolKey(p2, 0));
    assert.notEqual(buildDiversityPoolKey(p1, 0), buildDiversityPoolKey(p1, 1));

    let calls = 0;
    const key = buildDiversityPoolKey(p1, 0);
    const a = await getDiversifiedPoolCached(key, async () => {
      calls += 1;
      return { rows: [1, 2, 3] };
    });
    const b = await getDiversifiedPoolCached(key, async () => {
      calls += 1;
      return { rows: [4, 5, 6] };
    });
    assert.equal(calls, 1);
    assert.deepEqual(a, b);
  });

  console.log('ALL JOB PAGE DIVERSITY TESTS PASSED');
}

void main();
