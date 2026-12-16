/**
 * R-1d — one-off audit of what the v2 Top-30 actually contains.
 *
 * Read-only analysis: it reads the frozen eval fixtures
 * (`profiles.json`, `snapshot-v8-6000.json`, `gold-set.json`) and re-runs the
 * real v2 scoring + selection path (`AI_MATCH_SCORING_V2=1`, `--top=30`) to
 * classify every returned job as:
 *
 *   A  in the effective gold set
 *   B  passes the v2 gate AND the gold annotation rules (region / stage /
 *      role family) but is not in gold[] — "eligible, just not in the newest
 *      slice" (recency rank beyond gold, company cap, …)
 *   C  passes the v2 gate but deviates from the gold rules (role family /
 *      stage / region / JD conflict)
 *   D  should have been blocked by the v2 gate yet appears in Top-30 (a real
 *      bug)
 *
 * The shared classification / statistics live in
 * `scripts/lib/ai-match-eval-report.ts`; this CLI keeps the audit output
 * shape (`recall_at_30`, `top30_*`, …) unchanged.
 *
 * Usage:
 *   $env:AI_MATCH_SCORING_V2='1'
 *   pnpm tsx scripts/audit-ai-match-top30.ts
 *   pnpm tsx scripts/audit-ai-match-top30.ts --json=tmp/r1d-audit-detail.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { matchScoringV2Enabled } from '../src/lib/ai-match-scoring-v2';
import {
  evaluateEvalProfiles,
  type EvalProfileFixture,
  type EvalSnapshotFile,
  type GoldFile,
} from './lib/ai-match-eval-report';

const FIXTURES = join(process.cwd(), 'scripts/fixtures/ai-match-eval');

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function main() {
  if (!matchScoringV2Enabled()) {
    throw new Error('请以 AI_MATCH_SCORING_V2=1 运行（本审计只针对 v2 路径）。');
  }
  const argValue = (name: string): string | null => {
    const prefix = `--${name}=`;
    const found = process.argv.find((arg) => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : null;
  };
  const snapshotArg = argValue('snapshot');
  const goldArg = argValue('gold');
  const profilesArg = argValue('profiles');
  const profilesPath = profilesArg || join(FIXTURES, 'profiles.json');
  const snapshotPath = snapshotArg || join(FIXTURES, 'snapshot-v8-6000.json');
  const goldPath = goldArg || join(FIXTURES, 'gold-set.json');
  const profilesFile = loadJson<{ profiles: EvalProfileFixture[] }>(profilesPath);
  const snapshot = loadJson<EvalSnapshotFile>(snapshotPath);
  const gold = loadJson<GoldFile>(goldPath);
  const TOP = 30;

  const results = evaluateEvalProfiles({
    profiles: profilesFile.profiles,
    snapshot,
    gold,
    top: TOP,
  });

  const detail: Array<Record<string, unknown>> = [];
  const profileSummaries: Array<Record<string, unknown>> = [];

  for (const result of results) {
    const summary = result.summary;
    profileSummaries.push({
      id: summary.id,
      label: summary.label,
      top_count: summary.top_count,
      gold_total: summary.gold_total,
      recall_at_30: summary.recall_at_top,
      rule_pass_precision_at_30: summary.rule_pass_precision_at_top,
      category_counts: summary.category_counts,
      category_share: summary.category_share,
      c_subtypes: summary.c_subtypes,
      top30_recency_rank: summary.top_recency_rank,
      gold_recency_rank: summary.gold_recency_rank,
      b_recency_rank: summary.b_recency_rank,
      vintage: {
        gold_universe_newest_created_at: summary.vintage.gold_universe_newest_created_at,
        newest_gold_created_at: summary.vintage.newest_gold_created_at,
        top30_created_after_gold_universe_newest: summary.vintage.top_created_after_gold_universe_newest,
        top30_created_after_newest_gold: summary.vintage.top_created_after_newest_gold,
        top30_not_in_review_queue: summary.vintage.top_not_in_review_queue,
        top30_in_review_queue_with_rank: summary.vintage.top_in_review_queue_with_rank,
        b_from_frozen_universe_cap_excluded: summary.vintage.b_from_frozen_universe_cap_excluded,
        b_created_after_gold_universe_newest: summary.vintage.b_created_after_gold_universe_newest,
        b_created_after_newest_gold: summary.vintage.b_created_after_newest_gold,
      },
      non_gold: summary.non_gold,
      missing_review_queue: summary.missing_review_queue,
      d_rows: summary.d_rows,
    });

    for (const row of result.rows) detail.push({ profile: summary.id, ...row });
  }

  const output = {
    generated_at: new Date().toISOString(),
    scoring_engine: 'v2',
    top: TOP,
    fixtures: {
      profiles: profilesPath,
      snapshot: snapshotPath,
      gold: goldPath,
      snapshot_generated_at: snapshot.generated_at ?? null,
      gold_annotation: gold.annotation,
      gold_generated_at: gold.generated_at ?? null,
    },
    profiles: profileSummaries,
  };

  const jsonArg = process.argv.find((arg) => arg.startsWith('--json='));
  if (jsonArg) {
    const outPath = jsonArg.slice('--json='.length);
    writeFileSync(outPath, JSON.stringify({ ...output, rows: detail }, null, 2));
    console.log(`detail written to ${outPath}`);
  }

  console.log(JSON.stringify(output, null, 2));
}

main();
