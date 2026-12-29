/**
 * Stage U8-10: Production-safe, dry-run-by-default sharded backfill for
 * accurate job education requirements (`education_level`, `education_preferred`,
 * `education_field`) across active `jobs_v3` rows.
 *
 * Safety invariants:
 *   - Defaults to `--dry-run`; refuses to write to localhost unless `--allow-local`.
 *   - Never touches `is_active`, `is_closed`, `updated_at`, or lifecycle fields.
 *   - Upgrades any remaining legacy `v6-rules-*` / `v3-rules-*` rows to `native-v2`
 *     sections + hardened U8-10 education facets, and re-evaluates all `native-v2*`
 *     rows so inflated `phd` / `master` / false-positive degrees and truncated
 *     `education_field` values are deterministically corrected.
 *   - Writes only rows whose education facets (or legacy parser version) actually change.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-u8-10-job-education.ts --limit=2000
 *   pnpm exec tsx scripts/backfill-u8-10-job-education.ts --id-min=1 --id-max=300000 --limit=500000 --apply
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import { detectPollutedDescription } from '../src/lib/job-description-quality';
import {
  mergeNativeStructuredRequirements,
  structureJobNative,
} from '../src/lib/job-native-structurer';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const TARGET_PARSER_VERSION = 'native-v2.2';

function loadEnv(): Record<string, string> {
  const file = process.env.ENV_FILE || path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^["']|["']$/g, '')];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const clean = arg.replace(/^--/, '');
    const eq = clean.indexOf('=');
    if (eq === -1) return [clean, 'true'];
    return [clean.slice(0, eq), clean.slice(eq + 1)];
  }),
);

const apply = args.get('apply') === 'true';
const allowLocal = args.get('allow-local') === 'true';
const limit = Math.max(1, Number(args.get('limit') ?? 2000));
const batchSize = Math.min(Math.max(1, Number(args.get('batch') ?? 400)), 500);
const concurrency = Math.min(Math.max(1, Number(args.get('concurrency') ?? 16)), 32);
const idMin = args.has('id-min') ? Number(args.get('id-min')) : 0;
const idMax = args.has('id-max') ? Number(args.get('id-max')) : 2_147_483_646;
const company = args.get('company') ?? null;

const env = { ...loadEnv(), ...process.env };
const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  process.exit(1);
}

const host = new URL(url).hostname;
const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

console.log(JSON.stringify({
  target: new URL(url).origin,
  host,
  mode: apply ? 'APPLY' : 'DRY_RUN',
  limit,
  batchSize,
  concurrency,
  idRange: [idMin, idMax],
  company,
}));

if (apply && isLoopback && !allowLocal) {
  console.error(
    'Refusing to write to localhost/loopback without --allow-local.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

interface JobEduRow {
  id: number;
  title: string | null;
  company: string | null;
  description: string | null;
  requirements: string | null;
  responsibilities: string | null;
  nice_to_have: string | null;
  requirements_structured: Record<string, unknown> | null;
  requirements_parser_version: string | null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

const transitions = new Map<string, number>();
function recordTransition(fromLvl: string | null, toLvl: string | null, toPref: string | null): void {
  const fromKey = fromLvl ?? 'null';
  const toKey = toLvl ? (toPref ? `${toLvl}(+${toPref})` : toLvl) : (toPref ? `pref:${toPref}` : 'null');
  const k = `${fromKey} -> ${toKey}`;
  transitions.set(k, (transitions.get(k) ?? 0) + 1);
}

async function runPool<T>(items: T[], worker: (item: T) => Promise<void>, width: number): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(width, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx];
      idx += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

async function main() {
  let cursor = idMax + 1;
  const now = new Date().toISOString();

  const stats = {
    scanned: 0,
    skipped_polluted: 0,
    unchanged: 0,
    changed: 0,
    level_changed: 0,
    pref_added: 0,
    field_changed: 0,
    legacy_upgraded: 0,
    written: 0,
    backed_up: 0,
    write_failed: 0,
  };

  const samples: Array<Record<string, unknown>> = [];

  while (stats.scanned < limit) {
    const take = Math.min(batchSize, limit - stats.scanned);
    let q = client
      .from('jobs_v3')
      .select('id,title,company,description,requirements,responsibilities,nice_to_have,requirements_structured,requirements_parser_version')
      .eq('is_active', true)
      .eq('is_closed', false)
      .gte('id', idMin)
      .lt('id', cursor)
      .order('id', { ascending: false })
      .limit(take);

    if (company) q = q.eq('company', company);

    const { data, error } = await q;
    if (error) throw new Error(`select failed at cursor ${cursor}: ${error.message}`);
    const rows = (data ?? []) as JobEduRow[];
    if (rows.length === 0) break;

    stats.scanned += rows.length;
    cursor = rows[rows.length - 1].id;

    const pendingUpdates: Array<{
      id: number;
      backup: {
        id: number;
        old_parser_version: string | null;
        old_education_level: string | null;
        old_education_preferred: string | null;
        old_education_field: string | null;
        old_requirements_structured: Record<string, unknown> | null;
      };
      patch: {
        requirements_structured: Record<string, unknown>;
        requirements_structured_at: string;
        requirements_parser_version: string;
      };
    }> = [];

    for (const row of rows) {
      if (!row.description && !row.requirements && !row.nice_to_have) {
        stats.unchanged += 1;
        continue;
      }
      if (row.description && detectPollutedDescription(row.description).polluted) {
        stats.skipped_polluted += 1;
        continue;
      }

      const computed = structureJobNative({
        title: row.title,
        company: row.company,
        description: row.description,
        requirements: row.requirements,
        responsibilities: row.responsibilities,
        nice_to_have: row.nice_to_have,
      });
      if (!computed) {
        stats.unchanged += 1;
        continue;
      }

      const oldFacets = (row.requirements_structured?.facets && typeof row.requirements_structured.facets === 'object')
        ? (row.requirements_structured.facets as Record<string, unknown>)
        : {};
      const oldLevel = strOrNull(oldFacets.education_level);
      const oldPref = strOrNull(oldFacets.education_preferred);
      const oldField = strOrNull(oldFacets.education_field);

      const isLegacyParser = !row.requirements_parser_version
        || (!row.requirements_parser_version.startsWith('native-v2'));

      let nextStructured: Record<string, unknown>;
      if (isLegacyParser || !row.requirements_structured) {
        nextStructured = mergeNativeStructuredRequirements(row.requirements_structured, computed);
      } else {
        // Keep existing sections/skills/perks/languages intact while refreshing sections if optional promotion changed & refreshing education facets
        const base = { ...row.requirements_structured };
        const mergedFacets: Record<string, unknown> = {
          ...oldFacets,
        };
        delete mergedFacets.education_level;
        delete mergedFacets.education_preferred;
        delete mergedFacets.education_field;
        if (computed.facets.education_level) mergedFacets.education_level = computed.facets.education_level;
        if (computed.facets.education_preferred) mergedFacets.education_preferred = computed.facets.education_preferred;
        if (computed.facets.education_field) mergedFacets.education_field = computed.facets.education_field;
        base.facets = mergedFacets;
        nextStructured = base;
      }

      const newFacets = (nextStructured.facets as Record<string, unknown>) ?? {};
      const newLevel = strOrNull(newFacets.education_level);
      const newPref = strOrNull(newFacets.education_preferred);
      const newField = strOrNull(newFacets.education_field);

      const eduChanged = oldLevel !== newLevel || oldPref !== newPref || oldField !== newField;
      if (!eduChanged && !isLegacyParser) {
        stats.unchanged += 1;
        continue;
      }

      stats.changed += 1;
      if (oldLevel !== newLevel) {
        stats.level_changed += 1;
        recordTransition(oldLevel, newLevel, newPref);
      }
      if (!oldPref && newPref) stats.pref_added += 1;
      if (oldField !== newField) stats.field_changed += 1;
      if (isLegacyParser) stats.legacy_upgraded += 1;

      if (samples.length < 25 && (oldLevel !== newLevel || oldField !== newField || newPref)) {
        samples.push({
          id: row.id,
          company: row.company,
          title: row.title,
          ver: row.requirements_parser_version,
          from: { level: oldLevel, pref: oldPref, field: oldField },
          to: { level: newLevel, pref: newPref, field: newField },
        });
      }

      if (apply) {
        pendingUpdates.push({
          id: row.id,
          backup: {
            id: row.id,
            old_parser_version: row.requirements_parser_version,
            old_education_level: oldLevel,
            old_education_preferred: oldPref,
            old_education_field: oldField,
            old_requirements_structured: isLegacyParser ? row.requirements_structured : null,
          },
          patch: {
            requirements_structured: nextStructured,
            requirements_structured_at: now,
            requirements_parser_version: TARGET_PARSER_VERSION,
          },
        });
      }
    }

    if (apply && pendingUpdates.length > 0) {
      const backupRows = pendingUpdates.map((u) => u.backup);
      const { error: bErr } = await client
        .from('_u810_job_education_backup_20261229')
        .upsert(backupRows, { onConflict: 'id', ignoreDuplicates: true });
      if (bErr) {
        throw new Error(`backup insert failed (ensure _u810_job_education_backup_20261229 exists): ${bErr.message}`);
      }
      stats.backed_up += backupRows.length;

      await runPool(
        pendingUpdates,
        async (item) => {
          const { error: uErr } = await client
            .from('jobs_v3')
            .update(item.patch)
            .eq('id', item.id)
            .eq('is_active', true);
          if (uErr) {
            stats.write_failed += 1;
            console.error(`update failed id=${item.id}: ${uErr.message}`);
          } else {
            stats.written += 1;
          }
        },
        concurrency,
      );
    }

    if (stats.scanned % 10000 === 0) {
      console.error(`[progress] scanned=${stats.scanned} changed=${stats.changed} written=${stats.written} cursor=${cursor}`);
    }

    if (rows.length < take) break;
  }

  const topTransitions = Object.fromEntries(
    [...transitions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30),
  );

  console.log(JSON.stringify({ stats, topTransitions, samples }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
