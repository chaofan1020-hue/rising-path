/**
 * R-1g — 导入并校验填写后的 Top30 / gold 人工复核表，输出两套口径。
 *
 *   pnpm exec tsx scripts/import-ai-match-review.ts
 *   pnpm exec tsx scripts/import-ai-match-review.ts \
 *     --top30=tmp/r1g-review/top30-review.csv \
 *     --gold=tmp/r1g-review/gold-review.csv \
 *     --manifest=tmp/r1g-review/manifest.json \
 *     --reviewer="复核人" --reviewed-at=2026-12-16 \
 *     --json=tmp/r1g-review/import-report.json
 *
 * 校验（任何一项失败都非零退出，并在错误里给出行号）：
 * - generation_id 与 manifest 一致；review_key 唯一、格式正确；
 * - 缺失行 / 新增行（对 manifest 的预期键集合）；
 * - 人工枚举只能是 空 / 合格 / 硬条件不符 / 仅职级未证明；
 * - BOM / CRLF / 引号 / 引号内换行的严格 RFC4180 解析；
 * - 机器参考列（machine_category / queue_verdict / in_gold / row_source）
 *   被改动时报错，防止把机器口径误当人工结论。
 *
 * 输出：
 * - 机器口径：规则合格率 + A/B/C/D 分类（绝不叫人工 precision）；
 * - 人工复核：逐画像与合计的 合格 / 硬条件不符 / 仅职级未证明 / 覆盖率；
 *   “人工 precision@30” 只在全部必填 top30 行填完且已签名时产出，否则只报
 *   待复核进度并标注“部分样本，不作 R-1 闸门”；
 * - gold 复核表单独统计已复核/确认/移除，不进入人工 precision 分母。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import {
  ReviewValidationError,
  renderImportReport,
  validateAndImportReview,
  type ReviewManifest,
} from './lib/ai-match-review-table';

const DEFAULT_TOP30 = 'tmp/r1g-review/top30-review.csv';
const DEFAULT_GOLD = 'tmp/r1g-review/gold-review.csv';
const DEFAULT_MANIFEST = 'tmp/r1g-review/manifest.json';

interface CliOptions {
  top30Path: string;
  goldPath: string;
  manifestPath: string;
  reviewer: string | null;
  reviewedAt: string | null;
  jsonPath: string | null;
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    top30Path: DEFAULT_TOP30,
    goldPath: DEFAULT_GOLD,
    manifestPath: DEFAULT_MANIFEST,
    reviewer: null,
    reviewedAt: null,
    jsonPath: null,
  };
  for (const arg of argv) {
    if (!arg.startsWith('--')) throw new Error(`未知的位置参数：${arg}`);
    const equals = arg.indexOf('=');
    if (equals < 0) {
      throw new Error(
        `未知参数：${arg}（支持 --top30= --gold= --manifest= --reviewer= --reviewed-at= --json=）`,
      );
    }
    const name = arg.slice(2, equals);
    const value = arg.slice(equals + 1);
    if (name === 'top30') {
      if (!value) throw new Error('--top30= 需要文件路径。');
      options.top30Path = value;
    } else if (name === 'gold') {
      if (!value) throw new Error('--gold= 需要文件路径。');
      options.goldPath = value;
    } else if (name === 'manifest') {
      if (!value) throw new Error('--manifest= 需要文件路径。');
      options.manifestPath = value;
    } else if (name === 'reviewer') {
      if (!value.trim()) throw new Error('--reviewer= 需要非空复核人。');
      options.reviewer = value.trim();
    } else if (name === 'reviewed-at' || name === 'reviewed_at') {
      if (!value.trim()) throw new Error(`--${name}= 需要非空日期。`);
      options.reviewedAt = value.trim();
    } else if (name === 'json') {
      if (!value) throw new Error('--json= 需要输出路径。');
      options.jsonPath = value;
    } else {
      throw new Error(
        `未知参数：${arg}（支持 --top30= --gold= --manifest= --reviewer= --reviewed-at= --json=）`,
      );
    }
  }
  return options;
}

function readText(path: string, label: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String((error as { code?: unknown }).code) : '';
    throw new Error(`无法读取 ${label}（${path}）${code ? `：${code}` : ''}；请先运行导出命令，或检查路径参数。`);
  }
}

function displayPath(path: string): string {
  const rel = relative(process.cwd(), resolve(path));
  return (rel === '' ? '.' : rel).replace(/\\/g, '/');
}

function main(): void {
  const options = parseCli(process.argv.slice(2));
  const manifestText = readText(options.manifestPath, 'manifest.json');
  let manifest: ReviewManifest;
  try {
    manifest = JSON.parse(manifestText) as ReviewManifest;
  } catch (error) {
    throw new Error(`manifest.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  const top30Csv = readText(options.top30Path, 'top30-review.csv');
  const goldCsv = readText(options.goldPath, 'gold-review.csv');

  const report = validateAndImportReview({
    top30Csv,
    goldCsv,
    manifest,
    signature: {
      reviewer: options.reviewer,
      reviewedAt: options.reviewedAt,
    },
  });

  console.log(renderImportReport(report, displayPath(options.manifestPath)));

  if (options.jsonPath) {
    const jsonReport = {
      ...report,
      manifest_path: displayPath(options.manifestPath),
      top30_csv: displayPath(options.top30Path),
      gold_csv: displayPath(options.goldPath),
      disclaimer: '机器口径是规则合格率/分类，不是人工 precision；只有 final_precision_ready=true 时 final_precision_at_30 才是最终人工数字。',
      generated_at: new Date().toISOString(),
    };
    writeFileSync(options.jsonPath, `${JSON.stringify(jsonReport, null, 2)}\n`, 'utf8');
    console.log(`JSON 报告已写入：${displayPath(options.jsonPath)}`);
  }
}

try {
  main();
} catch (error) {
  if (error instanceof ReviewValidationError) {
    console.error(`校验失败（${error.errors.length} 项），导入中止（未产出统计）：`);
    for (const message of error.errors) console.error(`  - ${message}`);
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
  process.exitCode = 1;
}
