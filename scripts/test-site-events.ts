import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildBehaviorInsertRows,
  normalizeBehaviorEventItem,
  normalizeEventMeta,
  normalizePositiveInt,
  normalizePositiveJobId,
  normalizeSearchQuery,
  normalizeSiteEventName,
} from '@/lib/site-events';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('validates allowed behavior event names and rejects unknown names', () => {
  assert.equal(normalizeSiteEventName('job_search'), 'job_search');
  assert.equal(normalizeSiteEventName('apply_click'), 'apply_click');
  assert.equal(normalizeSiteEventName('web_vitals'), 'web_vitals');
  assert.equal(normalizeSiteEventName('auth_prompt'), 'auth_prompt');
  assert.equal(normalizeSiteEventName('arbitrary_injection'), null);
  assert.equal(normalizeSiteEventName(''), null);
});

runTest('normalizes search queries, numeric bounds, and event metadata safely', () => {
  assert.equal(normalizeSearchQuery('  Software   Engineer  '), 'software engineer');
  assert.equal(normalizeSearchQuery('   '), null);
  assert.equal(normalizePositiveInt(1250.4, 60_000), 1250);
  assert.equal(normalizePositiveInt(-10, 60_000), null);
  assert.equal(normalizePositiveInt(999_999, 60_000), null);
  assert.equal(normalizePositiveJobId(1067054), 1067054);
  assert.equal(normalizePositiveJobId(0), null);
  assert.equal(normalizePositiveJobId(12.5), null);

  const meta = normalizeEventMeta({
    trigger: 'favorite',
    filters: 3,
    isZero: true,
    nested: { bad: 1 },
    'bad key!': 'ignored_chars_stripped',
  });
  assert.equal(meta.trigger, 'favorite');
  assert.equal(meta.filters, 3);
  assert.equal(meta.isZero, true);
  assert.equal('nested' in meta, false);
});

runTest('normalizes full behavior event payloads and blocks /admin paths', () => {
  assert.equal(normalizeBehaviorEventItem({ eventName: 'job_view', path: '/admin/students' }), null);

  const search = normalizeBehaviorEventItem({
    eventName: 'job_search',
    path: '/app#jobs',
    searchQuery: '  Quant Intern  ',
    resultCount: 0,
    meta: { country: 'US', kind: '实习' },
  });
  assert.ok(search);
  assert.equal(search.searchQuery, 'quant intern');
  assert.equal(search.resultCount, 0);
  assert.equal(search.meta.country, 'US');

  const apply = normalizeBehaviorEventItem({
    eventName: 'apply_click',
    path: '/app#jobs',
    jobId: 1045227,
    companyName: 'Google',
    jobCountry: 'us',
    employmentKind: '全职',
    meta: { host: 'careers.google.com' },
  });
  assert.ok(apply);
  assert.equal(apply.jobId, 1045227);
  assert.equal(apply.companyName, 'Google');
  assert.equal(apply.jobCountry, 'US');

  const rum = normalizeBehaviorEventItem({
    eventName: 'web_vitals',
    path: '/',
    ttfbMs: 412,
    fcpMs: 1280,
    lcpMs: 2150,
    domReadyMs: 1620,
  });
  assert.ok(rum);
  assert.equal(rum.ttfbMs, 412);
  assert.equal(rum.lcpMs, 2150);

  const rows = buildBehaviorInsertRows({
    events: [search, apply, rum],
    eventDate: '2026-12-29',
    rawVisitorId: 'v_testvisitor123',
    rawSessionId: 's_testsession123',
    userId: null,
    geo: { countryCode: 'US', countryName: '美国', regionName: null, cityName: '纽约' },
    deviceType: 'desktop',
  });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].visitor_key.length, 32);
  assert.equal(rows[0].session_id, 's_testsession123');
  assert.equal(rows[1].company_name, 'Google');
  assert.equal(rows[2].fcp_ms, 1280);
});

runTest('migration 0217 enforces RLS, behavior rollups, attribution RPC, 180d prune & rollback', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/0217_site_behavior_events_and_attribution.sql'),
    'utf8',
  );
  assert.match(sql, /create table if not exists public\.site_behavior_events/i);
  assert.match(sql, /alter table public\.site_behavior_events enable row level security/i);
  assert.match(sql, /create table if not exists public\.site_behavior_daily/i);
  assert.match(sql, /create table if not exists public\.student_acquisition_attribution/i);
  assert.match(sql, /create or replace function public\.record_student_attribution/i);
  assert.match(sql, /create or replace function public\.rollup_site_behavior_daily/i);
  assert.match(sql, /delete from public\.site_behavior_events where event_date < v_cutoff/i);

  const rollbackSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/rollback_0217_site_behavior_events_and_attribution.sql'),
    'utf8',
  );
  assert.match(rollbackSql, /drop table if exists public\.student_acquisition_attribution/i);
  assert.match(rollbackSql, /drop table if exists public\.site_behavior_daily/i);
  assert.match(rollbackSql, /drop table if exists public\.site_behavior_events/i);
});

console.log('ALL SITE EVENTS TESTS PASSED');
