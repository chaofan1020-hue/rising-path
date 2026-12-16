/**
 * R-1g — 导出 Top30 / gold 人工复核表（纯离线、只读夹具）。
 *
 * 输入是 R-1f 同一代夹具（默认在 `scripts/fixtures/ai-match-eval/r1f/`）：
 *   snapshot-v8-6000.json + gold-set.json + profiles.json
 *
 * 先用共享的 `evaluateEvalProfiles()`（与 `scripts/test-ai-match-recall.ts`
 * 完全相同的 v2 路径：sponsorship 过滤 → scoreMatchFeatures →
 * selectMatchCandidates(top)）得到“实际到达”的 Top-N，再导出：
 *   top30-review.csv    每行一条实际 Top30（p3 为空时只有表头）
 *   gold-review.csv     所有有效 gold + review_queue 中 uncertain/disputed 边界项
 *   top30-details.json  Top30 岗位的 JD / requirements 等快照字段，按 id 索引
 *   manifest.json       generation_id、路径、条数、A/B/C/D 计数、文件 sha256
 *
 * 绝不把不合格岗位补齐到 150，也绝不预填任何人工列。人工复核完成前只能称
 * “规则合格率”，不能称人工 precision。
 *
 * Usage:
 *   pnpm exec tsx scripts/export-ai-match-review.ts
 *   pnpm exec tsx scripts/export-ai-match-review.ts --out-dir=tmp/r1g-review
 *   pnpm exec tsx scripts/export-ai-match-review.ts --snapshot=<path> --gold=<path> --profiles=<path>
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { matchScoringV2Enabled } from '../src/lib/ai-match-scoring-v2';
import {
  checkGenerationIds,
  evaluateEvalProfiles,
  type EvalJob,
  type EvalProfileFixture,
  type EvalProfilesFile,
  type EvalSnapshotFile,
  type GoldFile,
  type GoldProfile,
  type ReviewRow,
} from './lib/ai-match-eval-report';
import {
  GOLD_REVIEW_HEADER,
  MACHINE_CATEGORY_SET,
  TOP30_REVIEW_HEADER,
  compareText,
  emptyCategoryCounts,
  goldReviewKey,
  serializeReviewCsv,
  top30ReviewKey,
  type CategoryCounts,
  type MachineCategory,
  type ReviewManifest,
  type ReviewManifestGoldProfile,
  type ReviewManifestGoldRow,
  type ReviewManifestTop30Profile,
  type ReviewManifestTop30Row,
} from './lib/ai-match-review-table';

// 与 R-1f CLI 相同：进程内启用 v2，裸命令即可运行。
process.env.AI_MATCH_SCORING_V2 = '1';

const FIXTURES = join(process.cwd(), 'scripts/fixtures/ai-match-eval');
const DEFAULT_PROFILES = join(FIXTURES, 'profiles.json');
const DEFAULT_SNAPSHOT = join(FIXTURES, 'r1f/snapshot-v8-6000.json');
const DEFAULT_GOLD = join(FIXTURES, 'r1f/gold-set.json');
const DEFAULT_OUT_DIR = join(process.cwd(), 'tmp/r1g-review');
const DEFAULT_TOP = 30;

interface CliOptions {
  profilesPath: string;
  snapshotPath: string;
  goldPath: string;
  outDir: string;
  top: number;
}

interface ProfilesFileWithMeta extends EvalProfilesFile {
  generated_at?: string;
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    profilesPath: DEFAULT_PROFILES,
    snapshotPath: DEFAULT_SNAPSHOT,
    goldPath: DEFAULT_GOLD,
    outDir: DEFAULT_OUT_DIR,
    top: DEFAULT_TOP,
  };
  for (const arg of argv) {
    if (!arg.startsWith('--')) throw new Error(`未知的位置参数：${arg}`);
    const equals = arg.indexOf('=');
    if (equals < 0) throw new Error(`未知参数：${arg}（支持 --profiles= --snapshot= --gold= --out-dir= --top=）`);
    const name = arg.slice(2, equals);
    const value = arg.slice(equals + 1);
    if (name === 'profiles') {
      if (!value) throw new Error('--profiles= 需要文件路径。');
      options.profilesPath = value;
    } else if (name === 'snapshot') {
      if (!value) throw new Error('--snapshot= 需要文件路径。');
      options.snapshotPath = value;
    } else if (name === 'gold') {
      if (!value) throw new Error('--gold= 需要文件路径。');
      options.goldPath = value;
    } else if (name === 'out-dir') {
      if (!value) throw new Error('--out-dir= 需要目录路径。');
      options.outDir = value;
    } else if (name === 'top') {
      if (!/^[1-9]\d*$/.test(value)) throw new Error(`--top= 需要正整数，收到：${value}`);
      options.top = Number(value);
    } else {
      throw new Error(`未知参数：${arg}（支持 --profiles= --snapshot= --gold= --out-dir= --top=）`);
    }
  }
  return options;
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function numberCell(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function boolCell(value: unknown): string {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return '';
}

function displayPath(path: string): string {
  const rel = relative(process.cwd(), resolve(path));
  return (rel === '' ? '.' : rel).replace(/\\/g, '/');
}

function sha256Of(content: string): { sha256: string; bytes: number } {
  return {
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

function rulePass(counts: CategoryCounts, total: number): number | null {
  return total > 0 ? (counts.A + counts.B) / total : null;
}

function formatPercent(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function assertRowWidth(rows: string[][], expected: number, label: string): void {
  for (const [index, row] of rows.entries()) {
    if (row.length !== expected) {
      throw new Error(`${label} 第 ${index + 1} 条数据列数为 ${row.length}，期望 ${expected}`);
    }
  }
}

function buildGoldReview(
  generationId: string,
  profiles: EvalProfileFixture[],
  gold: GoldFile,
): {
  fields: string[][];
  manifestRows: ReviewManifestGoldRow[];
  profiles: ReviewManifestGoldProfile[];
  queueVerdictCounts: Record<string, number>;
  rowSourceCounts: Record<string, number>;
  effectiveGoldCount: number;
  boundaryCount: number;
} {
  const profileIds = profiles.map((profile) => profile.id).sort(compareText);
  const built: Array<{
    fields: string[];
    manifest: ReviewManifestGoldRow;
    profile: string;
    sourceOrder: number;
    jobIdNumber: number;
    jobIdText: string;
  }> = [];
  const manifestProfiles: ReviewManifestGoldProfile[] = [];
  const queueVerdictCounts: Record<string, number> = {};
  const rowSourceCounts: Record<string, number> = {};
  let effectiveGoldCount = 0;
  let boundaryCount = 0;

  const bump = (target: Record<string, number>, key: string): void => {
    target[key] = (target[key] ?? 0) + 1;
  };

  for (const profileId of profileIds) {
    const goldProfile: GoldProfile | undefined = gold.profiles[profileId];
    if (!goldProfile) throw new Error(`gold 缺少画像 ${profileId}`);
    const queue: ReviewRow[] = goldProfile.review_queue ?? [];
    const queueById = new Map<number, ReviewRow>();
    for (const row of queue) {
      const id = Number(row.id);
      if (!Number.isFinite(id)) throw new Error(`gold.review_queue 中画像 ${profileId} 存在非法 id：${String(row.id)}`);
      if (queueById.has(id)) {
        throw new Error(`gold.review_queue 中画像 ${profileId} 的 job_id ${id} 重复，无法生成唯一 review_key`);
      }
      queueById.set(id, row);
    }

    const goldRows = goldProfile.gold ?? [];
    const seenGoldIds = new Set<number>();
    for (const goldJob of goldRows) {
      const id = Number(goldJob.id);
      if (!Number.isFinite(id)) throw new Error(`gold[] 中画像 ${profileId} 存在非法 id：${String(goldJob.id)}`);
      if (seenGoldIds.has(id)) {
        throw new Error(`gold[] 中画像 ${profileId} 的 job_id ${id} 重复`);
      }
      seenGoldIds.add(id);
      const queueRow = queueById.get(id);
      // 与 evaluateEvalProfiles 的有效 gold 口径一致：gold[] 且
      // review_queue 判定为 gold，或 review_queue 中没有该行。
      if (queueRow !== undefined && queueRow.verdict !== 'gold') continue;
      const key = goldReviewKey(generationId, profileId, String(id));
      const fields = [
        key,
        generationId,
        profileId,
        String(id),
        text(queueRow?.title ?? goldJob.title),
        text(queueRow?.company ?? goldJob.company),
        text(queueRow?.region ?? goldJob.region),
        text(queueRow?.verdict ?? 'gold'),
        'true',
        'effective_gold',
        text(queueRow?.role_family ?? goldJob.role_family),
        text(queueRow?.role_subfamily ?? goldJob.role_subfamily),
        boolCell(queueRow?.role_match),
        boolCell(queueRow?.stage_match),
        boolCell(queueRow?.region_match),
        text(queueRow?.stage_track),
        text(queueRow?.region_market),
        text(queueRow?.region_evidence),
        text(queueRow?.reason ?? (goldJob.reasons?.join('; ') ?? '')),
        numberCell(queueRow?.recency_rank ?? goldJob.recency_rank),
        boolCell(queueRow?.in_universe_window),
        '',
        '',
        '',
        '',
      ];
      built.push({
        fields,
        manifest: {
          review_key: key,
          profile: profileId,
          job_id: String(id),
          queue_verdict: text(queueRow?.verdict ?? 'gold'),
          in_gold: true,
          row_source: 'effective_gold',
        },
        profile: profileId,
        sourceOrder: 0,
        jobIdNumber: id,
        jobIdText: String(id),
      });
      effectiveGoldCount += 1;
      bump(queueVerdictCounts, text(queueRow?.verdict ?? 'gold'));
      bump(rowSourceCounts, 'effective_gold');
    }

    for (const queueRow of queue) {
      if (queueRow.verdict !== 'uncertain' && queueRow.verdict !== 'disputed') continue;
      const id = Number(queueRow.id);
      const key = goldReviewKey(generationId, profileId, String(id));
      const rowSource = queueRow.verdict === 'uncertain' ? 'boundary_uncertain' : 'boundary_disputed';
      const fields = [
        key,
        generationId,
        profileId,
        String(id),
        text(queueRow.title),
        text(queueRow.company),
        text(queueRow.region),
        text(queueRow.verdict),
        'false',
        rowSource,
        text(queueRow.role_family),
        text(queueRow.role_subfamily),
        boolCell(queueRow.role_match),
        boolCell(queueRow.stage_match),
        boolCell(queueRow.region_match),
        text(queueRow.stage_track),
        text(queueRow.region_market),
        text(queueRow.region_evidence),
        text(queueRow.reason),
        numberCell(queueRow.recency_rank),
        boolCell(queueRow.in_universe_window),
        '',
        '',
        '',
        '',
      ];
      built.push({
        fields,
        manifest: {
          review_key: key,
          profile: profileId,
          job_id: String(id),
          queue_verdict: text(queueRow.verdict),
          in_gold: false,
          row_source: rowSource,
        },
        profile: profileId,
        sourceOrder: queueRow.verdict === 'uncertain' ? 1 : 2,
        jobIdNumber: id,
        jobIdText: String(id),
      });
      boundaryCount += 1;
      bump(queueVerdictCounts, text(queueRow.verdict));
      bump(rowSourceCounts, rowSource);
    }
  }

  if (built.length !== effectiveGoldCount + boundaryCount) {
    throw new Error('gold-review 行数内部不一致');
  }

  built.sort((left, right) => {
    const byProfile = compareText(left.profile, right.profile);
    if (byProfile !== 0) return byProfile;
    if (left.sourceOrder !== right.sourceOrder) return left.sourceOrder - right.sourceOrder;
    if (left.jobIdNumber !== right.jobIdNumber) return left.jobIdNumber - right.jobIdNumber;
    return compareText(left.jobIdText, right.jobIdText);
  });

  for (const profileId of profileIds) {
    const profileRows = built.filter((row) => row.profile === profileId);
    const goldProfile = gold.profiles[profileId];
    manifestProfiles.push({
      id: profileId,
      label: text(goldProfile?.label ?? profileId),
      count: profileRows.length,
      effective_gold_count: profileRows.filter((row) => row.manifest.row_source === 'effective_gold').length,
      boundary_count: profileRows.filter((row) => row.manifest.row_source !== 'effective_gold').length,
    });
  }

  return {
    fields: built.map((row) => row.fields),
    manifestRows: built.map((row) => row.manifest),
    profiles: manifestProfiles,
    queueVerdictCounts,
    rowSourceCounts,
    effectiveGoldCount,
    boundaryCount,
  };
}

function main(): void {
  const options = parseCli(process.argv.slice(2));
  if (!matchScoringV2Enabled()) {
    throw new Error('AI_MATCH_SCORING_V2 未启用；本导出必须走与 R-1f CLI 相同的 v2 路径。');
  }
  const profilesFile = loadJson<ProfilesFileWithMeta>(options.profilesPath);
  const snapshot = loadJson<EvalSnapshotFile>(options.snapshotPath);
  const gold = loadJson<GoldFile>(options.goldPath);

  // Hard gate: snapshot and gold must be the same generation.
  const generation = checkGenerationIds(snapshot, gold);
  if (!generation.ok) {
    console.error(`版本校验失败：${generation.reason}`);
    console.error(`  snapshot: ${options.snapshotPath}`);
    console.error(`    generation_id: ${generation.snapshotId ?? '(缺失/为空)'}`);
    console.error(`  gold: ${options.goldPath}`);
    console.error(`    generation_id: ${generation.goldId ?? '(缺失/为空)'}`);
    process.exitCode = 2;
    return;
  }
  const generationId = generation.snapshotId;

  const results = evaluateEvalProfiles({
    profiles: profilesFile.profiles,
    snapshot,
    gold,
    top: options.top,
  });
  const sortedResults = [...results].sort((left, right) => compareText(left.id, right.id));

  const top30FieldRows: string[][] = [];
  const top30ManifestRows: ReviewManifestTop30Row[] = [];
  const top30Profiles: ReviewManifestTop30Profile[] = [];
  const totalCategoryCounts = emptyCategoryCounts();
  const top30JobIds = new Set<string>();

  for (const result of sortedResults) {
    const profileCounts = emptyCategoryCounts();
    for (const row of result.rows) {
      const position = Number(row.position);
      const jobId = Number(row.id);
      if (!Number.isInteger(position) || position < 1) {
        throw new Error(`画像 ${result.id} 的 Top30 行 position 非法：${String(row.position)}`);
      }
      if (!Number.isInteger(jobId) || jobId < 0) {
        throw new Error(`画像 ${result.id} 的 Top30 行 job id 非法：${String(row.id)}`);
      }
      const job: EvalJob | undefined = snapshot.jobs[String(jobId)];
      if (!job) throw new Error(`snapshot 缺少 Top30 岗位 ${jobId}（画像 ${result.id}）的详情`);
      const categoryRaw = text(row.category);
      if (!MACHINE_CATEGORY_SET.has(categoryRaw)) {
        throw new Error(`画像 ${result.id} 的岗位 ${jobId} 的机器类别非法：${categoryRaw}`);
      }
      const category = categoryRaw as MachineCategory;
      profileCounts[category] += 1;
      totalCategoryCounts[category] += 1;
      top30JobIds.add(String(jobId));

      const reviewKey = top30ReviewKey(generationId, result.id, String(jobId), position);
      const fields = [
        reviewKey,
        generationId,
        result.id,
        result.label,
        String(position),
        String(jobId),
        text(row.title ?? job.title),
        text(row.company ?? job.company),
        text(row.region ?? job.region),
        text(row.direction ?? job.direction),
        text(row.job_type ?? job.job_type),
        numberCell(job.experience_min_years),
        numberCell(job.experience_max_years),
        text(job.experience_text),
        text(row.created_at ?? job.created_at),
        category,
        text(row.c_subtype),
        text(row.reason),
        boolCell(row.in_gold),
        text(row.review_verdict),
        text(row.gold_role_family),
        text(row.stage_track),
        numberCell(row.recency_rank),
        '',
        '',
        '',
        '',
      ];
      top30FieldRows.push(fields);
      top30ManifestRows.push({
        review_key: reviewKey,
        profile: result.id,
        position,
        job_id: String(jobId),
        machine_category: category,
      });
    }
    const count = result.rows.length;
    top30Profiles.push({
      id: result.id,
      label: result.label,
      count,
      category_counts: profileCounts,
      rule_pass_precision: rulePass(profileCounts, count),
    });
  }
  assertRowWidth(top30FieldRows, TOP30_REVIEW_HEADER.length, 'top30-review.csv');

  const totalTop30 = top30FieldRows.length;
  const goldReview = buildGoldReview(generationId, profilesFile.profiles, gold);
  assertRowWidth(goldReview.fields, GOLD_REVIEW_HEADER.length, 'gold-review.csv');

  const exportedAt = new Date().toISOString();
  const sortedJobIds = [...top30JobIds].sort((left, right) => {
    const diff = Number(left) - Number(right);
    return diff !== 0 ? diff : compareText(left, right);
  });
  const jobsById: Record<string, Record<string, unknown>> = {};
  for (const jobId of sortedJobIds) {
    const job = snapshot.jobs[jobId];
    if (!job) continue;
    jobsById[jobId] = {
      id: job.id,
      title: job.title,
      company: job.company,
      region: job.region,
      direction: job.direction,
      audience: job.audience,
      job_type: job.job_type,
      employment_category: job.employment_category,
      sponsorship: job.sponsorship,
      experience_min_years: job.experience_min_years,
      experience_max_years: job.experience_max_years,
      experience_text: job.experience_text,
      created_at: job.created_at,
      valid_through: job.valid_through,
      is_closed: job.is_closed,
      salary_range: job.salary_range,
      deadline_source: job.deadline_source,
      salary_source: job.salary_source,
      location_source: job.location_source,
      description: job.description,
      requirements: job.requirements,
      description_length: job.description_length,
      lexical_score: job.lexical_score,
    };
  }
  const details = {
    schema: 'ai-match-r1g-top30-details-v1',
    generation_id: generationId,
    exported_at: exportedAt,
    scoring_engine: 'v2',
    top: options.top,
    note: 'jobs 按岗位 id 索引，字段取自同一代 r1f snapshot；人工复核时用于核对 JD / requirements。',
    jobs: jobsById,
    rows: top30FieldRows.map((fields) => ({
      review_key: fields[0],
      profile: fields[2],
      position: Number(fields[4]),
      job_id: fields[5],
    })),
  };

  const top30Csv = serializeReviewCsv(TOP30_REVIEW_HEADER, top30FieldRows);
  const goldCsv = serializeReviewCsv(GOLD_REVIEW_HEADER, goldReview.fields);
  const detailsJson = `${JSON.stringify(details, null, 2)}\n`;

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'top30-review.csv'), top30Csv, 'utf8');
  writeFileSync(join(outDir, 'gold-review.csv'), goldCsv, 'utf8');
  writeFileSync(join(outDir, 'top30-details.json'), detailsJson, 'utf8');

  const manifest: ReviewManifest = {
    schema: 'ai-match-r1g-review-manifest-v1',
    generation_id: generationId,
    exported_at: exportedAt,
    scoring_engine: 'v2',
    top: options.top,
    sources: {
      profiles: displayPath(options.profilesPath),
      snapshot: displayPath(options.snapshotPath),
      gold: displayPath(options.goldPath),
    },
    fixtures: {
      profiles_generated_at: text(profilesFile.generated_at) || null,
      snapshot_generated_at: snapshot.generated_at ?? null,
      gold_generated_at: gold.generated_at ?? null,
      gold_annotation: gold.annotation ?? null,
    },
    top30: {
      count: totalTop30,
      category_counts: totalCategoryCounts,
      rule_pass_precision: rulePass(totalCategoryCounts, totalTop30),
      profiles: top30Profiles,
      rows: top30ManifestRows,
    },
    gold_review: {
      count: goldReview.fields.length,
      effective_gold_count: goldReview.effectiveGoldCount,
      boundary_count: goldReview.boundaryCount,
      queue_verdict_counts: goldReview.queueVerdictCounts,
      row_source_counts: goldReview.rowSourceCounts,
      profiles: goldReview.profiles,
      rows: goldReview.manifestRows,
    },
    files: {
      'top30-review.csv': sha256Of(top30Csv),
      'gold-review.csv': sha256Of(goldCsv),
      'top30-details.json': sha256Of(detailsJson),
    },
    notes: [
      'Top30 按实际到达条数导出，没有用不合格岗位补齐到 150；空集画像（如 p3）的 CSV 只有表头，统计为 n/a。',
      '人工列（review_verdict / review_notes / reviewer / reviewed_at）导出时全部留空；machine_* 列只是机器参考，不能当成人工结论。',
      '人工复核未完成前，机器口径只能称“规则合格率”，不能称人工 precision，也不能写成 R-1 已过闸门。',
      'gold-review 只覆盖有效 gold 与 review_queue 中 uncertain/disputed 的边界项，不导出 rejected。',
      'v2 的 freshness 使用运行时 Date.now()，跨天重跑 Top30 可能微调；本 manifest 记录本次 exported_at 与实际 review_key，导入时会据此检测缺行/多行。',
      '数据源是本地 dev 镜像导出的同代夹具（不是生产库）；导出过程不读生产库、不发网络请求。',
    ],
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(join(outDir, 'manifest.json'), manifestJson, 'utf8');

  console.log(`R-1g 复核表已导出 · generation_id=${generationId} · scoring_engine=v2 · top=${options.top}`);
  console.log('profile                 实际条数  A   B  C  D  规则合格率');
  for (const profile of top30Profiles) {
    console.log(
      `${profile.id.padEnd(24)} ${String(profile.count).padStart(8)}  ${String(profile.category_counts.A).padStart(2)}  `
        + `${String(profile.category_counts.B).padStart(2)} ${String(profile.category_counts.C).padStart(2)} `
        + `${String(profile.category_counts.D).padStart(2)}  ${formatPercent(profile.rule_pass_precision).padStart(10)}`,
    );
  }
  console.log(
    `${'合计'.padEnd(24)} ${String(totalTop30).padStart(8)}  ${String(totalCategoryCounts.A).padStart(2)}  `
      + `${String(totalCategoryCounts.B).padStart(2)} ${String(totalCategoryCounts.C).padStart(2)} `
      + `${String(totalCategoryCounts.D).padStart(2)}  ${formatPercent(rulePass(totalCategoryCounts, totalTop30)).padStart(10)}`,
  );
  console.log(
    `gold-review: ${goldReview.fields.length} 行 = 有效 gold ${goldReview.effectiveGoldCount} + 边界 ${goldReview.boundaryCount}`
      + `（${Object.entries(goldReview.queueVerdictCounts).sort(([a], [b]) => compareText(a, b)).map(([k, v]) => `${k}=${v}`).join(', ')}）`,
  );
  console.log(`输出目录：${displayPath(options.outDir)}`);
  for (const name of ['top30-review.csv', 'gold-review.csv', 'top30-details.json', 'manifest.json']) {
    console.log(`  - ${name}`);
  }
  console.log('人工列全部留空；人工复核未完成，当前只能称“规则合格率”，不能称人工 precision。');
  if (top30Profiles.some((profile) => profile.count === 0)) {
    console.log('注意：存在 0 条 Top30 的画像（CSV 只有表头，统计为 n/a），没有补齐任何不合格岗位。');
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
