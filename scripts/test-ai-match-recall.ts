/**
 * R-1f — v2 离线评测 CLI（snapshot 与 gold 同代校验 + 分画像 A/B/C/D 报告）。
 *
 * 读取冻结的 v2 评测夹具（默认 `scripts/fixtures/ai-match-eval/`），
 * 按与生产一致的路径（sponsorship 过滤 → `scoreMatchFeatures` →
 * `selectMatchCandidates(..., top=N)`）给每个画像取 Top-N，再按 gold 标注
 * 规则归类：
 *
 *   A  gold[] 命中
 *   B  通过 v2 选择门且通过 gold 规则，但未进 gold[]（规则合格）
 *   C  通过 v2 选择门但不符合 gold 规则（role / stage / region / JD 冲突）
 *   D  本应被 v2 选择门拦截却出现在 Top-N（真实缺陷）
 *
 * 报告口径与 `scripts/audit-ai-match-top30.ts` 共用
 * `scripts/lib/ai-match-eval-report.ts`，两者不会各算一套。
 *
 * 版本校验：snapshot 与 gold 顶层都必须带非空 `generation_id` 且完全相同，
 * 否则不做评测、向 stderr 打印两个文件路径和两边 id（或“缺失”），退出码 2。
 *
 * 本脚本只走 v2：进程内设置 `AI_MATCH_SCORING_V2=1`，所以裸命令即可运行。
 *
 * Usage:
 *   pnpm tsx scripts/test-ai-match-recall.ts
 *   pnpm tsx scripts/test-ai-match-recall.ts --offline \
 *     --snapshot=scripts/fixtures/ai-match-eval/snapshot-v8-6000.json \
 *     --gold=scripts/fixtures/ai-match-eval/gold-set.json
 *   pnpm tsx scripts/test-ai-match-recall.ts --top=30 --json=tmp/recall.json
 *
 * Flags:
 *   --snapshot=<path>   排序快照（默认 snapshot-v8-6000.json）
 *   --gold=<path>       gold 标注（默认 gold-set.json）
 *   --profiles=<path>   画像定义（默认 profiles.json）
 *   --top=<n>           Top-N，默认 30
 *   --json=<path>       写出完整 JSON（含分画像汇总与逐行明细）
 *   --json              兼容旧用法：把完整 JSON 打到 stdout（不打印表格）
 *   --offline           兼容旧用法；本脚本本身只读快照，不连数据库
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  checkGenerationIds,
  evaluateEvalProfiles,
  type EvalProfileResult,
  type EvalProfilesFile,
  type EvalSnapshotFile,
  type GoldFile,
} from './lib/ai-match-eval-report';

// v2-only CLI: enable the v2 scoring/selection path before the first evaluation
// call. Every v2 check reads process.env lazily, so the bare command works
// without callers having to export AI_MATCH_SCORING_V2.
process.env.AI_MATCH_SCORING_V2 = '1';

const FIXTURES = join(process.cwd(), 'scripts/fixtures/ai-match-eval');
const DEFAULT_PROFILES = join(FIXTURES, 'profiles.json');
const DEFAULT_SNAPSHOT = join(FIXTURES, 'snapshot-v8-6000.json');
const DEFAULT_GOLD = join(FIXTURES, 'gold-set.json');
const DEFAULT_TOP = 30;

interface CliOptions {
  profilesPath: string;
  snapshotPath: string;
  goldPath: string;
  top: number;
  jsonPath: string | null;
  jsonToStdout: boolean;
  offline: boolean;
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    profilesPath: DEFAULT_PROFILES,
    snapshotPath: DEFAULT_SNAPSHOT,
    goldPath: DEFAULT_GOLD,
    top: DEFAULT_TOP,
    jsonPath: null,
    jsonToStdout: false,
    offline: false,
  };
  const valueOf = (arg: string, name: string): string | null => {
    const prefix = `--${name}=`;
    return arg.startsWith(prefix) ? arg.slice(prefix.length) : null;
  };
  for (const arg of argv) {
    if (!arg.startsWith('--')) {
      throw new Error(`未知的位置参数：${arg}`);
    }
    if (arg === '--offline') {
      options.offline = true;
    } else if (arg === '--online' || arg.startsWith('--online=')) {
      throw new Error('本脚本只支持离线快照评测，不再支持 --online。');
    } else if (arg === '--json') {
      options.jsonToStdout = true;
    } else if (valueOf(arg, 'json') !== null) {
      const value = valueOf(arg, 'json') as string;
      if (!value) throw new Error('--json= 需要输出路径。');
      options.jsonPath = value;
    } else {
      const snapshot = valueOf(arg, 'snapshot');
      const gold = valueOf(arg, 'gold');
      const profiles = valueOf(arg, 'profiles');
      const top = valueOf(arg, 'top');
      if (snapshot !== null) {
        if (!snapshot) throw new Error('--snapshot= 需要文件路径。');
        options.snapshotPath = snapshot;
      } else if (gold !== null) {
        if (!gold) throw new Error('--gold= 需要文件路径。');
        options.goldPath = gold;
      } else if (profiles !== null) {
        if (!profiles) throw new Error('--profiles= 需要文件路径。');
        options.profilesPath = profiles;
      } else if (top !== null) {
        if (!/^[1-9]\d*$/.test(top)) throw new Error(`--top= 需要正整数，收到：${top}`);
        options.top = Number(top);
      } else {
        throw new Error(`未知参数：${arg}（支持 --snapshot= --gold= --profiles= --top= --json= --json --offline）`);
      }
    }
  }
  return options;
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function formatRatio(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function displayWidth(value: string): number {
  let width = 0;
  for (const char of value) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(char) ? 2 : 1;
  }
  return width;
}

function padCell(value: string, width: number): string {
  return `${value}${' '.repeat(Math.max(0, width - displayWidth(value)))}`;
}

function renderTable(results: EvalProfileResult[], top: number): string {
  const headers = [
    'id',
    'label',
    `Top${top}`,
    'A',
    'B',
    'C',
    'D',
    `Recall@${top}`,
    `规则合格率 precision@${top}`,
    '新鲜度(created_at>gold最新)',
  ];
  const rows: string[][] = results.map((result) => {
    const summary = result.summary;
    return [
      result.id,
      result.label,
      String(summary.top_count),
      String(summary.category_counts.A),
      String(summary.category_counts.B),
      String(summary.category_counts.C),
      String(summary.category_counts.D),
      formatRatio(summary.recall_at_top),
      formatRatio(summary.rule_pass_precision_at_top),
      String(summary.created_after_newest_gold),
    ];
  });
  const totalTop = results.reduce((sum, result) => sum + result.summary.top_count, 0);
  const totalGold = results.reduce((sum, result) => sum + result.summary.gold_total, 0);
  const totalA = results.reduce((sum, result) => sum + result.summary.category_counts.A, 0);
  const totalB = results.reduce((sum, result) => sum + result.summary.category_counts.B, 0);
  const totalC = results.reduce((sum, result) => sum + result.summary.category_counts.C, 0);
  const totalD = results.reduce((sum, result) => sum + result.summary.category_counts.D, 0);
  const totalFresh = results.reduce((sum, result) => sum + result.summary.created_after_newest_gold, 0);
  rows.push([
    '合计',
    '',
    String(totalTop),
    String(totalA),
    String(totalB),
    String(totalC),
    String(totalD),
    formatRatio(totalGold > 0 ? totalA / totalGold : null),
    formatRatio(totalTop > 0 ? (totalA + totalB) / totalTop : null),
    String(totalFresh),
  ]);

  const widths = headers.map((header, index) => Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[index]))));
  const formatRow = (cells: string[]) => cells.map((cell, index) => padCell(cell, widths[index])).join('  ').trimEnd();
  const separator = widths.map((width) => '-'.repeat(width)).join('  ');
  return [formatRow(headers), separator, ...rows.map(formatRow)].join('\n');
}

function buildJsonOutput(
  results: EvalProfileResult[],
  options: CliOptions,
  snapshot: EvalSnapshotFile,
  gold: GoldFile,
  generationId: string,
) {
  return {
    generated_at: new Date().toISOString(),
    scoring_engine: 'v2',
    mode: 'offline',
    top: options.top,
    generation_id: generationId,
    fixtures: {
      profiles: options.profilesPath,
      snapshot: options.snapshotPath,
      gold: options.goldPath,
      snapshot_generated_at: snapshot.generated_at ?? null,
      gold_generated_at: gold.generated_at ?? null,
    },
    profiles: results.map((result) => result.summary),
    rows: results.flatMap((result) => result.rows.map((row) => ({ profile: result.id, ...row }))),
  };
}

function main() {
  const options = parseCli(process.argv.slice(2));
  const profilesFile = loadJson<EvalProfilesFile>(options.profilesPath);
  const snapshot = loadJson<EvalSnapshotFile>(options.snapshotPath);
  const gold = loadJson<GoldFile>(options.goldPath);

  // Hard gate before any evaluation work: snapshot and gold must be the same
  // generation, otherwise recall/precision would compare across frozen windows.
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

  const results = evaluateEvalProfiles({
    profiles: profilesFile.profiles,
    snapshot,
    gold,
    top: options.top,
  });

  if (options.jsonToStdout) {
    console.log(JSON.stringify(buildJsonOutput(results, options, snapshot, gold, generation.snapshotId), null, 2));
    return;
  }

  console.log(`AI 匹配 v2 离线评测 · top=${options.top} · generation_id=${generation.snapshotId}`);
  console.log(renderTable(results, options.top));

  if (options.jsonPath) {
    writeFileSync(
      options.jsonPath,
      JSON.stringify(buildJsonOutput(results, options, snapshot, gold, generation.snapshotId), null, 2),
    );
    console.log(`json written to ${options.jsonPath}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
