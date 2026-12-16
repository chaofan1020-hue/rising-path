/**
 * R-1g 人工复核表：共享 schema、CSV 编解码、导入校验与统计。
 *
 * 这里是纯函数模块（不读文件、不连数据库、不调用打分器），供
 * `scripts/export-ai-match-review.ts`、`scripts/import-ai-match-review.ts`
 * 与 `scripts/test-ai-match-review-table.ts` 共用，保证导出与导入不会各写
 * 一套列名 / 枚举 / 键格式。
 *
 * 关键口径：
 * - 人工列只由复核人填写；导出时一律留空，导入时也绝不根据机器类别推导
 *   人工 verdict。
 * - 人工枚举只有三个：合格 / 硬条件不符 / 仅职级未证明（空 = 待复核）。
 * - “人工 precision@30” 只在所有必填 top30 行都填完、且复核人/日期已签名
 *   （命令行签名参数，或表内 reviewer/reviewed_at 全部非空）时才产出；
 *   否则只输出待复核进度，并明确标注“部分样本，不作 R-1 闸门”。
 */

export const TOP30_REVIEW_HEADER = [
  'review_key',
  'generation_id',
  'profile',
  'profile_label',
  'position',
  'job_id',
  'title',
  'company',
  'region',
  'direction',
  'job_type',
  'experience_min_years',
  'experience_max_years',
  'experience_text',
  'created_at',
  'machine_category',
  'machine_c_subtype',
  'machine_reason',
  'machine_in_gold',
  'machine_queue_verdict',
  'machine_role_family',
  'machine_stage_track',
  'machine_recency_rank',
  'review_verdict',
  'review_notes',
  'reviewer',
  'reviewed_at',
] as const;

export const GOLD_REVIEW_HEADER = [
  'review_key',
  'generation_id',
  'profile',
  'job_id',
  'title',
  'company',
  'region',
  'queue_verdict',
  'in_gold',
  'row_source',
  'gold_role_family',
  'gold_role_subfamily',
  'role_match',
  'stage_match',
  'region_match',
  'stage_track',
  'region_market',
  'region_evidence',
  'reason',
  'recency_rank',
  'in_universe_window',
  'review_verdict',
  'review_notes',
  'reviewer',
  'reviewed_at',
] as const;

export const REVIEW_VERDICTS = ['合格', '硬条件不符', '仅职级未证明'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export const REVIEW_VERDICT_SET: ReadonlySet<string> = new Set(REVIEW_VERDICTS);

export const MACHINE_CATEGORIES = ['A', 'B', 'C', 'D'] as const;
export type MachineCategory = (typeof MACHINE_CATEGORIES)[number];
export const MACHINE_CATEGORY_SET: ReadonlySet<string> = new Set(MACHINE_CATEGORIES);

export const GOLD_ROW_SOURCES = ['effective_gold', 'boundary_uncertain', 'boundary_disputed'] as const;
export type GoldRowSource = (typeof GOLD_ROW_SOURCES)[number];
export const GOLD_ROW_SOURCE_SET: ReadonlySet<string> = new Set(GOLD_ROW_SOURCES);

export interface CategoryCounts {
  A: number;
  B: number;
  C: number;
  D: number;
}

export interface VerdictCounts {
  合格: number;
  硬条件不符: number;
  仅职级未证明: number;
}

export function emptyCategoryCounts(): CategoryCounts {
  return { A: 0, B: 0, C: 0, D: 0 };
}

export function emptyVerdictCounts(): VerdictCounts {
  return { 合格: 0, 硬条件不符: 0, 仅职级未证明: 0 };
}

export function top30ReviewKey(
  generationId: string,
  profileId: string,
  jobId: string,
  position: number,
): string {
  return `${generationId}|${profileId}|${jobId}|${position}`;
}

export function goldReviewKey(generationId: string, profileId: string, jobId: string): string {
  return `${generationId}|gold|${profileId}|${jobId}`;
}

// ---------------------------------------------------------------------------
// Manifest schema (written by the exporter, read by the importer).
// ---------------------------------------------------------------------------

export interface ReviewManifestTop30Row {
  review_key: string;
  profile: string;
  position: number;
  job_id: string;
  machine_category: MachineCategory;
}

export interface ReviewManifestTop30Profile {
  id: string;
  label: string;
  count: number;
  category_counts: CategoryCounts;
  rule_pass_precision: number | null;
}

export interface ReviewManifestGoldRow {
  review_key: string;
  profile: string;
  job_id: string;
  queue_verdict: string;
  in_gold: boolean;
  row_source: string;
}

export interface ReviewManifestGoldProfile {
  id: string;
  label: string;
  count: number;
  effective_gold_count: number;
  boundary_count: number;
}

export interface ReviewManifest {
  schema: 'ai-match-r1g-review-manifest-v1';
  generation_id: string;
  exported_at: string;
  scoring_engine: 'v2';
  top: number;
  sources: {
    profiles: string;
    snapshot: string;
    gold: string;
  };
  fixtures: {
    profiles_generated_at: string | null;
    snapshot_generated_at: string | null;
    gold_generated_at: string | null;
    gold_annotation: string | null;
  };
  top30: {
    count: number;
    category_counts: CategoryCounts;
    rule_pass_precision: number | null;
    profiles: ReviewManifestTop30Profile[];
    rows: ReviewManifestTop30Row[];
  };
  gold_review: {
    count: number;
    effective_gold_count: number;
    boundary_count: number;
    queue_verdict_counts: Record<string, number>;
    row_source_counts: Record<string, number>;
    profiles: ReviewManifestGoldProfile[];
    rows: ReviewManifestGoldRow[];
  };
  files: Record<string, { sha256: string; bytes: number }>;
  notes: string[];
}

// ---------------------------------------------------------------------------
// CSV (RFC4180 subset with UTF-8 BOM + CRLF on write, BOM/CRLF/LF tolerance
// on read). Quoted fields may contain commas, doubled quotes and newlines.
// ---------------------------------------------------------------------------

export interface CsvRecord {
  /** 1-based physical line where this record starts. */
  line: number;
  fields: string[];
}

export class ReviewValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(errors.join('\n'));
    this.name = 'ReviewValidationError';
    this.errors = errors;
  }
}

/**
 * Strict RFC4180-ish parser. Returns every record including the header.
 * - strips a leading UTF-8 BOM;
 * - accepts `\r\n`, `\n` and `\r` as record separators;
 * - strips nothing inside quoted fields (so embedded newlines round-trip);
 * - skips completely empty physical lines (e.g. a trailing blank line);
 * - throws ReviewValidationError with the physical line number on malformed
 *   quoting.
 */
export function parseCsvRecords(input: string): CsvRecord[] {
  let text = input;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records: CsvRecord[] = [];
  const length = text.length;
  let index = 0;
  let line = 1;

  const fail = (atLine: number, message: string): never => {
    throw new ReviewValidationError([`第 ${atLine} 行：${message}`]);
  };

  while (index < length) {
    // Skip empty physical lines (outside of a record).
    if (text[index] === '\r' || text[index] === '\n') {
      if (text[index] === '\r' && text[index + 1] === '\n') index += 2;
      else index += 1;
      line += 1;
      continue;
    }

    const startLine = line;
    const fields: string[] = [];
    while (true) {
      let field = '';
      if (text[index] === '"') {
        index += 1;
        let closed = false;
        while (index < length) {
          const char = text[index];
          if (char === '"') {
            if (text[index + 1] === '"') {
              field += '"';
              index += 2;
            } else {
              closed = true;
              index += 1;
              break;
            }
          } else {
            if (char === '\n') line += 1;
            else if (char === '\r' && text[index + 1] !== '\n') line += 1;
            field += char;
            index += 1;
          }
        }
        if (!closed) fail(startLine, '引号未闭合');
        if (index < length && text[index] !== ',' && text[index] !== '\r' && text[index] !== '\n') {
          fail(line, `引号字段结束后出现非法字符：${JSON.stringify(text[index])}`);
        }
      } else {
        while (index < length && text[index] !== ',' && text[index] !== '\r' && text[index] !== '\n') {
          if (text[index] === '"') {
            fail(line, '未加引号的字段中出现引号（含双引号的字段必须整体加引号）');
          }
          field += text[index];
          index += 1;
        }
      }
      fields.push(field);
      if (text[index] === ',') {
        index += 1;
        continue;
      }
      break;
    }

    records.push({ line: startLine, fields });
    if (index < length) {
      if (text[index] === '\r') {
        index += 1;
        if (text[index] === '\n') index += 1;
        line += 1;
      } else if (text[index] === '\n') {
        index += 1;
        line += 1;
      }
    }
  }
  return records;
}

export function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value) || /^\s|\s$/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serialize to UTF-8 BOM + CRLF RFC4180 CSV. The BOM is part of the returned
 * string so callers can write it as UTF-8 bytes directly.
 */
export function serializeReviewCsv(
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  const lines = [header, ...rows].map((cells) => cells.map((cell) => escapeCsvField(cell)).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function validateHeader(
  records: CsvRecord[],
  expected: readonly string[],
  label: string,
  errors: string[],
): boolean {
  const header = records[0];
  if (!header) {
    errors.push(`${label}：文件为空或缺少表头`);
    return false;
  }
  const actual = header.fields;
  const exact = actual.length === expected.length && actual.every((value, i) => value === expected[i]);
  if (!exact) {
    const missing = expected.filter((value) => !actual.includes(value));
    const unexpected = actual.filter((value) => !expected.includes(value));
    errors.push(
      `${label} 第 1 行：表头不匹配。缺少列：[${missing.join(', ')}]；多余列：[${unexpected.join(', ')}]；`
        + `期望 ${expected.length} 列（顺序固定），实际 ${actual.length} 列。`,
    );
    return false;
  }
  return true;
}

function cellValue(
  record: CsvRecord,
  headerIndex: ReadonlyMap<string, number>,
  name: string,
): string {
  const index = headerIndex.get(name);
  return index === undefined ? '' : record.fields[index] ?? '';
}

// ---------------------------------------------------------------------------
// Review dates.
// ---------------------------------------------------------------------------

const REVIEWED_AT_PATTERN =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function isValidReviewedAt(value: string): boolean {
  if (!REVIEWED_AT_PATTERN.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

// ---------------------------------------------------------------------------
// Typed rows.
// ---------------------------------------------------------------------------

export interface Top30ReviewRow {
  line: number;
  review_key: string;
  generation_id: string;
  profile: string;
  profile_label: string;
  position: number;
  job_id: string;
  title: string;
  company: string;
  region: string;
  direction: string;
  job_type: string;
  experience_min_years: string;
  experience_max_years: string;
  experience_text: string;
  created_at: string;
  machine_category: MachineCategory;
  machine_c_subtype: string;
  machine_reason: string;
  machine_in_gold: string;
  machine_queue_verdict: string;
  machine_role_family: string;
  machine_stage_track: string;
  machine_recency_rank: string;
  review_verdict: ReviewVerdict | '';
  review_notes: string;
  reviewer: string;
  reviewed_at: string;
}

export interface GoldReviewRow {
  line: number;
  review_key: string;
  generation_id: string;
  profile: string;
  job_id: string;
  title: string;
  company: string;
  region: string;
  queue_verdict: string;
  in_gold: boolean;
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
  review_verdict: ReviewVerdict | '';
  review_notes: string;
  reviewer: string;
  reviewed_at: string;
}

// ---------------------------------------------------------------------------
// Manifest validation.
// ---------------------------------------------------------------------------

export function validateManifest(manifest: ReviewManifest, errors: string[]): void {
  const label = 'manifest.json';
  if (!manifest || typeof manifest !== 'object') {
    errors.push(`${label}：不是对象`);
    return;
  }
  if (manifest.schema !== 'ai-match-r1g-review-manifest-v1') {
    errors.push(`${label}：schema 期望 ai-match-r1g-review-manifest-v1，实际 ${String(manifest.schema)}`);
  }
  if (typeof manifest.generation_id !== 'string' || !manifest.generation_id.trim()) {
    errors.push(`${label}：缺少 generation_id`);
  }
  const generationId = typeof manifest.generation_id === 'string' ? manifest.generation_id.trim() : '';
  if (!manifest.top30 || !Array.isArray(manifest.top30.rows) || !Array.isArray(manifest.top30.profiles)) {
    errors.push(`${label}：top30.rows / top30.profiles 缺失`);
  } else {
    const profileIds = new Set<string>();
    const counts = new Map<string, CategoryCounts>();
    for (const profile of manifest.top30.profiles) {
      if (profileIds.has(profile.id)) errors.push(`${label}：top30.profiles 中画像重复：${profile.id}`);
      profileIds.add(profile.id);
      counts.set(profile.id, emptyCategoryCounts());
      if (profile.count < 0 || !Number.isInteger(profile.count)) {
        errors.push(`${label}：top30.profiles.${profile.id}.count 不是非负整数`);
      }
    }
    const keys = new Set<string>();
    const computed = emptyCategoryCounts();
    for (const row of manifest.top30.rows) {
      if (keys.has(row.review_key)) {
        errors.push(`${label}：top30.rows 中 review_key 重复：${row.review_key}`);
      }
      keys.add(row.review_key);
      if (!Number.isInteger(row.position) || row.position < 1) {
        errors.push(`${label}：top30.rows 的 position 不是正整数：${row.review_key}`);
      }
      if (!MACHINE_CATEGORY_SET.has(row.machine_category)) {
        errors.push(`${label}：top30.rows 的 machine_category 非法：${row.review_key}=${String(row.machine_category)}`);
        continue;
      }
      if (!profileIds.has(row.profile)) {
        errors.push(`${label}：top30.rows 引用了未登记画像：${row.profile}`);
      }
      if (row.review_key !== top30ReviewKey(generationId, row.profile, row.job_id, row.position)) {
        errors.push(`${label}：top30 review_key 与 generation/profile/job/position 不一致：${row.review_key}`);
      }
      const bucket = counts.get(row.profile);
      if (bucket) bucket[row.machine_category] += 1;
      computed[row.machine_category] += 1;
    }
    if (manifest.top30.count !== manifest.top30.rows.length) {
      errors.push(`${label}：top30.count=${manifest.top30.count} 与 rows=${manifest.top30.rows.length} 不一致`);
    }
    for (const profile of manifest.top30.profiles) {
      const bucket = counts.get(profile.id) ?? emptyCategoryCounts();
      const actualCount = bucket.A + bucket.B + bucket.C + bucket.D;
      if (profile.count !== actualCount) {
        errors.push(`${label}：top30.profiles.${profile.id}.count=${profile.count} 与 rows=${actualCount} 不一致`);
      }
      for (const key of MACHINE_CATEGORIES) {
        if (profile.category_counts[key] !== bucket[key]) {
          errors.push(`${label}：top30.profiles.${profile.id}.category_counts.${key} 与 rows 不一致`);
        }
      }
    }
    for (const key of MACHINE_CATEGORIES) {
      if (manifest.top30.category_counts[key] !== computed[key]) {
        errors.push(`${label}：top30.category_counts.${key} 与 rows 不一致`);
      }
    }
  }

  if (!manifest.gold_review || !Array.isArray(manifest.gold_review.rows) || !Array.isArray(manifest.gold_review.profiles)) {
    errors.push(`${label}：gold_review.rows / gold_review.profiles 缺失`);
  } else {
    const profileIds = new Set<string>();
    for (const profile of manifest.gold_review.profiles) {
      if (profileIds.has(profile.id)) errors.push(`${label}：gold_review.profiles 中画像重复：${profile.id}`);
      profileIds.add(profile.id);
    }
    const keys = new Set<string>();
    let effectiveGold = 0;
    let boundary = 0;
    for (const row of manifest.gold_review.rows) {
      if (keys.has(row.review_key)) {
        errors.push(`${label}：gold_review.rows 中 review_key 重复：${row.review_key}`);
      }
      keys.add(row.review_key);
      if (!GOLD_ROW_SOURCE_SET.has(row.row_source)) {
        errors.push(`${label}：gold_review.rows 的 row_source 非法：${row.review_key}=${String(row.row_source)}`);
      }
      if (!profileIds.has(row.profile)) {
        errors.push(`${label}：gold_review.rows 引用了未登记画像：${row.profile}`);
      }
      if (row.review_key !== goldReviewKey(generationId, row.profile, row.job_id)) {
        errors.push(`${label}：gold review_key 与 generation/profile/job 不一致：${row.review_key}`);
      }
      if (row.row_source === 'effective_gold') {
        effectiveGold += 1;
        if (!row.in_gold) errors.push(`${label}：effective_gold 行的 in_gold 必须为 true：${row.review_key}`);
      } else {
        boundary += 1;
        if (row.in_gold) errors.push(`${label}：边界行的 in_gold 必须为 false：${row.review_key}`);
        if (!['uncertain', 'disputed'].includes(row.queue_verdict)) {
          errors.push(`${label}：边界行 queue_verdict 必须是 uncertain/disputed：${row.review_key}`);
        }
      }
    }
    if (manifest.gold_review.count !== manifest.gold_review.rows.length) {
      errors.push(
        `${label}：gold_review.count=${manifest.gold_review.count} 与 rows=${manifest.gold_review.rows.length} 不一致`,
      );
    }
    if (manifest.gold_review.effective_gold_count !== effectiveGold) {
      errors.push(`${label}：gold_review.effective_gold_count 与 rows 不一致`);
    }
    if (manifest.gold_review.boundary_count !== boundary) {
      errors.push(`${label}：gold_review.boundary_count 与 rows 不一致`);
    }
    const perProfile = new Map<string, { total: number; effective: number; boundary: number }>();
    for (const profile of manifest.gold_review.profiles) {
      perProfile.set(profile.id, { total: 0, effective: 0, boundary: 0 });
    }
    for (const row of manifest.gold_review.rows) {
      const bucket = perProfile.get(row.profile);
      if (!bucket) continue;
      bucket.total += 1;
      if (row.row_source === 'effective_gold') bucket.effective += 1;
      else bucket.boundary += 1;
    }
    for (const profile of manifest.gold_review.profiles) {
      const bucket = perProfile.get(profile.id) ?? { total: 0, effective: 0, boundary: 0 };
      if (profile.count !== bucket.total || profile.effective_gold_count !== bucket.effective
        || profile.boundary_count !== bucket.boundary) {
        errors.push(`${label}：gold_review.profiles.${profile.id} 的计数与 rows 不一致`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// CSV validation (top30 + gold).
// ---------------------------------------------------------------------------

function parseCsvForValidation(
  csvText: string,
  label: string,
  errors: string[],
): CsvRecord[] | null {
  try {
    return parseCsvRecords(csvText);
  } catch (error) {
    if (error instanceof ReviewValidationError) {
      for (const message of error.errors) errors.push(`${label}：${message}`);
      return null;
    }
    throw error;
  }
}

function validateTop30CsvText(
  csvText: string,
  manifest: ReviewManifest,
  errors: string[],
): Top30ReviewRow[] {
  const label = 'top30-review.csv';
  const records = parseCsvForValidation(csvText, label, errors);
  if (!records) return [];
  if (!validateHeader(records, TOP30_REVIEW_HEADER, label, errors)) return [];

  const headerIndex = new Map<string, number>(TOP30_REVIEW_HEADER.map((name, i) => [name, i]));
  const expectedByKey = new Map(manifest.top30.rows.map((row) => [row.review_key, row]));
  const seen = new Map<string, number>();
  const rows: Top30ReviewRow[] = [];

  for (const record of records.slice(1)) {
    if (record.fields.length !== TOP30_REVIEW_HEADER.length) {
      errors.push(
        `${label} 第 ${record.line} 行：列数 ${record.fields.length}，期望 ${TOP30_REVIEW_HEADER.length}（含逗号/换行的字段必须按 RFC4180 加引号）`,
      );
      continue;
    }
    const get = (name: string): string => cellValue(record, headerIndex, name);
    const reviewKey = get('review_key');
    const generationId = get('generation_id');
    const profile = get('profile');
    const positionRaw = get('position');
    const jobId = get('job_id');
    const machineCategoryRaw = get('machine_category');
    const verdictRaw = get('review_verdict');
    const verdict = verdictRaw.trim();
    const reviewer = get('reviewer');
    const reviewedAt = get('reviewed_at');

    if (!reviewKey) errors.push(`${label} 第 ${record.line} 行：review_key 为空`);
    if (!jobId) errors.push(`${label} 第 ${record.line} 行：job_id 为空`);
    if (!/^[1-9]\d*$/.test(positionRaw)) {
      errors.push(`${label} 第 ${record.line} 行：position 不是正整数：${JSON.stringify(positionRaw)}`);
    }
    if (generationId !== manifest.generation_id) {
      errors.push(
        `${label} 第 ${record.line} 行：generation_id=${JSON.stringify(generationId)}，期望 ${JSON.stringify(manifest.generation_id)}`,
      );
    }
    if (reviewKey && !reviewKey.startsWith(`${manifest.generation_id}|`)) {
      errors.push(`${label} 第 ${record.line} 行：review_key 的 generation 前缀与 manifest 不一致：${reviewKey}`);
    }

    const expected = expectedByKey.get(reviewKey);
    if (!expected) {
      if (reviewKey) {
        errors.push(`${label} 第 ${record.line} 行：新增/未知行（review_key 不在 manifest 中）：${reviewKey}`);
      }
    } else {
      if (profile !== expected.profile) {
        errors.push(`${label} 第 ${record.line} 行：profile=${JSON.stringify(profile)}，期望 ${JSON.stringify(expected.profile)}`);
      }
      if (positionRaw !== String(expected.position)) {
        errors.push(`${label} 第 ${record.line} 行：position=${JSON.stringify(positionRaw)}，期望 ${expected.position}`);
      }
      if (jobId !== expected.job_id) {
        errors.push(`${label} 第 ${record.line} 行：job_id=${JSON.stringify(jobId)}，期望 ${expected.job_id}`);
      }
      if (machineCategoryRaw !== expected.machine_category) {
        errors.push(
          `${label} 第 ${record.line} 行：machine_category=${JSON.stringify(machineCategoryRaw)} 被改动，manifest 期望 ${expected.machine_category}（机器参考列不可改）`,
        );
      }
    }
    if (!MACHINE_CATEGORY_SET.has(machineCategoryRaw)) {
      errors.push(
        `${label} 第 ${record.line} 行：machine_category 非法：${JSON.stringify(machineCategoryRaw)}（只能是 A/B/C/D）`,
      );
    }
    if (verdict !== '' && !REVIEW_VERDICT_SET.has(verdict)) {
      errors.push(
        `${label} 第 ${record.line} 行：review_verdict=${JSON.stringify(verdictRaw)} 不合法；只能是空（待复核）或：合格 / 硬条件不符 / 仅职级未证明`,
      );
    }
    if (reviewedAt.trim() !== '' && !isValidReviewedAt(reviewedAt.trim())) {
      errors.push(
        `${label} 第 ${record.line} 行：reviewed_at=${JSON.stringify(reviewedAt)} 不是合法的日期（形如 2026-12-16 或 ISO 时间）`,
      );
    }

    if (reviewKey) {
      const firstLine = seen.get(reviewKey);
      if (firstLine !== undefined) {
        errors.push(`${label} 第 ${record.line} 行：review_key 重复（首次出现在第 ${firstLine} 行）：${reviewKey}`);
      } else {
        seen.set(reviewKey, record.line);
      }
    }

    rows.push({
      line: record.line,
      review_key: reviewKey,
      generation_id: generationId,
      profile,
      profile_label: get('profile_label'),
      position: Number(positionRaw),
      job_id: jobId,
      title: get('title'),
      company: get('company'),
      region: get('region'),
      direction: get('direction'),
      job_type: get('job_type'),
      experience_min_years: get('experience_min_years'),
      experience_max_years: get('experience_max_years'),
      experience_text: get('experience_text'),
      created_at: get('created_at'),
      machine_category: machineCategoryRaw as MachineCategory,
      machine_c_subtype: get('machine_c_subtype'),
      machine_reason: get('machine_reason'),
      machine_in_gold: get('machine_in_gold'),
      machine_queue_verdict: get('machine_queue_verdict'),
      machine_role_family: get('machine_role_family'),
      machine_stage_track: get('machine_stage_track'),
      machine_recency_rank: get('machine_recency_rank'),
      review_verdict: (verdict || '') as ReviewVerdict | '',
      review_notes: get('review_notes'),
      reviewer,
      reviewed_at: reviewedAt,
    });
  }

  for (const expected of manifest.top30.rows) {
    if (!seen.has(expected.review_key)) {
      errors.push(
        `${label}：缺少 manifest 中的行（可能被删除或 review_key 被改）：${expected.review_key}`
          + `（profile=${expected.profile}, position=${expected.position}, job_id=${expected.job_id}）`,
      );
    }
  }
  return rows;
}

function validateGoldCsvText(
  csvText: string,
  manifest: ReviewManifest,
  errors: string[],
): GoldReviewRow[] {
  const label = 'gold-review.csv';
  const records = parseCsvForValidation(csvText, label, errors);
  if (!records) return [];
  if (!validateHeader(records, GOLD_REVIEW_HEADER, label, errors)) return [];

  const headerIndex = new Map<string, number>(GOLD_REVIEW_HEADER.map((name, i) => [name, i]));
  const expectedByKey = new Map(manifest.gold_review.rows.map((row) => [row.review_key, row]));
  const seen = new Map<string, number>();
  const rows: GoldReviewRow[] = [];

  for (const record of records.slice(1)) {
    if (record.fields.length !== GOLD_REVIEW_HEADER.length) {
      errors.push(
        `${label} 第 ${record.line} 行：列数 ${record.fields.length}，期望 ${GOLD_REVIEW_HEADER.length}（含逗号/换行的字段必须按 RFC4180 加引号）`,
      );
      continue;
    }
    const get = (name: string): string => cellValue(record, headerIndex, name);
    const reviewKey = get('review_key');
    const generationId = get('generation_id');
    const profile = get('profile');
    const jobId = get('job_id');
    const queueVerdict = get('queue_verdict');
    const inGoldRaw = get('in_gold');
    const rowSource = get('row_source');
    const verdictRaw = get('review_verdict');
    const verdict = verdictRaw.trim();
    const reviewer = get('reviewer');
    const reviewedAt = get('reviewed_at');

    if (!reviewKey) errors.push(`${label} 第 ${record.line} 行：review_key 为空`);
    if (!jobId) errors.push(`${label} 第 ${record.line} 行：job_id 为空`);
    if (generationId !== manifest.generation_id) {
      errors.push(
        `${label} 第 ${record.line} 行：generation_id=${JSON.stringify(generationId)}，期望 ${JSON.stringify(manifest.generation_id)}`,
      );
    }
    if (reviewKey && !reviewKey.startsWith(`${manifest.generation_id}|gold|`)) {
      errors.push(`${label} 第 ${record.line} 行：review_key 的 generation 前缀与 manifest 不一致：${reviewKey}`);
    }
    if (inGoldRaw !== 'true' && inGoldRaw !== 'false') {
      errors.push(`${label} 第 ${record.line} 行：in_gold 必须是 true 或 false，收到 ${JSON.stringify(inGoldRaw)}`);
    }
    if (!GOLD_ROW_SOURCE_SET.has(rowSource)) {
      errors.push(`${label} 第 ${record.line} 行：row_source 非法：${JSON.stringify(rowSource)}`);
    }

    const expected = expectedByKey.get(reviewKey);
    if (!expected) {
      if (reviewKey) {
        errors.push(`${label} 第 ${record.line} 行：新增/未知行（review_key 不在 manifest 中）：${reviewKey}`);
      }
    } else {
      if (profile !== expected.profile) {
        errors.push(`${label} 第 ${record.line} 行：profile=${JSON.stringify(profile)}，期望 ${JSON.stringify(expected.profile)}`);
      }
      if (jobId !== expected.job_id) {
        errors.push(`${label} 第 ${record.line} 行：job_id=${JSON.stringify(jobId)}，期望 ${expected.job_id}`);
      }
      if (queueVerdict !== expected.queue_verdict) {
        errors.push(
          `${label} 第 ${record.line} 行：queue_verdict=${JSON.stringify(queueVerdict)} 被改动，manifest 期望 ${expected.queue_verdict}`,
        );
      }
      if (inGoldRaw !== String(expected.in_gold)) {
        errors.push(
          `${label} 第 ${record.line} 行：in_gold=${JSON.stringify(inGoldRaw)} 被改动，manifest 期望 ${expected.in_gold}`,
        );
      }
      if (rowSource !== expected.row_source) {
        errors.push(
          `${label} 第 ${record.line} 行：row_source=${JSON.stringify(rowSource)} 被改动，manifest 期望 ${expected.row_source}`,
        );
      }
    }
    if (verdict !== '' && !REVIEW_VERDICT_SET.has(verdict)) {
      errors.push(
        `${label} 第 ${record.line} 行：review_verdict=${JSON.stringify(verdictRaw)} 不合法；只能是空（待复核）或：合格 / 硬条件不符 / 仅职级未证明`,
      );
    }
    if (reviewedAt.trim() !== '' && !isValidReviewedAt(reviewedAt.trim())) {
      errors.push(
        `${label} 第 ${record.line} 行：reviewed_at=${JSON.stringify(reviewedAt)} 不是合法的日期（形如 2026-12-16 或 ISO 时间）`,
      );
    }

    if (reviewKey) {
      const firstLine = seen.get(reviewKey);
      if (firstLine !== undefined) {
        errors.push(`${label} 第 ${record.line} 行：review_key 重复（首次出现在第 ${firstLine} 行）：${reviewKey}`);
      } else {
        seen.set(reviewKey, record.line);
      }
    }

    rows.push({
      line: record.line,
      review_key: reviewKey,
      generation_id: generationId,
      profile,
      job_id: jobId,
      title: get('title'),
      company: get('company'),
      region: get('region'),
      queue_verdict: queueVerdict,
      in_gold: inGoldRaw === 'true',
      row_source: rowSource,
      gold_role_family: get('gold_role_family'),
      gold_role_subfamily: get('gold_role_subfamily'),
      role_match: get('role_match'),
      stage_match: get('stage_match'),
      region_match: get('region_match'),
      stage_track: get('stage_track'),
      region_market: get('region_market'),
      region_evidence: get('region_evidence'),
      reason: get('reason'),
      recency_rank: get('recency_rank'),
      in_universe_window: get('in_universe_window'),
      review_verdict: (verdict || '') as ReviewVerdict | '',
      review_notes: get('review_notes'),
      reviewer,
      reviewed_at: reviewedAt,
    });
  }

  for (const expected of manifest.gold_review.rows) {
    if (!seen.has(expected.review_key)) {
      errors.push(
        `${label}：缺少 manifest 中的行（可能被删除或 review_key 被改）：${expected.review_key}`
          + `（profile=${expected.profile}, job_id=${expected.job_id}）`,
      );
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Statistics.
// ---------------------------------------------------------------------------

export interface ProfileHumanStats {
  id: string;
  label: string;
  count: number;
  filled: number;
  pending: number;
  coverage: number | null;
  verdict_counts: VerdictCounts;
  is_empty: boolean;
  /** 只在最终门槛（全部填完 + 已签名）满足时填写；p3 空集为 null（n/a）。 */
  human_precision_at_30: number | null;
}

export interface ProfileMachineStats {
  id: string;
  label: string;
  count: number;
  category_counts: CategoryCounts;
  rule_pass_precision: number | null;
}

export interface Top30ReviewStats {
  total: ProfileHumanStats;
  profiles: ProfileHumanStats[];
  machine: {
    total: ProfileMachineStats;
    profiles: ProfileMachineStats[];
  };
  all_rows_filled: boolean;
  pending_rows: number;
  rows_missing_reviewer: number;
  rows_missing_reviewed_at: number;
  signature: {
    via_cli: boolean;
    via_table: boolean;
    valid: boolean;
    reviewer: string | null;
    reviewed_at: string | null;
  };
  final_precision_ready: boolean;
  final_precision_at_30: number | null;
  final_precision_blockers: string[];
}

export interface GoldReviewStats {
  total: number;
  reviewed: number;
  pending: number;
  coverage: number | null;
  verdict_counts: VerdictCounts;
  confirmed: number;
  removed: number;
  in_gold: {
    total: number;
    reviewed: number;
    pending: number;
    verdict_counts: VerdictCounts;
    confirmed_keep: number;
    removed: number;
  };
  boundary: {
    total: number;
    reviewed: number;
    pending: number;
    verdict_counts: VerdictCounts;
    confirmed_accept: number;
    removed: number;
  };
  by_row_source: Array<{
    row_source: string;
    total: number;
    reviewed: number;
    pending: number;
    verdict_counts: VerdictCounts;
  }>;
  profiles: Array<ProfileHumanStats & { effective_gold_count: number; boundary_count: number }>;
}

export interface ImportReviewOptions {
  top30Csv: string;
  goldCsv: string;
  manifest: ReviewManifest;
  signature?: {
    reviewer?: string | null;
    reviewedAt?: string | null;
  };
}

export interface ImportReviewReport {
  ok: true;
  generation_id: string;
  top30: Top30ReviewStats;
  gold_review: GoldReviewStats;
  warnings: string[];
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))];
}

function computeTop30Stats(
  rows: Top30ReviewRow[],
  manifest: ReviewManifest,
  signature: { reviewer: string; reviewedAt: string } | null,
): Top30ReviewStats {
  const groups = new Map<string, Top30ReviewRow[]>();
  for (const row of rows) {
    const bucket = groups.get(row.profile) ?? [];
    bucket.push(row);
    groups.set(row.profile, bucket);
  }

  const sortedProfiles = [...manifest.top30.profiles].sort((a, b) => compareText(a.id, b.id));
  const profiles: ProfileHumanStats[] = sortedProfiles.map((profile) => {
    const profileRows = groups.get(profile.id) ?? [];
    const verdictCounts = emptyVerdictCounts();
    let filled = 0;
    for (const row of profileRows) {
      if (row.review_verdict !== '') {
        filled += 1;
        verdictCounts[row.review_verdict] += 1;
      }
    }
    const count = profileRows.length;
    return {
      id: profile.id,
      label: profile.label,
      count,
      filled,
      pending: count - filled,
      coverage: count > 0 ? filled / count : null,
      verdict_counts: verdictCounts,
      is_empty: count === 0,
      human_precision_at_30: null,
    };
  });

  const totalVerdicts = emptyVerdictCounts();
  let totalCount = 0;
  let totalFilled = 0;
  for (const profile of profiles) {
    totalCount += profile.count;
    totalFilled += profile.filled;
    for (const verdict of REVIEW_VERDICTS) totalVerdicts[verdict] += profile.verdict_counts[verdict];
  }
  const total: ProfileHumanStats = {
    id: 'total',
    label: '合计',
    count: totalCount,
    filled: totalFilled,
    pending: totalCount - totalFilled,
    coverage: totalCount > 0 ? totalFilled / totalCount : null,
    verdict_counts: totalVerdicts,
    is_empty: totalCount === 0,
    human_precision_at_30: null,
  };

  const machineProfiles: ProfileMachineStats[] = sortedProfiles.map((profile) => {
    const profileRows = groups.get(profile.id) ?? [];
    const categoryCounts = emptyCategoryCounts();
    for (const row of profileRows) {
      if (MACHINE_CATEGORY_SET.has(row.machine_category)) categoryCounts[row.machine_category] += 1;
    }
    const count = profileRows.length;
    return {
      id: profile.id,
      label: profile.label,
      count,
      category_counts: categoryCounts,
      rule_pass_precision: count > 0 ? (categoryCounts.A + categoryCounts.B) / count : null,
    };
  });
  const totalMachineCategories = emptyCategoryCounts();
  for (const profile of machineProfiles) {
    for (const category of MACHINE_CATEGORIES) {
      totalMachineCategories[category] += profile.category_counts[category];
    }
  }
  const machineTotal: ProfileMachineStats = {
    id: 'total',
    label: '合计',
    count: totalMachineCategories.A + totalMachineCategories.B + totalMachineCategories.C + totalMachineCategories.D,
    category_counts: totalMachineCategories,
    rule_pass_precision: totalCount > 0 ? (totalMachineCategories.A + totalMachineCategories.B) / totalCount : null,
  };

  const rowsMissingReviewer = rows.filter((row) => row.reviewer.trim() === '').length;
  const rowsMissingReviewedAt = rows.filter((row) => row.reviewed_at.trim() === '').length;
  const allRowsFilled = totalCount > 0 && total.pending === 0;
  const viaCli = signature !== null;
  const viaTable = rows.length > 0 && rowsMissingReviewer === 0 && rowsMissingReviewedAt === 0;
  const signatureValid = viaCli || viaTable;
  const blockers: string[] = [];
  if (!allRowsFilled) {
    blockers.push(`top30 仍有 ${total.pending}/${totalCount} 行待复核`);
  }
  if (!signatureValid) {
    if (!viaCli) blockers.push('命令行未提供 --reviewer/--reviewed-at 签名');
    if (rowsMissingReviewer > 0) blockers.push(`表内 reviewer 缺失 ${rowsMissingReviewer} 行`);
    if (rowsMissingReviewedAt > 0) blockers.push(`表内 reviewed_at 缺失 ${rowsMissingReviewedAt} 行`);
  }
  const finalReady = allRowsFilled && signatureValid;

  let reviewer: string | null = null;
  let reviewedAt: string | null = null;
  if (viaCli && signature) {
    reviewer = signature.reviewer;
    reviewedAt = signature.reviewedAt;
  } else if (viaTable) {
    const reviewers = uniqueValues(rows.map((row) => row.reviewer.trim()));
    const dates = uniqueValues(rows.map((row) => row.reviewed_at.trim()));
    reviewer = reviewers.join(', ') || null;
    reviewedAt = dates.join(', ') || null;
  }

  if (finalReady) {
    total.human_precision_at_30 = total.verdict_counts['合格'] / total.count;
    for (const profile of profiles) {
      profile.human_precision_at_30 = profile.count > 0 ? profile.verdict_counts['合格'] / profile.count : null;
    }
  }

  return {
    total,
    profiles,
    machine: { total: machineTotal, profiles: machineProfiles },
    all_rows_filled: allRowsFilled,
    pending_rows: total.pending,
    rows_missing_reviewer: rowsMissingReviewer,
    rows_missing_reviewed_at: rowsMissingReviewedAt,
    signature: {
      via_cli: viaCli,
      via_table: viaTable,
      valid: signatureValid,
      reviewer,
      reviewed_at: reviewedAt,
    },
    final_precision_ready: finalReady,
    final_precision_at_30: finalReady ? total.verdict_counts['合格'] / total.count : null,
    final_precision_blockers: blockers,
  };
}

function summarizeVerdicts(
  rows: Array<{ review_verdict: ReviewVerdict | '' }>,
  bucket: VerdictCounts,
): { reviewed: number; pending: number } {
  let reviewed = 0;
  for (const row of rows) {
    if (row.review_verdict !== '') {
      reviewed += 1;
      bucket[row.review_verdict] += 1;
    }
  }
  return { reviewed, pending: rows.length - reviewed };
}

function computeGoldStats(rows: GoldReviewRow[], manifest: ReviewManifest): GoldReviewStats {
  const groups = new Map<string, GoldReviewRow[]>();
  for (const row of rows) {
    const bucket = groups.get(row.profile) ?? [];
    bucket.push(row);
    groups.set(row.profile, bucket);
  }

  const totalVerdicts = emptyVerdictCounts();
  const totalSummary = summarizeVerdicts(rows, totalVerdicts);

  const sortedProfiles = [...manifest.gold_review.profiles].sort((a, b) => compareText(a.id, b.id));
  const profiles = sortedProfiles.map((profile) => {
    const profileRows = groups.get(profile.id) ?? [];
    const verdicts = emptyVerdictCounts();
    const summary = summarizeVerdicts(profileRows, verdicts);
    return {
      id: profile.id,
      label: profile.label,
      count: profileRows.length,
      filled: summary.reviewed,
      pending: summary.pending,
      coverage: profileRows.length > 0 ? summary.reviewed / profileRows.length : null,
      verdict_counts: verdicts,
      is_empty: profileRows.length === 0,
      human_precision_at_30: null,
      effective_gold_count: profile.effective_gold_count,
      boundary_count: profile.boundary_count,
    };
  });

  const inGoldRows = rows.filter((row) => row.in_gold);
  const boundaryRows = rows.filter((row) => !row.in_gold);
  const inGoldVerdicts = emptyVerdictCounts();
  const inGoldSummary = summarizeVerdicts(inGoldRows, inGoldVerdicts);
  const boundaryVerdicts = emptyVerdictCounts();
  const boundarySummary = summarizeVerdicts(boundaryRows, boundaryVerdicts);

  const sourceOrder = new Map<string, number>(GOLD_ROW_SOURCES.map((source, i) => [source, i]));
  const sourceGroups = new Map<string, GoldReviewRow[]>();
  for (const row of rows) {
    const bucket = sourceGroups.get(row.row_source) ?? [];
    bucket.push(row);
    sourceGroups.set(row.row_source, bucket);
  }
  const byRowSource = [...sourceGroups.entries()]
    .sort(([left], [right]) => (sourceOrder.get(left) ?? 99) - (sourceOrder.get(right) ?? 99))
    .map(([rowSource, sourceRows]) => {
      const verdicts = emptyVerdictCounts();
      const summary = summarizeVerdicts(sourceRows, verdicts);
      return {
        row_source: rowSource,
        total: sourceRows.length,
        reviewed: summary.reviewed,
        pending: summary.pending,
        verdict_counts: verdicts,
      };
    });

  return {
    total: rows.length,
    reviewed: totalSummary.reviewed,
    pending: totalSummary.pending,
    coverage: rows.length > 0 ? totalSummary.reviewed / rows.length : null,
    verdict_counts: totalVerdicts,
    confirmed: totalVerdicts['合格'],
    removed: totalVerdicts['硬条件不符'] + totalVerdicts['仅职级未证明'],
    in_gold: {
      total: inGoldRows.length,
      reviewed: inGoldSummary.reviewed,
      pending: inGoldSummary.pending,
      verdict_counts: inGoldVerdicts,
      confirmed_keep: inGoldVerdicts['合格'],
      removed: inGoldVerdicts['硬条件不符'] + inGoldVerdicts['仅职级未证明'],
    },
    boundary: {
      total: boundaryRows.length,
      reviewed: boundarySummary.reviewed,
      pending: boundarySummary.pending,
      verdict_counts: boundaryVerdicts,
      confirmed_accept: boundaryVerdicts['合格'],
      removed: boundaryVerdicts['硬条件不符'] + boundaryVerdicts['仅职级未证明'],
    },
    by_row_source: byRowSource,
    profiles,
  };
}

/**
 * Validate both CSVs against the manifest (generation id, keys, missing/extra
 * rows, enum values, BOM/CRLF/quotes/newlines) and compute both the machine
 * rule-pass statistics and the human-review statistics. Throws
 * ReviewValidationError with every problem (including line numbers) on any
 * invalid input.
 */
export function validateAndImportReview(options: ImportReviewOptions): ImportReviewReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { manifest } = options;
  validateManifest(manifest, errors);

  const cliReviewer = options.signature?.reviewer?.trim() ?? '';
  const cliReviewedAt = options.signature?.reviewedAt?.trim() ?? '';
  if ((cliReviewer !== '' && cliReviewedAt === '') || (cliReviewer === '' && cliReviewedAt !== '')) {
    errors.push('命令行签名不完整：--reviewer 与 --reviewed-at 必须同时提供（或两者都省略，改用表内 reviewer/reviewed_at）。');
  }
  if (cliReviewedAt !== '' && !isValidReviewedAt(cliReviewedAt)) {
    errors.push(`命令行 --reviewed-at=${JSON.stringify(cliReviewedAt)} 不是合法的日期（形如 2026-12-16 或 ISO 时间）。`);
  }

  const top30Rows = validateTop30CsvText(options.top30Csv, manifest, errors);
  const goldRows = validateGoldCsvText(options.goldCsv, manifest, errors);

  if (errors.length > 0) {
    throw new ReviewValidationError(errors);
  }

  if (manifest.generation_id !== manifest.generation_id.trim()) {
    warnings.push('manifest.generation_id 含首尾空白，请检查导出文件');
  }

  const signature = cliReviewer !== '' && cliReviewedAt !== ''
    ? { reviewer: cliReviewer, reviewedAt: cliReviewedAt }
    : null;
  const top30 = computeTop30Stats(top30Rows, manifest, signature);
  const goldReview = computeGoldStats(goldRows, manifest);

  return {
    ok: true,
    generation_id: manifest.generation_id,
    top30,
    gold_review: goldReview,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Small renderers shared by the CLI (kept here so the wording is tested).
// ---------------------------------------------------------------------------

export function formatPercent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function renderImportReport(report: ImportReviewReport, manifestPath: string): string {
  const lines: string[] = [];
  lines.push(`AI 匹配 R-1g 复核表导入 · generation_id=${report.generation_id}`);
  lines.push(`manifest: ${manifestPath}`);
  lines.push('');
  lines.push('【机器口径】规则合格率 / A-B-C-D 机器分类（不是人工 precision，不得当作人工结论）');
  lines.push('profile                 实际条数  A   B  C  D  规则合格率  已填人工  覆盖率');
  for (const profile of report.top30.machine.profiles) {
    const human = report.top30.profiles.find((item) => item.id === profile.id);
    lines.push(
      `${profile.id.padEnd(24)} ${String(profile.count).padStart(8)}  ${String(profile.category_counts.A).padStart(2)}  `
        + `${String(profile.category_counts.B).padStart(2)} ${String(profile.category_counts.C).padStart(2)} `
        + `${String(profile.category_counts.D).padStart(2)}  ${formatPercent(profile.rule_pass_precision).padStart(10)}  `
        + `${(human ? `${human.filled}/${human.count}` : 'n/a').padStart(8)}  ${formatPercent(human?.coverage ?? null).padStart(6)}`,
    );
  }
  const machineTotal = report.top30.machine.total;
  lines.push(
    `${'合计'.padEnd(24)} ${String(machineTotal.count).padStart(8)}  ${String(machineTotal.category_counts.A).padStart(2)}  `
      + `${String(machineTotal.category_counts.B).padStart(2)} ${String(machineTotal.category_counts.C).padStart(2)} `
      + `${String(machineTotal.category_counts.D).padStart(2)}  ${formatPercent(machineTotal.rule_pass_precision).padStart(10)}  `
      + `${`${report.top30.total.filled}/${report.top30.total.count}`.padStart(8)}  ${formatPercent(report.top30.total.coverage).padStart(6)}`,
  );
  lines.push('');

  const finalReady = report.top30.final_precision_ready;
  lines.push('【人工复核】top30-review（只有全部填完且已签名才产出人工 precision@30）');
  if (!finalReady) {
    lines.push(
      `状态：待复核进度（已填 ${report.top30.total.filled}/${report.top30.total.count}，`
        + `待复核 ${report.top30.pending_rows}）——部分样本，不作 R-1 闸门；不输出最终人工 precision@30。`,
    );
  } else {
    lines.push(
      `状态：全部必填行已填完且已签名（复核人：${report.top30.signature.reviewer ?? 'n/a'}；`
        + `日期：${report.top30.signature.reviewed_at ?? 'n/a'}）。`,
    );
  }
  lines.push('profile                 实际条数 合格 硬条件不符 仅职级未证明 已填 覆盖率 人工 precision@30');
  for (const profile of report.top30.profiles) {
    const precision = profile.is_empty
      ? 'n/a'
      : profile.human_precision_at_30 === null
        ? '待复核'
        : formatPercent(profile.human_precision_at_30);
    lines.push(
      `${profile.id.padEnd(24)} ${String(profile.count).padStart(8)} ${String(profile.verdict_counts['合格']).padStart(4)} `
        + `${String(profile.verdict_counts['硬条件不符']).padStart(10)} ${String(profile.verdict_counts['仅职级未证明']).padStart(13)} `
        + `${`${profile.filled}/${profile.count}`.padStart(6)} ${formatPercent(profile.coverage).padStart(6)} ${precision.padStart(16)}`,
    );
  }
  lines.push(
    `${'合计'.padEnd(24)} ${String(report.top30.total.count).padStart(8)} `
      + `${String(report.top30.total.verdict_counts['合格']).padStart(4)} `
      + `${String(report.top30.total.verdict_counts['硬条件不符']).padStart(10)} `
      + `${String(report.top30.total.verdict_counts['仅职级未证明']).padStart(13)} `
      + `${`${report.top30.total.filled}/${report.top30.total.count}`.padStart(6)} `
      + `${formatPercent(report.top30.total.coverage).padStart(6)} `
      + `${(finalReady ? formatPercent(report.top30.final_precision_at_30) : '待复核').padStart(16)}`,
  );
  if (finalReady) {
    lines.push(`最终人工 precision@30（合计）= ${formatPercent(report.top30.final_precision_at_30)}`);
  } else {
    lines.push('最终人工 precision@30：未产出。原因：');
    for (const blocker of report.top30.final_precision_blockers) lines.push(`  - ${blocker}`);
  }
  if (report.top30.profiles.some((profile) => profile.is_empty)) {
    lines.push('空集画像（如 p3）：0 行，人工/机器 precision 均为 n/a；分母不补数据。');
  }
  lines.push('');

  const gold = report.gold_review;
  lines.push('【gold 复核表】单独统计，不参与人工 precision 分母');
  lines.push(
    `总 ${gold.total} · 已复核 ${gold.reviewed} · 待复核 ${gold.pending} · 覆盖率 ${formatPercent(gold.coverage)} · `
      + `确认（合格）${gold.confirmed} · 移除（硬条件不符/仅职级未证明）${gold.removed}`,
  );
  lines.push(
    `  有效 gold 行（in_gold=true）：${gold.in_gold.total} 行，已复核 ${gold.in_gold.reviewed} / 待复核 ${gold.in_gold.pending}；`
      + `合格=维持 gold ${gold.in_gold.confirmed_keep}；建议移出 ${gold.in_gold.removed}`
      + `（硬条件不符 ${gold.in_gold.verdict_counts['硬条件不符']} / 仅职级未证明 ${gold.in_gold.verdict_counts['仅职级未证明']}）。`,
  );
  lines.push(
    `  边界行（in_gold=false，uncertain/disputed）：${gold.boundary.total} 行，已复核 ${gold.boundary.reviewed} / 待复核 ${gold.boundary.pending}；`
      + `合格=复核认为达标（建议纳入 gold）${gold.boundary.confirmed_accept}；建议维持排除 ${gold.boundary.removed}`
      + `（硬条件不符 ${gold.boundary.verdict_counts['硬条件不符']} / 仅职级未证明 ${gold.boundary.verdict_counts['仅职级未证明']}）。`,
  );
  for (const source of gold.by_row_source) {
    lines.push(`  [${source.row_source}] 总 ${source.total} · 已复核 ${source.reviewed} · 待复核 ${source.pending}`);
  }
  if (report.warnings.length > 0) {
    lines.push('');
    lines.push('警告：');
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  lines.push('');
  lines.push('提醒：人工复核未全部完成前，机器“规则合格率”不能被称为人工 precision，也不能写成 R-1 已过闸门。');
  return lines.join('\n');
}
