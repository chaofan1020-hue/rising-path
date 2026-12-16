/**
 * R-1g 复核表离线测试（node:assert，纯离线、不读生产库）。
 *
 * 覆盖：
 * - CSV BOM / CRLF / 引号 / 字段内逗号与换行往返；
 * - 空白复核表：已填 0、待复核、不产出最终人工 precision；
 * - 合成填充数据：逐画像与合计 precision、p3 空集 n/a、分母口径；
 * - 枚举校验、重复行、缺失行、新增行、错 generation、机器列篡改；
 * - 表内签名 vs 命令行签名、未填完时不得产出最终数字；
 * - gold 复核表单独统计、不进入人工 precision 分母。
 *
 * Usage: pnpm exec tsx scripts/test-ai-match-review-table.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  GOLD_REVIEW_HEADER,
  ReviewValidationError,
  TOP30_REVIEW_HEADER,
  emptyCategoryCounts,
  goldReviewKey,
  parseCsvRecords,
  serializeReviewCsv,
  top30ReviewKey,
  validateAndImportReview,
  type CategoryCounts,
  type ImportReviewOptions,
  type MachineCategory,
  type ReviewManifest,
  type ReviewManifestGoldProfile,
  type ReviewManifestGoldRow,
  type ReviewManifestTop30Profile,
  type ReviewManifestTop30Row,
} from './lib/ai-match-review-table';

const GENERATION = 'r1g-test-generation-0001';
const TEMP_PREFIX = 'r1g-review-test-';

const PROFILE_LABELS: Record<string, string> = {
  p1: 'Profile One',
  p2: 'Profile Two',
  p3: 'Empty Profile',
};

interface TopFixture {
  profile: string;
  position: number;
  job_id: string;
  machine_category: MachineCategory;
  title: string;
  company: string;
  region: string;
  direction: string;
  job_type: string;
  experience_min_years: string;
  experience_max_years: string;
  experience_text: string;
  created_at: string;
  machine_c_subtype: string;
  machine_reason: string;
  machine_in_gold: string;
  machine_queue_verdict: string;
  machine_role_family: string;
  machine_stage_track: string;
  machine_recency_rank: string;
}

const TOP_FIXTURES: TopFixture[] = [
  {
    profile: 'p1',
    position: 1,
    job_id: '101',
    machine_category: 'A',
    title: 'Software Engineer, Backend',
    company: 'Acme, Inc.',
    region: 'New York, NY',
    direction: 'SDE',
    job_type: '校招',
    experience_min_years: '0',
    experience_max_years: '2',
    experience_text: '0-2 years',
    created_at: '2026-12-01T00:00:00Z',
    machine_c_subtype: '',
    machine_reason: 'in effective gold',
    machine_in_gold: 'true',
    machine_queue_verdict: 'gold',
    machine_role_family: 'engineering',
    machine_stage_track: 'entry',
    machine_recency_rank: '1',
  },
  {
    profile: 'p1',
    position: 2,
    job_id: '102',
    machine_category: 'B',
    title: 'Data "Ops" Analyst, Intern',
    company: 'Beta, Co.',
    region: 'Remote, United States',
    direction: 'DATA',
    job_type: '校招',
    experience_min_years: '0',
    experience_max_years: '2',
    experience_text: '0-2 years',
    created_at: '2026-12-02T00:00:00Z',
    machine_c_subtype: '',
    machine_reason: 'passes gate; newer than gold',
    machine_in_gold: 'false',
    machine_queue_verdict: 'uncertain',
    machine_role_family: 'data',
    machine_stage_track: 'entry',
    machine_recency_rank: '2',
  },
  {
    profile: 'p2',
    position: 1,
    job_id: '201',
    machine_category: 'C',
    title: 'Marketing Manager',
    company: 'Gamma Ltd',
    region: 'London, United Kingdom',
    direction: 'MKT',
    job_type: '社招',
    experience_min_years: '3',
    experience_max_years: '8',
    experience_text: '3-8 years',
    created_at: '2026-12-03T00:00:00Z',
    machine_c_subtype: 'C-role',
    machine_reason: 'role mismatch: "manager" title',
    machine_in_gold: 'false',
    machine_queue_verdict: 'disputed',
    machine_role_family: 'marketing',
    machine_stage_track: 'experienced',
    machine_recency_rank: '3',
  },
];

interface GoldFixture {
  profile: string;
  job_id: string;
  title: string;
  company: string;
  region: string;
  queue_verdict: string;
  in_gold: 'true' | 'false';
  row_source: string;
  gold_role_family: string;
  gold_role_subfamily: string;
  role_match: string;
  stage_match: string;
  region_match: string;
  stage_track: string;
  region_market: string;
  region_evidence: string;
  reason: string;
  recency_rank: string;
  in_universe_window: string;
}

const GOLD_FIXTURES: GoldFixture[] = [
  {
    profile: 'p1',
    job_id: '101',
    title: 'Software Engineer, Backend',
    company: 'Acme, Inc.',
    region: 'New York, NY',
    queue_verdict: 'gold',
    in_gold: 'true',
    row_source: 'effective_gold',
    gold_role_family: 'engineering',
    gold_role_subfamily: 'software',
    role_match: 'true',
    stage_match: 'true',
    region_match: 'true',
    stage_track: 'entry',
    region_market: 'us',
    region_evidence: 'New York, NY -> us',
    reason: 'in effective gold',
    recency_rank: '1',
    in_universe_window: 'true',
  },
  {
    profile: 'p1',
    job_id: '102',
    title: 'Data "Ops" Analyst, Intern',
    company: 'Beta, Co.',
    region: 'Remote, United States',
    queue_verdict: 'uncertain',
    in_gold: 'false',
    row_source: 'boundary_uncertain',
    gold_role_family: 'data',
    gold_role_subfamily: 'analytics',
    role_match: 'true',
    stage_match: 'true',
    region_match: 'true',
    stage_track: 'entry',
    region_market: 'us',
    region_evidence: 'Remote, United States -> us',
    reason: 'JD says 5+ years but field says 2',
    recency_rank: '2',
    in_universe_window: 'true',
  },
  {
    profile: 'p2',
    job_id: '201',
    title: 'Marketing Manager',
    company: 'Gamma Ltd',
    region: 'London, United Kingdom',
    queue_verdict: 'disputed',
    in_gold: 'false',
    row_source: 'boundary_disputed',
    gold_role_family: 'marketing',
    gold_role_subfamily: '',
    role_match: 'true',
    stage_match: 'false',
    region_match: 'true',
    stage_track: 'experienced',
    region_market: 'uk',
    region_evidence: 'London, United Kingdom -> uk',
    reason: 'senior title',
    recency_rank: '3',
    in_universe_window: 'true',
  },
];

const TOP_KEYS = TOP_FIXTURES.map((fixture) => top30ReviewKey(
  GENERATION,
  fixture.profile,
  fixture.job_id,
  fixture.position,
));
const GOLD_KEYS = GOLD_FIXTURES.map((fixture) => goldReviewKey(
  GENERATION,
  fixture.profile,
  fixture.job_id,
));

function topObject(fixture: TopFixture): Record<string, string> {
  return {
    review_key: top30ReviewKey(GENERATION, fixture.profile, fixture.job_id, fixture.position),
    generation_id: GENERATION,
    profile: fixture.profile,
    profile_label: PROFILE_LABELS[fixture.profile] ?? fixture.profile,
    position: String(fixture.position),
    job_id: fixture.job_id,
    title: fixture.title,
    company: fixture.company,
    region: fixture.region,
    direction: fixture.direction,
    job_type: fixture.job_type,
    experience_min_years: fixture.experience_min_years,
    experience_max_years: fixture.experience_max_years,
    experience_text: fixture.experience_text,
    created_at: fixture.created_at,
    machine_category: fixture.machine_category,
    machine_c_subtype: fixture.machine_c_subtype,
    machine_reason: fixture.machine_reason,
    machine_in_gold: fixture.machine_in_gold,
    machine_queue_verdict: fixture.machine_queue_verdict,
    machine_role_family: fixture.machine_role_family,
    machine_stage_track: fixture.machine_stage_track,
    machine_recency_rank: fixture.machine_recency_rank,
    review_verdict: '',
    review_notes: '',
    reviewer: '',
    reviewed_at: '',
  };
}

function goldObject(fixture: GoldFixture): Record<string, string> {
  return {
    review_key: goldReviewKey(GENERATION, fixture.profile, fixture.job_id),
    generation_id: GENERATION,
    profile: fixture.profile,
    job_id: fixture.job_id,
    title: fixture.title,
    company: fixture.company,
    region: fixture.region,
    queue_verdict: fixture.queue_verdict,
    in_gold: fixture.in_gold,
    row_source: fixture.row_source,
    gold_role_family: fixture.gold_role_family,
    gold_role_subfamily: fixture.gold_role_subfamily,
    role_match: fixture.role_match,
    stage_match: fixture.stage_match,
    region_match: fixture.region_match,
    stage_track: fixture.stage_track,
    region_market: fixture.region_market,
    region_evidence: fixture.region_evidence,
    reason: fixture.reason,
    recency_rank: fixture.recency_rank,
    in_universe_window: fixture.in_universe_window,
    review_verdict: '',
    review_notes: '',
    reviewer: '',
    reviewed_at: '',
  };
}

function rowsFromObjects(
  header: readonly string[],
  objects: Array<Record<string, string>>,
): string[][] {
  return objects.map((object) => header.map((name) => object[name] ?? ''));
}

function baseTopRows(): string[][] {
  return rowsFromObjects(TOP30_REVIEW_HEADER, TOP_FIXTURES.map(topObject));
}

function baseGoldRows(): string[][] {
  return rowsFromObjects(GOLD_REVIEW_HEADER, GOLD_FIXTURES.map(goldObject));
}

function cloneRows(rows: string[][]): string[][] {
  return rows.map((row) => [...row]);
}

function setCell(
  rows: string[][],
  header: readonly string[],
  reviewKey: string,
  field: string,
  value: string,
): void {
  const keyIndex = header.indexOf('review_key');
  const fieldIndex = header.indexOf(field);
  assert.ok(keyIndex >= 0 && fieldIndex >= 0, `未知列：${field}`);
  const row = rows.find((candidate) => candidate[keyIndex] === reviewKey);
  assert.ok(row, `找不到 review_key=${reviewKey}`);
  row[fieldIndex] = value;
}

function buildManifest(): ReviewManifest {
  const categoryByProfile = new Map<string, CategoryCounts>();
  const topProfiles: ReviewManifestTop30Profile[] = Object.keys(PROFILE_LABELS)
    .sort()
    .map((id) => {
      const counts = emptyCategoryCounts();
      categoryByProfile.set(id, counts);
      return {
        id,
        label: PROFILE_LABELS[id],
        count: 0,
        category_counts: counts,
        rule_pass_precision: null,
      };
    });
  const totalCounts = emptyCategoryCounts();
  const topRows: ReviewManifestTop30Row[] = TOP_FIXTURES.map((fixture) => {
    const counts = categoryByProfile.get(fixture.profile);
    assert.ok(counts);
    counts[fixture.machine_category] += 1;
    totalCounts[fixture.machine_category] += 1;
    return {
      review_key: top30ReviewKey(GENERATION, fixture.profile, fixture.job_id, fixture.position),
      profile: fixture.profile,
      position: fixture.position,
      job_id: fixture.job_id,
      machine_category: fixture.machine_category,
    };
  });
  for (const profile of topProfiles) {
    const counts = categoryByProfile.get(profile.id) ?? emptyCategoryCounts();
    const count = counts.A + counts.B + counts.C + counts.D;
    profile.count = count;
    profile.category_counts = counts;
    profile.rule_pass_precision = count > 0 ? (counts.A + counts.B) / count : null;
  }
  const totalTop = TOP_FIXTURES.length;

  const goldProfiles: ReviewManifestGoldProfile[] = Object.keys(PROFILE_LABELS)
    .sort()
    .map((id) => {
      const rows = GOLD_FIXTURES.filter((fixture) => fixture.profile === id);
      const effective = rows.filter((fixture) => fixture.row_source === 'effective_gold').length;
      return {
        id,
        label: PROFILE_LABELS[id],
        count: rows.length,
        effective_gold_count: effective,
        boundary_count: rows.length - effective,
      };
    });
  const goldRows: ReviewManifestGoldRow[] = GOLD_FIXTURES.map((fixture) => ({
    review_key: goldReviewKey(GENERATION, fixture.profile, fixture.job_id),
    profile: fixture.profile,
    job_id: fixture.job_id,
    queue_verdict: fixture.queue_verdict,
    in_gold: fixture.in_gold === 'true',
    row_source: fixture.row_source,
  }));
  const queueVerdictCounts: Record<string, number> = {};
  const rowSourceCounts: Record<string, number> = {};
  for (const fixture of GOLD_FIXTURES) {
    queueVerdictCounts[fixture.queue_verdict] = (queueVerdictCounts[fixture.queue_verdict] ?? 0) + 1;
    rowSourceCounts[fixture.row_source] = (rowSourceCounts[fixture.row_source] ?? 0) + 1;
  }

  return {
    schema: 'ai-match-r1g-review-manifest-v1',
    generation_id: GENERATION,
    exported_at: '2026-12-16T00:00:00.000Z',
    scoring_engine: 'v2',
    top: 30,
    sources: {
      profiles: 'scripts/fixtures/ai-match-eval/profiles.json',
      snapshot: 'scripts/fixtures/ai-match-eval/r1f/snapshot-v8-6000.json',
      gold: 'scripts/fixtures/ai-match-eval/r1f/gold-set.json',
    },
    fixtures: {
      profiles_generated_at: null,
      snapshot_generated_at: null,
      gold_generated_at: null,
      gold_annotation: 'rule-seeded-v2',
    },
    top30: {
      count: totalTop,
      category_counts: totalCounts,
      rule_pass_precision: totalTop > 0 ? (totalCounts.A + totalCounts.B) / totalTop : null,
      profiles: topProfiles,
      rows: topRows,
    },
    gold_review: {
      count: GOLD_FIXTURES.length,
      effective_gold_count: GOLD_FIXTURES.filter((fixture) => fixture.row_source === 'effective_gold').length,
      boundary_count: GOLD_FIXTURES.filter((fixture) => fixture.row_source !== 'effective_gold').length,
      queue_verdict_counts: queueVerdictCounts,
      row_source_counts: rowSourceCounts,
      profiles: goldProfiles,
      rows: goldRows,
    },
    files: {},
    notes: [],
  };
}

const MANIFEST = buildManifest();

function importRaw(
  tempDir: string,
  top30Csv: string,
  goldCsv: string,
  signature?: ImportReviewOptions['signature'],
): ReturnType<typeof validateAndImportReview> {
  writeFileSync(join(tempDir, 'top30-review.csv'), top30Csv, 'utf8');
  writeFileSync(join(tempDir, 'gold-review.csv'), goldCsv, 'utf8');
  return validateAndImportReview({
    top30Csv: readFileSync(join(tempDir, 'top30-review.csv'), 'utf8'),
    goldCsv: readFileSync(join(tempDir, 'gold-review.csv'), 'utf8'),
    manifest: MANIFEST,
    signature,
  });
}

function importRows(
  tempDir: string,
  topRows: string[][],
  goldRows: string[][],
  signature?: ImportReviewOptions['signature'],
): ReturnType<typeof validateAndImportReview> {
  return importRaw(
    tempDir,
    serializeReviewCsv(TOP30_REVIEW_HEADER, topRows),
    serializeReviewCsv(GOLD_REVIEW_HEADER, goldRows),
    signature,
  );
}

function expectValidationError(operation: () => unknown, needles: string[]): ReviewValidationError {
  let caught: unknown;
  try {
    operation();
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof ReviewValidationError)) {
    throw new Error(`应抛出 ReviewValidationError，实际：${String(caught)}`);
  }
  for (const needle of needles) {
    assert.ok(
      caught.errors.some((message) => message.includes(needle)),
      `错误信息应包含 ${JSON.stringify(needle)}；实际：\n${caught.errors.join('\n')}`,
    );
  }
  return caught;
}

function occurrences(csvText: string, reviewKey: string): Array<{ line: number; fields: string[] }> {
  return parseCsvRecords(csvText)
    .slice(1)
    .filter((record) => record.fields[0] === reviewKey);
}

function lineOfFirst(csvText: string, reviewKey: string): number {
  const matches = occurrences(csvText, reviewKey);
  assert.ok(matches.length > 0, `CSV 中找不到 ${reviewKey}`);
  return matches[0].line;
}

function testCsvCodec(): void {
  const header = ['a', 'b', 'c', 'd'];
  const rows = [
    ['plain', 'with, comma', 'with "quote"\nand newline', ''],
    [' padded ', 'crlf\r\ninside', '"already quoted"', 'x'],
  ];
  const csv = serializeReviewCsv(header, rows);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV 必须带 UTF-8 BOM');
  assert.ok(csv.includes('\r\n'), 'CSV 必须使用 CRLF 记录分隔');
  const parsed = parseCsvRecords(csv);
  assert.deepEqual(parsed[0].fields, header);
  assert.deepEqual(parsed[1].fields, rows[0]);
  assert.deepEqual(parsed[2].fields, rows[1]);

  const lfOnly = '\uFEFFa,b\r\n"x,y","line1\nline2"\r\n';
  const parsedLf = parseCsvRecords(lfOnly);
  assert.deepEqual(parsedLf[1].fields, ['x,y', 'line1\nline2']);

  let quoteError: unknown;
  try {
    parseCsvRecords('a,b\n"unterminated,1\n');
  } catch (error) {
    quoteError = error;
  }
  assert.ok(quoteError instanceof ReviewValidationError, '未闭合引号应报错');
  assert.ok(quoteError.errors[0]?.includes('第 2 行'), '引号错误应带行号');
  console.log('PASS CSV BOM/CRLF/引号/换行往返');
}

function testBlankTable(tempDir: string): void {
  const blankTop = baseTopRows();
  const blankGold = baseGoldRows();
  const humanFields = ['review_verdict', 'review_notes', 'reviewer', 'reviewed_at'] as const;
  for (const row of blankTop) {
    for (const field of humanFields) {
      assert.equal(row[TOP30_REVIEW_HEADER.indexOf(field)], '', `空白表人工列 ${field} 必须为空`);
    }
  }
  const report = importRows(tempDir, blankTop, blankGold);
  assert.equal(report.ok, true);
  assert.equal(report.top30.total.filled, 0);
  assert.equal(report.top30.total.pending, 3);
  assert.equal(report.top30.pending_rows, 3);
  assert.equal(report.top30.all_rows_filled, false);
  assert.equal(report.top30.final_precision_ready, false);
  assert.equal(report.top30.final_precision_at_30, null);
  assert.equal(report.top30.total.human_precision_at_30, null);
  assert.ok(report.top30.final_precision_blockers.some((blocker) => blocker.includes('待复核')));

  const p3 = report.top30.profiles.find((profile) => profile.id === 'p3');
  assert.ok(p3, '应存在空集画像 p3');
  assert.equal(p3.count, 0);
  assert.equal(p3.is_empty, true);
  assert.equal(p3.coverage, null);
  assert.equal(p3.human_precision_at_30, null);
  assert.equal(p3.verdict_counts['合格'], 0);
  const p3Machine = report.top30.machine.profiles.find((profile) => profile.id === 'p3');
  assert.ok(p3Machine);
  assert.equal(p3Machine.count, 0);
  assert.equal(p3Machine.rule_pass_precision, null);
  assert.equal(report.top30.machine.total.rule_pass_precision, 2 / 3);
  assert.equal(report.top30.machine.profiles.find((profile) => profile.id === 'p1')?.rule_pass_precision, 1);
  assert.equal(report.top30.machine.profiles.find((profile) => profile.id === 'p2')?.rule_pass_precision, 0);
  assert.equal(report.top30.total.count, 3, '空集画像不得进入分母');

  assert.equal(report.gold_review.reviewed, 0);
  assert.equal(report.gold_review.pending, 3);
  assert.equal(report.gold_review.confirmed, 0);
  assert.equal(report.gold_review.removed, 0);
  console.log('PASS 空白复核表：0 已填 / 待复核 / 不产出最终 precision / p3 n/a');
}

function fillAllTop(rows: string[][]): void {
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'review_verdict', '合格');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'review_notes', '硬条件与职级均符合');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'reviewer', '复核人甲');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'reviewed_at', '2026-12-16');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[1], 'review_verdict', '硬条件不符');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[1], 'review_notes', '地区/硬条件不符');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[1], 'reviewer', '复核人甲');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[1], 'reviewed_at', '2026-12-16');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_verdict', '仅职级未证明');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_notes', '职级证据不足');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'reviewer', '复核人甲');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'reviewed_at', '2026-12-16');
}

function fillVerdictsOnly(rows: string[][]): void {
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'review_verdict', '合格');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[1], 'review_verdict', '硬条件不符');
  setCell(rows, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_verdict', '仅职级未证明');
}

function testFilledTable(tempDir: string): void {
  const filled = baseTopRows();
  fillAllTop(filled);
  const report = importRows(tempDir, filled, baseGoldRows());
  assert.equal(report.top30.all_rows_filled, true);
  assert.equal(report.top30.final_precision_ready, true);
  assert.equal(report.top30.final_precision_at_30, 1 / 3);
  assert.equal(report.top30.total.human_precision_at_30, 1 / 3);
  assert.equal(report.top30.total.verdict_counts['合格'], 1);
  assert.equal(report.top30.total.verdict_counts['硬条件不符'], 1);
  assert.equal(report.top30.total.verdict_counts['仅职级未证明'], 1);
  assert.equal(report.top30.total.coverage, 1);
  assert.equal(report.top30.profiles.find((profile) => profile.id === 'p1')?.human_precision_at_30, 1 / 2);
  assert.equal(report.top30.profiles.find((profile) => profile.id === 'p2')?.human_precision_at_30, 0);
  assert.equal(report.top30.profiles.find((profile) => profile.id === 'p3')?.human_precision_at_30, null);
  assert.equal(report.top30.profiles.find((profile) => profile.id === 'p3')?.coverage, null);
  assert.equal(report.top30.signature.via_table, true);
  assert.equal(report.top30.signature.via_cli, false);
  assert.equal(report.top30.signature.reviewer, '复核人甲');
  assert.equal(report.top30.final_precision_blockers.length, 0);
  assert.equal(report.gold_review.reviewed, 0, 'gold 未填不影响 top30 的人工 precision');
  console.log('PASS 合成填充：人工 precision 逐画像/合计 + p3 空集 n/a + 分母口径');
}

function testNewlineAndLfImport(tempDir: string): void {
  const filled = baseTopRows();
  fillAllTop(filled);
  setCell(
    filled,
    TOP30_REVIEW_HEADER,
    TOP_KEYS[0],
    'review_notes',
    '第一行说明\n第二行, 含逗号和 "引号"',
  );
  const topCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, filled);
  const goldCsv = serializeReviewCsv(GOLD_REVIEW_HEADER, baseGoldRows());
  const report = importRaw(tempDir, topCsv, goldCsv);
  assert.equal(report.top30.final_precision_ready, true, '引号内换行应能往返并被接受');
  assert.equal(report.top30.total.filled, 3);

  const noBomLf = topCsv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const noBomGold = goldCsv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lfReport = importRaw(tempDir, noBomLf, noBomGold);
  assert.equal(lfReport.top30.final_precision_ready, true, '无 BOM + LF 换行的 CSV 也应被接受');
  console.log('PASS 字段内换行/引号往返；无 BOM + LF 输入兼容');
}

function testGoldReview(tempDir: string): void {
  const filled = baseTopRows();
  fillAllTop(filled);
  const gold = baseGoldRows();
  setCell(gold, GOLD_REVIEW_HEADER, GOLD_KEYS[0], 'review_verdict', '合格');
  setCell(gold, GOLD_REVIEW_HEADER, GOLD_KEYS[1], 'review_verdict', '仅职级未证明');
  const partial = importRows(tempDir, filled, gold);
  assert.equal(partial.gold_review.reviewed, 2);
  assert.equal(partial.gold_review.pending, 1);
  assert.equal(partial.gold_review.coverage, 2 / 3);
  assert.equal(partial.gold_review.confirmed, 1);
  assert.equal(partial.gold_review.removed, 1);
  assert.equal(partial.gold_review.in_gold.total, 1);
  assert.equal(partial.gold_review.in_gold.confirmed_keep, 1);
  assert.equal(partial.gold_review.in_gold.removed, 0);
  assert.equal(partial.gold_review.boundary.total, 2);
  assert.equal(partial.gold_review.boundary.reviewed, 1);
  assert.equal(partial.gold_review.boundary.removed, 1);
  assert.equal(partial.gold_review.boundary.confirmed_accept, 0);
  assert.equal(partial.gold_review.by_row_source.length, 3);
  assert.equal(partial.top30.final_precision_at_30, 1 / 3, 'gold 复核不改变人工 precision 分母/数值');
  assert.equal(partial.top30.total.count, 3);

  setCell(gold, GOLD_REVIEW_HEADER, GOLD_KEYS[2], 'review_verdict', '硬条件不符');
  const complete = importRows(tempDir, filled, gold);
  assert.equal(complete.gold_review.reviewed, 3);
  assert.equal(complete.gold_review.coverage, 1);
  assert.equal(complete.gold_review.confirmed, 1);
  assert.equal(complete.gold_review.removed, 2);
  assert.equal(complete.gold_review.boundary.removed, 2);
  console.log('PASS gold 复核表：已复核/确认/移除计数，不进入人工 precision 分母');
}

function testSignatureGate(tempDir: string): void {
  const filled = baseTopRows();
  fillVerdictsOnly(filled);
  const noSignature = importRows(tempDir, filled, baseGoldRows());
  assert.equal(noSignature.top30.all_rows_filled, true);
  assert.equal(noSignature.top30.signature.valid, false);
  assert.equal(noSignature.top30.final_precision_ready, false);
  assert.equal(noSignature.top30.final_precision_at_30, null);
  assert.ok(noSignature.top30.final_precision_blockers.some((blocker) => blocker.includes('--reviewer')));
  assert.ok(noSignature.top30.final_precision_blockers.some((blocker) => blocker.includes('reviewer 缺失')));

  const signed = importRows(tempDir, filled, baseGoldRows(), {
    reviewer: '签名复核人',
    reviewedAt: '2026-12-16',
  });
  assert.equal(signed.top30.final_precision_ready, true);
  assert.equal(signed.top30.final_precision_at_30, 1 / 3);
  assert.equal(signed.top30.signature.via_cli, true);
  assert.equal(signed.top30.signature.via_table, false);
  assert.equal(signed.top30.signature.reviewer, '签名复核人');

  expectValidationError(
    () => importRows(tempDir, filled, baseGoldRows(), { reviewer: '只有复核人', reviewedAt: '' }),
    ['同时提供'],
  );
  expectValidationError(
    () => importRows(tempDir, filled, baseGoldRows(), { reviewer: '签名复核人', reviewedAt: '2026/12/16' }),
    ['不是合法的日期'],
  );

  const incomplete = baseTopRows();
  fillAllTop(incomplete);
  setCell(incomplete, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_verdict', '');
  const pending = importRows(tempDir, incomplete, baseGoldRows(), {
    reviewer: '签名复核人',
    reviewedAt: '2026-12-16',
  });
  assert.equal(pending.top30.all_rows_filled, false);
  assert.equal(pending.top30.pending_rows, 1);
  assert.equal(pending.top30.final_precision_ready, false);
  assert.equal(pending.top30.final_precision_at_30, null);
  assert.equal(pending.top30.total.human_precision_at_30, null);
  assert.ok(pending.top30.final_precision_blockers.some((blocker) => blocker.includes('1/3 行待复核')));
  console.log('PASS 签名门槛：未填完/未签名只报待复核进度；命令行签名与表内签名均可用');
}

function testValidationErrors(tempDir: string): void {
  const filled = baseTopRows();
  fillAllTop(filled);

  // 枚举非法（带行号）
  const badEnum = cloneRows(filled);
  setCell(badEnum, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_verdict', '待定');
  const enumCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, badEnum);
  const enumLine = lineOfFirst(enumCsv, TOP_KEYS[2]);
  expectValidationError(
    () => importRows(tempDir, badEnum, baseGoldRows()),
    [`第 ${enumLine} 行`, 'review_verdict', '不合法'],
  );

  // reviewed_at 非法（带行号）
  const badDate = cloneRows(filled);
  setCell(badDate, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'reviewed_at', '16/12/2026');
  const badDateCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, badDate);
  const badDateLine = lineOfFirst(badDateCsv, TOP_KEYS[0]);
  expectValidationError(
    () => importRows(tempDir, badDate, baseGoldRows()),
    [`第 ${badDateLine} 行`, 'reviewed_at', '不是合法的日期'],
  );

  // 重复行
  const duplicate = cloneRows(filled);
  duplicate.push([...duplicate[0]]);
  const dupCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, duplicate);
  const dupMatches = occurrences(dupCsv, TOP_KEYS[0]);
  assert.equal(dupMatches.length, 2);
  expectValidationError(
    () => importRows(tempDir, duplicate, baseGoldRows()),
    [
      `第 ${dupMatches[1].line} 行`,
      'review_key 重复',
      `首次出现在第 ${dupMatches[0].line} 行`,
    ],
  );

  // 缺失行
  const missing = cloneRows(filled);
  const missingIndex = missing.findIndex((row) => row[0] === TOP_KEYS[1]);
  assert.ok(missingIndex >= 0);
  missing.splice(missingIndex, 1);
  expectValidationError(
    () => importRows(tempDir, missing, baseGoldRows()),
    ['缺少 manifest 中的行', TOP_KEYS[1]],
  );

  // 新增行
  const extra = cloneRows(filled);
  const newKey = `${GENERATION}|p2|201|2`;
  setCell(extra, TOP30_REVIEW_HEADER, TOP_KEYS[2], 'review_key', newKey);
  setCell(extra, TOP30_REVIEW_HEADER, newKey, 'position', '2');
  const extraCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, extra);
  const extraLine = lineOfFirst(extraCsv, newKey);
  expectValidationError(
    () => importRows(tempDir, extra, baseGoldRows()),
    [`第 ${extraLine} 行`, '新增/未知行', newKey],
  );

  // 错 generation（列）
  const wrongGeneration = cloneRows(filled);
  setCell(wrongGeneration, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'generation_id', 'wrong-generation');
  const wrongGenCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, wrongGeneration);
  const wrongGenLine = lineOfFirst(wrongGenCsv, TOP_KEYS[0]);
  expectValidationError(
    () => importRows(tempDir, wrongGeneration, baseGoldRows()),
    [`第 ${wrongGenLine} 行`, 'generation_id="wrong-generation"', GENERATION],
  );

  // 错 generation（review_key 前缀）
  const wrongKeyPrefix = cloneRows(filled);
  const badKey = `${GENERATION}-other|p1|101|1`;
  setCell(wrongKeyPrefix, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'review_key', badKey);
  const wrongKeyCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, wrongKeyPrefix);
  const wrongKeyLine = lineOfFirst(wrongKeyCsv, badKey);
  expectValidationError(
    () => importRows(tempDir, wrongKeyPrefix, baseGoldRows()),
    [`第 ${wrongKeyLine} 行`, 'generation 前缀', '新增/未知行'],
  );

  // 机器参考列被改
  const tampered = cloneRows(filled);
  setCell(tampered, TOP30_REVIEW_HEADER, TOP_KEYS[0], 'machine_category', 'D');
  const tamperedCsv = serializeReviewCsv(TOP30_REVIEW_HEADER, tampered);
  const tamperedLine = lineOfFirst(tamperedCsv, TOP_KEYS[0]);
  expectValidationError(
    () => importRows(tempDir, tampered, baseGoldRows()),
    [`第 ${tamperedLine} 行`, 'machine_category', '被改动'],
  );

  // header 被改 / 列数不对
  const wrongHeader = serializeReviewCsv(
    TOP30_REVIEW_HEADER.map((name) => (name === 'review_verdict' ? 'verdict' : name)),
    filled,
  );
  expectValidationError(
    () => importRaw(
      tempDir,
      wrongHeader,
      serializeReviewCsv(GOLD_REVIEW_HEADER, baseGoldRows()),
    ),
    ['第 1 行', '表头不匹配', 'review_verdict'],
  );

  // gold 重复行（带行号）
  const goldDuplicate = baseGoldRows();
  goldDuplicate.push([...goldDuplicate[0]]);
  const goldDupCsv = serializeReviewCsv(GOLD_REVIEW_HEADER, goldDuplicate);
  const goldDupMatches = occurrences(goldDupCsv, GOLD_KEYS[0]);
  expectValidationError(
    () => importRows(tempDir, filled, goldDuplicate),
    ['gold-review.csv', `第 ${goldDupMatches[1].line} 行`, 'review_key 重复'],
  );

  // gold 缺失行
  const goldMissing = baseGoldRows();
  goldMissing.splice(1, 1);
  expectValidationError(
    () => importRows(tempDir, filled, goldMissing),
    ['gold-review.csv', '缺少 manifest 中的行', GOLD_KEYS[1]],
  );

  console.log('PASS 校验：枚举/日期/重复/缺失/新增/错 generation/机器列篡改/表头，错误带行号');
}

function main(): void {
  testCsvCodec();
  const tempDir = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  try {
    testBlankTable(tempDir);
    testFilledTable(tempDir);
    testNewlineAndLfImport(tempDir);
    testGoldReview(tempDir);
    testSignatureGate(tempDir);
    testValidationErrors(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  console.log('全部 R-1g 复核表离线测试通过。');
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
}
