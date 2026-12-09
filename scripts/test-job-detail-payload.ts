import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { JOB_DETAIL_COLUMNS, JOB_DETAIL_COMPANY_JOIN, buildJobDetailPayload } from '@/lib/job-detail-payload';
import {
  detailLinkCheckMaxAgeHours,
  isJobDetailVerifyOnGetEnabled,
  verifyJobLink,
} from '@/lib/job-link-verify';
import { ExternalFetchError } from '@/lib/safe-external-fetch';

/* ------------------------------------------------------------ 列白名单 */

const detailColumns = JOB_DETAIL_COLUMNS.split(',');

// 内部检索列不该出现在详情白名单里。
for (const internal of ['ai_match_search', 'closure_evidence', 'dedupe_group_id', 'salary_annual_min', 'salary_annual_max']) {
  assert.equal(detailColumns.includes(internal), false, `详情白名单不应包含 ${internal}`);
}
// 详情页真正渲染的字段必须还在。
for (const kept of [
  'description',
  'requirements_structured',
  'salary_range',
  'valid_through',
  'sponsorship',
  'field_evidence',
]) {
  assert.equal(detailColumns.includes(kept), true, `详情白名单缺少 ${kept}`);
}
// company_info 是联表别名，不是列，单独校验。
assert.equal(JOB_DETAIL_COMPANY_JOIN.includes('company_info:company_config'), true);

/* -------------------------------------------------------- 字段门禁 + 瘦身 */

const description = `We are hiring a backend engineer. ${'Build reliable services. '.repeat(6)}`;

const rawRow: Record<string, unknown> = {
  id: 42,
  title: 'Backend Engineer',
  company: 'Acme',
  region: 'Berlin, DE',
  country_code: 'DE',
  direction: 'Engineering',
  description,
  // 未验证的薪资/截止日期不能出现在响应里。
  salary_range: '€80,000 - €95,000',
  salary_source: null,
  valid_through: '2026-12-31',
  deadline_source: null,
  location_source: 'official_payload',
  experience_min_years: 3,
  experience_text: '3+ years of experience',
  requirements_structured: null,
  field_evidence: {
    fields: {
      salary: {
        status: 'pending_recheck',
        source: null,
        evidence_url: 'https://example.com/jobs/42',
        verified_at: '2026-11-01T00:00:00.000Z',
        rejected_reason: '缺少可验证的官网字段来源',
      },
      location: {
        status: 'verified',
        source: 'official_payload',
        evidence_url: 'https://example.com/jobs/42',
        verified_at: '2026-11-01T00:00:00.000Z',
      },
    },
    version: 2,
    source_type: 'ats_lever',
  },
};

const payload = buildJobDetailPayload(rawRow);

assert.equal(payload.salary_range, null, '未验证薪资必须被门禁拦下');
assert.equal(payload.valid_through, null, '未验证截止日期必须被门禁拦下');
assert.equal(payload.region, 'Berlin, DE', '已验证地区应保留');
assert.equal(payload.experience_text, null, '有结构化经验数字时文本经验应去掉');
assert.equal('ai_match_search' in payload, false, '内部检索列不能凭空出现在响应里');

// field_evidence 只保留 status/source，不再重复 evidence_url / verified_at。
assert.deepEqual(payload.field_evidence, {
  fields: {
    salary: { status: 'pending_recheck', source: null },
    location: { status: 'verified', source: 'official_payload' },
  },
  version: 2,
  source_type: 'ats_lever',
});
assert.deepEqual(payload.field_quality, {
  source_type: 'ats_lever',
  fields: { salary: 'pending_recheck', location: 'verified' },
});

// 已验证薪资要能通过门禁。
const verifiedSalary = buildJobDetailPayload({
  ...rawRow,
  salary_range: '€80,000 - €95,000',
  salary_source: 'official_payload',
});
assert.equal(verifiedSalary.salary_range, '€80,000 - €95,000');

// 未验证或占位地区禁止伪造“未注明”；重复地名片段统一清洗；用工类型与列表同源。
const unverifiedRegion = buildJobDetailPayload({
  ...rawRow,
  region: '未注明',
  location_source: null,
  job_type: 'Internship',
});
assert.equal(unverifiedRegion.region, null, '未验证/占位地区不得回写未注明');
assert.equal(unverifiedRegion.region_verified, false);
assert.equal(unverifiedRegion.employment_kind, '实习');

const repeatedCity = buildJobDetailPayload({
  ...rawRow,
  region: 'Melbourne, Melbourne',
  location_source: 'official_payload',
  job_type: null,
  employment_type: null,
});
assert.equal(repeatedCity.region, 'Melbourne');
assert.equal(repeatedCity.region_verified, true);
assert.equal(repeatedCity.employment_kind, 'unknown');

// 有结构化分段且正文可用时，三个扁平文本列不再重复下发。
const structuredRow = {
  ...rawRow,
  requirements: 'Requirements text',
  responsibilities: 'Responsibilities text',
  nice_to_have: 'Nice to have text',
  requirements_structured: { sections: { requirements: ['Requirements text'] }, facets: { skills: [] } },
};
const deduped = buildJobDetailPayload(structuredRow);
assert.equal('requirements' in deduped, false);
assert.equal('responsibilities' in deduped, false);
assert.equal('nice_to_have' in deduped, false);
assert.ok(deduped.requirements_structured, '结构化分段本身必须保留');

// 正文缺失时保留扁平列：旧页空态和 JSON-LD 都靠它们兜底。
const noDescription = buildJobDetailPayload({ ...structuredRow, description: null });
assert.equal(noDescription.description, null);
assert.equal(noDescription.requirements, 'Requirements text');

// 没有结构化分段时也保留扁平列。
const flatOnly = buildJobDetailPayload({ ...structuredRow, requirements_structured: null });
assert.equal(flatOnly.requirements, 'Requirements text');

/* -------------------------------------------------- verify 的写入边界 */

type Write = { table: string; payload: Record<string, unknown> };

function fakeClient(existingRecord: Record<string, unknown> | null, writes: Write[]): SupabaseClient {
  const makeBuilder = (table: string) => {
    let operation: 'select' | 'update' = 'select';
    let payload: Record<string, unknown> = {};
    const api = {
      select() {
        operation = 'select';
        return api;
      },
      update(value: Record<string, unknown>) {
        operation = 'update';
        payload = value;
        return api;
      },
      eq() {
        return api;
      },
      maybeSingle() {
        if (operation === 'select') return Promise.resolve({ data: existingRecord, error: null });
        return Promise.resolve({ data: null, error: null });
      },
      then(resolve: (value: { data: unknown; error: unknown }) => unknown) {
        if (operation === 'update') writes.push({ table, payload });
        return Promise.resolve({ data: null, error: null }).then(resolve);
      },
    };
    return api;
  };
  return { from: (table: string) => makeBuilder(table) } as unknown as SupabaseClient;
}

const job = {
  id: 42,
  job_url: 'https://example.com/jobs/42',
  company: 'Acme',
  description,
  requirements: null,
  responsibilities: null,
  experience_min_years: 3,
  experience_max_years: null,
  experience_text: null,
  region: 'Berlin, DE',
  posted_at: '2026-11-01T00:00:00.000Z',
  source_system: 'collector_feed',
};

const healthyPage = { title: 'Backend Engineer', content: 'body', url: job.job_url, httpStatus: 200 };

async function verifyWrites() {
// dryRun：一次写都没有。
{
  const writes: Write[] = [];
  const result = await verifyJobLink(fakeClient(null, writes), job, {
    dryRun: true,
    force: true,
    fetcher: async () => healthyPage,
  });
  assert.equal(writes.length, 0, 'dryRun 不允许写库');
  assert.equal(result.availability, 'valid');
  assert.equal(result.persisted, false);
}

// 有效链接：只写链接状态，不碰岗位行。
{
  const writes: Write[] = [];
  await verifyJobLink(fakeClient(null, writes), job, {
    force: true,
    fetcher: async () => healthyPage,
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'job_sync_records');
  assert.equal(writes[0].payload.availability_status, 'valid');
}

// 410：写链接状态 + 下架岗位（上下架规则保持不变）。
{
  const writes: Write[] = [];
  const result = await verifyJobLink(fakeClient(null, writes), job, {
    force: true,
    fetcher: async () => {
      throw new ExternalFetchError('目标页面显示岗位已关闭', 422, 410);
    },
  });
  assert.equal(result.jobClosed, true);
  assert.deepEqual(writes.map((write) => write.table), ['job_sync_records', 'jobs_v3']);
  assert.equal(writes[1].payload.is_active, false);
  assert.equal(writes[1].payload.is_closed, true);
  assert.equal(typeof writes[1].payload.updated_at, 'string');
}

// 404 首次：只记录失败，不下架。
{
  const writes: Write[] = [];
  const result = await verifyJobLink(fakeClient(null, writes), job, {
    force: true,
    fetcher: async () => {
      throw new ExternalFetchError('not found', 404, 404);
    },
  });
  assert.equal(result.closed, false);
  assert.equal(writes.some((write) => write.table === 'jobs_v3'), false);
  assert.equal(result.failures, 1);
}

// 404 第二次：沿用旧的二连规则，才下架。
{
  const writes: Write[] = [];
  const result = await verifyJobLink(
    fakeClient({ last_link_checked_at: null, link_check_failures: 1 }, writes),
    job,
    {
      force: true,
      fetcher: async () => {
        throw new ExternalFetchError('not found', 404, 404);
      },
    },
  );
  assert.equal(result.jobClosed, true);
}

// 30s 内重复调用复用已有结论，不打外网也不写库。
{
  const writes: Write[] = [];
  let fetched = 0;
  const result = await verifyJobLink(
    fakeClient({
      last_link_checked_at: new Date().toISOString(),
      last_link_status: 200,
      link_check_failures: 0,
      availability_status: 'valid',
      link_health: 'healthy',
    }, writes),
    job,
    {
      minIntervalMs: 30_000,
      fetcher: async () => {
        fetched += 1;
        return healthyPage;
      },
    },
  );
  assert.equal(result.cached, true);
  assert.equal(fetched, 0, '缓存窗口内不应打外网');
  assert.equal(writes.length, 0);
}
}

/* ------------------------------------------------------------- 开关默认值 */

assert.equal(isJobDetailVerifyOnGetEnabled({}), false, 'GET 写副作用默认关闭');
assert.equal(isJobDetailVerifyOnGetEnabled({ JOBS_DETAIL_VERIFY_ON_GET: '1' }), true);
assert.equal(isJobDetailVerifyOnGetEnabled({ JOBS_DETAIL_VERIFY_ON_GET: 'true' }), true);
assert.equal(detailLinkCheckMaxAgeHours({}), 6);
assert.equal(detailLinkCheckMaxAgeHours({ JOBS_DETAIL_LINK_CHECK_MAX_AGE_HOURS: '0.5' }), 1);
assert.equal(detailLinkCheckMaxAgeHours({ JOBS_DETAIL_LINK_CHECK_MAX_AGE_HOURS: '999' }), 168);
assert.equal(detailLinkCheckMaxAgeHours({ JOBS_DETAIL_LINK_CHECK_MAX_AGE_HOURS: '168' }), 168);

verifyWrites()
  .then(() => console.log('job-detail-payload/verify tests passed'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
