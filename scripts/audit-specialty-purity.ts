/**
 * Read-only purity & distribution audit for `classifyJobSpecialty`.
 *
 * Fetches a representative sample of active jobs (either via `--prod-ssh`
 * reading top-ranked live rows over SSH or via local Supabase credentials),
 * runs `classifyJobSpecialty` on every row, and prints per-track counts plus
 * sample titles so every bucket can be manually inspected for >= 95% purity.
 *
 * Usage:
 *   pnpm exec tsx scripts/audit-specialty-purity.ts --prod-ssh --limit=40000 --samples=8
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import {
  classifyJobSpecialty,
  SPECIALTY_TRACK_VALUES,
  type SpecialtyTrack,
} from '../src/lib/job-specialty';

interface SampleRow {
  id: number;
  company: string;
  title: string;
  job_function: string | null;
}

function parseArg(prefix: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const n = Number.parseInt(hit.slice(prefix.length), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function loadRowsViaProdSsh(limit: number): SampleRow[] {
  const envText = fs.readFileSync('.deploy.env', 'utf8');
  const env: Record<string, string> = {};
  for (const line of envText.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  const sql = `
    SELECT id, company, title, job_function
    FROM public.jobs_v3
    WHERE is_active = true
      AND coalesce(is_closed, false) = false
      AND display_status IN ('listed', 'enriched')
    ORDER BY company_tier_rank DESC NULLS LAST, id DESC
    LIMIT ${limit};
  `;
  const raw = execFileSync(
    'ssh',
    [
      '-i', env.PROD_SSH_KEY,
      '-o', 'StrictHostKeyChecking=no',
      env.PROD_HOST,
      `sudo docker exec -i liorvix-supabase-db psql -U postgres -d postgres -A -F $'\\t' -t`,
    ],
    { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 },
  );
  const rows: SampleRow[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    rows.push({
      id: Number(parts[0]),
      company: parts[1] ?? '',
      title: parts[2] ?? '',
      job_function: parts[3] || null,
    });
  }
  return rows;
}

function main() {
  const limit = parseArg('--limit=', 40000);
  const sampleSize = parseArg('--samples=', 8);
  const onlyTrackArg = process.argv.find((a) => a.startsWith('--track='));
  const onlyTrack = onlyTrackArg ? onlyTrackArg.slice('--track='.length) : null;

  const rows = loadRowsViaProdSsh(limit);
  console.log(`Loaded ${rows.length} top-ranked live active rows for purity audit.\n`);

  const counts = new Map<SpecialtyTrack, number>();
  const samples = new Map<SpecialtyTrack, SampleRow[]>();
  const seenCompanyPerTrack = new Map<SpecialtyTrack, Map<string, number>>();
  let domainTech = 0;
  let domainFinance = 0;
  let domainOther = 0;
  let unclassified = 0;

  for (const t of SPECIALTY_TRACK_VALUES) {
    counts.set(t, 0);
    samples.set(t, []);
    seenCompanyPerTrack.set(t, new Map());
  }

  for (const row of rows) {
    const res = classifyJobSpecialty({ title: row.title, company: row.company });
    if (res.tracks.length === 0) {
      unclassified += 1;
      continue;
    }
    if (res.domain === 'tech') domainTech += 1;
    else if (res.domain === 'finance') domainFinance += 1;
    else if (res.domain === 'other') domainOther += 1;

    for (const track of res.tracks) {
      counts.set(track, (counts.get(track) ?? 0) + 1);
      const list = samples.get(track)!;
      const coMap = seenCompanyPerTrack.get(track)!;
      const coCount = coMap.get(row.company) ?? 0;
      if (list.length < sampleSize && coCount < 2) {
        list.push(row);
        coMap.set(row.company, coCount + 1);
      }
    }
  }

  console.log(
    `Domain summary (top ${rows.length}): tech=${domainTech} | finance=${domainFinance} | other=${domainOther} | excluded/unclassified=${unclassified}\n`,
  );

  for (const track of SPECIALTY_TRACK_VALUES) {
    if (onlyTrack && track !== onlyTrack) continue;
    const count = counts.get(track) ?? 0;
    const list = samples.get(track) ?? [];
    console.log(`=== ${track} (hits=${count}) ===`);
    for (const r of list) {
      console.log(`  [${r.id}] ${r.company} | ${r.title}`);
    }
  }
}

main();
