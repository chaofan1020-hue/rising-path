/**
 * Blind LLM-as-a-Judge cross-audit for R-1g (lightweight replacement when full
 * 2-3 person-day manual review is skipped).
 *
 * Honesty contract:
 *  - The LLM NEVER sees v2 scores, machine_category, or in_gold.
 *  - Output is labeled `llm-judge-v1` (independent cross-audit), NEVER forged
 *    as human sign-off or `human_reviewed`.
 *  - Emits `llm-judge-disagreements.csv` containing ONLY the rows where v2
 *    rules and the LLM disagree so a human can spot-check 5-15 rows in minutes.
 *
 * Usage:
 *   pnpm exec tsx scripts/judge-ai-match-review.ts --dry-run
 *   pnpm exec tsx scripts/judge-ai-match-review.ts --model=qwen-flash
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import dotenv from 'dotenv';

import { createTextProviderClient } from '../src/lib/ai/text-provider';
import { parseCsvRecords, serializeReviewCsv } from './lib/ai-match-review-table';

dotenv.config({ path: join(process.cwd(), '.env.local') });

type JudgeVerdict = '合格' | '硬条件不符' | '仅职级未证明';

interface ProfileEntry {
  id: string;
  label: string;
  segmentation?: {
    careerStage?: string;
    regions?: string[];
    targetRole?: string;
    summary?: string;
  };
  profile?: {
    intention?: { roles?: string[]; locations?: string[]; visaStatus?: string };
    skills?: string[];
  };
}

interface DetailRow {
  title?: string;
  company?: string;
  region?: string;
  job_type?: string;
  experience_min_years?: number | null;
  experience_text?: string | null;
  sponsorship?: string | null;
  description?: string | null;
  requirements?: string | null;
}

interface JudgeItemResult {
  review_key: string;
  profile_id: string;
  rank: number;
  job_id: string;
  title: string;
  company: string;
  region: string;
  machine_category: string;
  judge_verdict: JudgeVerdict;
  reason: string;
  evidence_quote: string;
  disagrees_with_v2: boolean;
}

const VALID_VERDICTS = new Set<JudgeVerdict>(['合格', '硬条件不符', '仅职级未证明']);

function parseArgs(argv: string[]) {
  let inDir = 'tmp/r1g-review';
  let model = process.env.AI_JUDGE_MODEL || 'qwen-flash';
  let dryRun = false;
  let limit = 0;
  let concurrency = 6;
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--dry-run') dryRun = true;
    else if (arg.startsWith('--in-dir=')) inDir = arg.slice('--in-dir='.length);
    else if (arg.startsWith('--model=')) model = arg.slice('--model='.length);
    else if (arg.startsWith('--limit=')) limit = Math.max(0, Number(arg.slice('--limit='.length)) || 0);
    else if (arg.startsWith('--concurrency=')) concurrency = Math.max(1, Math.min(12, Number(arg.slice('--concurrency='.length)) || 6));
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { inDir, model, dryRun, limit, concurrency };
}

function buildBlindPrompt(profile: ProfileEntry | undefined, row: Record<string, string>, detail: DetailRow | undefined): string {
  const seg = profile?.segmentation || {};
  const intent = profile?.profile?.intention || {};
  const jdExcerpt = `${detail?.description || ''}\n${detail?.requirements || ''}`.trim().slice(0, 1200);
  return [
    '你是严格的招聘质量审计员。请根据候选人画像与岗位信息，独立判断该岗位是否适合推荐给这位候选人。',
    '只能输出严格 JSON：{"verdict":"合格"|"硬条件不符"|"仅职级未证明","reason":"一句话中文理由","evidence":"从岗位信息摘录的原文短语"}',
    '',
    '判定口径：',
    '- 合格：目标地区一致、目标职能/子族一致（例如软件工程不含机械/电气/硬件测试）、职级与经验要求匹配、无明确签证冲突。',
    '- 硬条件不符：地区明显不对、职能/子族不对（如机械岗推给软件岗）、或明确要求高职级/超标经验年限/拒签。',
    '- 仅职级未证明：地区与职能都对，但岗位未写明校招/应届/年限，无法确认是否接受应届或当前经验段。',
    '',
    `【候选人画像】${profile?.label || row.profile_id}`,
    `- 阶段：${seg.careerStage || '未知'}`,
    `- 目标地区：${(seg.regions || intent.locations || []).join(', ') || '未知'}`,
    `- 目标职位：${[seg.targetRole, ...(intent.roles || [])].filter(Boolean).join(', ') || '未知'}`,
    `- 签证状态：${intent.visaStatus || '未知'}`,
    `- 技能：${(profile?.profile?.skills || []).slice(0, 12).join(', ') || '无'}`,
    '',
    '【岗位信息】',
    `- 标题：${detail?.title || row.title || ''}`,
    `- 公司：${detail?.company || row.company || ''}`,
    `- 地区：${detail?.region || row.region || ''}`,
    `- 类型：${detail?.job_type || row.job_type || '未注明'}`,
    `- 经验要求：min=${detail?.experience_min_years ?? '未注明'} text=${detail?.experience_text || '无'}`,
    `- 签证标注：${detail?.sponsorship || 'unknown'}`,
    `- JD 摘录：${jdExcerpt || '（无正文）'}`,
  ].join('\n');
}

function parseJudgeJson(raw: string): { verdict: JudgeVerdict; reason: string; evidence: string } {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Non-JSON judge output: ${raw.slice(0, 160)}`);
  const parsed = JSON.parse(match[0]) as Record<string, unknown>;
  const verdict = String(parsed.verdict || '').trim() as JudgeVerdict;
  if (!VALID_VERDICTS.has(verdict)) {
    throw new Error(`Invalid judge verdict: ${verdict}`);
  }
  return {
    verdict,
    reason: String(parsed.reason || '').trim().slice(0, 200),
    evidence: String(parsed.evidence || '').trim().slice(0, 200),
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const top30Path = join(opts.inDir, 'top30-review.csv');
  const detailsPath = join(opts.inDir, 'top30-details.json');
  const profilesPath = join(process.cwd(), 'scripts/fixtures/ai-match-eval/profiles.json');

  const records = parseCsvRecords(readFileSync(top30Path, 'utf8'));
  const rawDetails = JSON.parse(readFileSync(detailsPath, 'utf8')) as { jobs?: Record<string, DetailRow> } & Record<string, DetailRow>;
  const details: Record<string, DetailRow> = rawDetails.jobs && typeof rawDetails.jobs === 'object' ? rawDetails.jobs : rawDetails;
  const profilesFile = JSON.parse(readFileSync(profilesPath, 'utf8')) as { profiles: ProfileEntry[] };
  const profileById = new Map(profilesFile.profiles.map((p) => [p.id, p]));

  const header = records[0]?.fields || [];
  const rows = records.slice(1).map((rec) => {
    const obj: Record<string, string> = {};
    header.forEach((col, i) => { obj[col] = rec.fields[i] ?? ''; });
    obj.profile_id = obj.profile_id || obj.profile || '';
    obj.rank = obj.rank || obj.position || '0';
    return obj;
  });
  const targetRows = opts.limit > 0 ? rows.slice(0, opts.limit) : rows;

  if (opts.dryRun) {
    const sample = targetRows[0];
    console.log(`[dry-run] loaded ${targetRows.length} rows from ${top30Path}, model=${opts.model}`);
    if (sample) {
      const prompt = buildBlindPrompt(profileById.get(sample.profile_id), sample, details[sample.job_id]);
      console.log(`[dry-run] sample prompt chars=${prompt.length}, contains machine_category=${prompt.includes(sample.machine_category || '__none__')}`);
    }
    return;
  }

  const client = createTextProviderClient({ model: opts.model, timeoutMs: 30_000 });
  const results: JudgeItemResult[] = new Array(targetRows.length);
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= targetRows.length) return;
      const row = targetRows[idx];
      const prompt = buildBlindPrompt(profileById.get(row.profile_id), row, details[row.job_id]);
      const chunk = await client.invoke(
        [
          { role: 'system', content: '你是严格的招聘岗位匹配审计员，只输出合法 JSON。' },
          { role: 'user', content: prompt },
        ],
        { temperature: 0, thinking: 'disabled' },
      );
      const judged = parseJudgeJson(chunk.content);
      const v2Passed = row.machine_category === 'A' || row.machine_category === 'B';
      const disagrees = (v2Passed && judged.verdict !== '合格') || (!v2Passed && judged.verdict === '合格');

      results[idx] = {
        review_key: row.review_key,
        profile_id: row.profile_id,
        rank: Number(row.rank || 0),
        job_id: row.job_id,
        title: row.title || '',
        company: row.company || '',
        region: row.region || '',
        machine_category: row.machine_category || '',
        judge_verdict: judged.verdict,
        reason: judged.reason,
        evidence_quote: judged.evidence,
        disagrees_with_v2: disagrees,
      };
      completed += 1;
      if (completed % 15 === 0 || completed === targetRows.length) {
        console.log(`[judge] ${completed}/${targetRows.length} done`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, targetRows.length) }, () => worker()));

  const byProfile = new Map<string, { total: number; pass: number; hardFail: number; unproven: number; disagree: number }>();
  for (const item of results) {
    const bucket = byProfile.get(item.profile_id) || { total: 0, pass: 0, hardFail: 0, unproven: 0, disagree: 0 };
    bucket.total += 1;
    if (item.judge_verdict === '合格') bucket.pass += 1;
    else if (item.judge_verdict === '硬条件不符') bucket.hardFail += 1;
    else bucket.unproven += 1;
    if (item.disagrees_with_v2) bucket.disagree += 1;
    byProfile.set(item.profile_id, bucket);
  }

  const summary = [...byProfile.entries()].map(([profileId, b]) => ({
    profile_id: profileId,
    total: b.total,
    pass: b.pass,
    hard_fail: b.hardFail,
    stage_unproven: b.unproven,
    disagreements: b.disagree,
    llm_judge_pass_rate: b.total > 0 ? Number((b.pass / b.total).toFixed(4)) : null,
  }));

  const report = {
    schema: 'ai-match-llm-judge-v1',
    note: 'LLM 独立交叉审计口径，非人工签字复核',
    model: opts.model,
    judged_at: new Date().toISOString(),
    total_judged: results.length,
    disagreement_count: results.filter((r) => r.disagrees_with_v2).length,
    profiles: summary,
    items: results,
  };

  const reportPath = join(opts.inDir, 'llm-judge-report.json');
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const disagreements = results.filter((r) => r.disagrees_with_v2);
  const disHeader = [
    'review_key', 'profile_id', 'rank', 'job_id', 'title', 'company', 'region',
    'machine_category', 'judge_verdict', 'reason', 'evidence_quote',
  ];
  const disCsv = serializeReviewCsv(
    disHeader,
    disagreements.map((r) => [
      r.review_key, r.profile_id, String(r.rank), r.job_id, r.title, r.company, r.region,
      r.machine_category, r.judge_verdict, r.reason, r.evidence_quote,
    ]),
  );
  const disPath = join(opts.inDir, 'llm-judge-disagreements.csv');
  writeFileSync(disPath, disCsv, 'utf8');

  console.log(`\nLLM 独立交叉审计完成（非人工签字）· model=${opts.model}`);
  for (const row of summary) {
    const pct = row.llm_judge_pass_rate !== null ? `${(row.llm_judge_pass_rate * 100).toFixed(1)}%` : 'n/a';
    console.log(`  ${row.profile_id.padEnd(24)} n=${row.total} 合格=${row.pass} 硬不符=${row.hard_fail} 职级未证=${row.stage_unproven} 冲突=${row.disagreements} 审计通过率=${pct}`);
  }
  console.log(`报告：${reportPath}`);
  console.log(`仅需抽检的冲突项（${disagreements.length} 条）：${disPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
