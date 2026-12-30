/**
 * Stage U8-10: Production-safe, dry-run-by-default sharded backfill for
 * accurate job education requirements (`education_level`, `education_preferred`,
 * `education_field`) across active `jobs_v3` rows.
 *
 * Calls `extractJobEducation` directly on stored `sections.{requirements,preferred}`
 * + plain-text `description` (~0.05ms/row, ~35s for 540k rows across 4 shards via
 * direct `pg` bulk `jsonb_to_recordset` updates), with zero PostgREST contention.
 *
 * Safety invariants:
 *   - Defaults to `--dry-run`; refuses to write to localhost unless `--allow-local`.
 *   - Never touches `is_active`, `is_closed`, `updated_at`, or lifecycle fields.
 *   - Backs up every modified row into `public._u810_job_education_backup_20261229`
 *     before applying bulk updates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client as PgClient } from 'pg';
import { createClient } from '@supabase/supabase-js';

import { jobHtmlToPlainText } from '../src/lib/job-content';
import { detectPollutedDescription } from '../src/lib/job-description-quality';
import { extractJobEducation } from '../src/lib/job-education-extractor';
import {
  mergeNativeStructuredRequirements,
  NATIVE_STRUCTURER_VERSION,
  structureJobNative,
} from '../src/lib/job-native-structurer';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const TARGET_PARSER_VERSION = NATIVE_STRUCTURER_VERSION;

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
const legacyOnly = args.get('legacy-only') === 'true';
const limit = Math.max(1, Number(args.get('limit') ?? 2000));
const batchSize = Math.min(Math.max(50, Number(args.get('batch') ?? 1500)), 3000);
const idMin = args.has('id-min') ? Number(args.get('id-min')) : 0;
const idMax = args.has('id-max') ? Number(args.get('id-max')) : 2_147_483_646;
const company = args.get('company') ?? null;

const env = { ...loadEnv(), ...process.env };
const dbUrl = args.get('db-url') || env.DATABASE_URL || '';
const supaUrl = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '';
const supaKey = env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!dbUrl && (!supaUrl || !supaKey)) {
  console.error('Either --db-url / DATABASE_URL or SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY is required');
  process.exit(1);
}

const targetHost = dbUrl
  ? new URL(dbUrl.replace(/^postgresql:/, 'http:').replace(/^postgres:/, 'http:')).hostname
  : new URL(supaUrl).hostname;
const isLoopback = targetHost === '127.0.0.1' || targetHost === 'localhost' || targetHost === '::1';

console.log(JSON.stringify({
  driver: dbUrl ? 'pg-bulk-fast' : 'supabase-rest',
  host: targetHost,
  mode: apply ? 'APPLY' : 'DRY_RUN',
  limit,
  batchSize,
  idRange: [idMin, idMax],
  company,
}));

if (apply && isLoopback && !allowLocal) {
  console.error('Refusing to write to localhost/loopback without --allow-local.');
  process.exit(2);
}

interface JobEduRow {
  id: number;
  title: string | null;
  company: string | null;
  description: string | null;
  requirements: string | null;
  nice_to_have: string | null;
  sec_req?: unknown;
  sec_pref?: unknown;
  old_facets?: Record<string, unknown> | null;
  requirements_structured?: Record<string, unknown> | null;
  requirements_parser_version: string | null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function toStringList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

const HTML_HINT_RE = /<[a-z!/]|&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/i;
function fastPlainText(raw: string | null): string {
  if (!raw) return '';
  return HTML_HINT_RE.test(raw) ? jobHtmlToPlainText(raw) : raw;
}

const transitions = new Map<string, number>();
function recordTransition(fromLvl: string | null, toLvl: string | null, toPref: string | null): void {
  const fromKey = fromLvl ?? 'null';
  const toKey = toLvl ? (toPref ? `${toLvl}(+${toPref})` : toLvl) : (toPref ? `pref:${toPref}` : 'null');
  const k = `${fromKey} -> ${toKey}`;
  transitions.set(k, (transitions.get(k) ?? 0) + 1);
}

async function main() {
  const pg = dbUrl ? new PgClient({ connectionString: dbUrl }) : null;
  const supa = !pg ? createClient(supaUrl, supaKey, { auth: { persistSession: false } }) : null;
  if (pg) {
    await pg.connect();
    await pg.query('SET statement_timeout = 0');
  }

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
    written: 0,
    backed_up: 0,
  };

  const samples: Array<Record<string, unknown>> = [];

  try {
    while (stats.scanned < limit) {
      const take = Math.min(batchSize, limit - stats.scanned);
      let rows: JobEduRow[] = [];

      if (pg) {
        const params: unknown[] = [idMin, cursor, take];
        let coClause = '';
        if (company) {
          params.push(company);
          coClause = ` AND company = $${params.length}`;
        }
        const legacyClause = legacyOnly
          ? ` AND (requirements_parser_version IS NULL OR requirements_parser_version ~ '^v[0-9]+-rules')`
          : ` AND (requirements_parser_version IS DISTINCT FROM '${TARGET_PARSER_VERSION}')`;
        const res = await pg.query<JobEduRow>(
          `SELECT id, title, company, description, requirements, nice_to_have,
                  requirements_structured->'sections'->'requirements' AS sec_req,
                  requirements_structured->'sections'->'preferred' AS sec_pref,
                  requirements_structured->'facets' AS old_facets,
                  ${legacyOnly ? 'requirements_structured,' : ''}
                  requirements_parser_version
             FROM public.jobs_v3
            WHERE is_active = true
              AND is_closed = false
              AND id >= $1
              AND id < $2
              ${legacyClause}
              ${coClause}
            ORDER BY id DESC
            LIMIT $3`,
          params,
        );
        rows = res.rows;
      } else if (supa) {
        let q = supa
          .from('jobs_v3')
          .select('id,title,company,description,requirements,nice_to_have,requirements_structured,requirements_parser_version')
          .eq('is_active', true)
          .eq('is_closed', false)
          .gte('id', idMin)
          .lt('id', cursor)
          .order('id', { ascending: false })
          .limit(take);
        if (company) q = q.eq('company', company);
        const { data, error } = await q;
        if (error) throw new Error(`select failed at cursor ${cursor}: ${error.message}`);
        rows = (data ?? []) as JobEduRow[];
      }

      if (rows.length === 0) break;
      stats.scanned += rows.length;
      cursor = Number(rows[rows.length - 1].id);

      const backups: Array<Record<string, unknown>> = [];
      const updates: Array<{ id: number; facets: Record<string, unknown> }> = [];
      const fullUpdates: Array<{ id: number; structured: Record<string, unknown> | null }> = [];

      for (const row of rows) {
        const isLegacyParser = !row.requirements_parser_version || /^v\d+-rules/i.test(row.requirements_parser_version);

        if (legacyOnly && isLegacyParser) {
          const oldFacets = (row.old_facets && typeof row.old_facets === 'object' && !Array.isArray(row.old_facets))
            ? row.old_facets
            : {};
          const oldLevel = strOrNull(oldFacets.education_level);
          const oldPref = strOrNull(oldFacets.education_preferred);
          const oldField = strOrNull(oldFacets.education_field);

          const computed = structureJobNative({
            title: row.title,
            company: row.company,
            description: row.description,
            requirements: row.requirements,
            nice_to_have: row.nice_to_have,
          });
          const merged = computed
            ? mergeNativeStructuredRequirements(row.requirements_structured, computed)
            : null;
          const nextFacets = (merged && typeof merged.facets === 'object' && merged.facets && !Array.isArray(merged.facets))
            ? (merged.facets as Record<string, unknown>)
            : {};
          const newLevel = strOrNull(nextFacets.education_level);
          const newPref = strOrNull(nextFacets.education_preferred);
          const newField = strOrNull(nextFacets.education_field);

          stats.changed += 1;
          if (oldLevel !== newLevel) {
            stats.level_changed += 1;
            recordTransition(oldLevel, newLevel, newPref);
          }
          if (!oldPref && newPref) stats.pref_added += 1;
          if (oldField !== newField) stats.field_changed += 1;
          if (samples.length < 20 && oldLevel !== newLevel) {
            samples.push({
              id: Number(row.id),
              company: row.company,
              title: row.title,
              from: { level: oldLevel, pref: oldPref, field: oldField },
              to: { level: newLevel, pref: newPref, field: newField },
            });
          }
          if (apply) {
            backups.push({
              id: Number(row.id),
              old_parser_version: row.requirements_parser_version,
              old_education_level: oldLevel,
              old_education_preferred: oldPref,
              old_education_field: oldField,
            });
            fullUpdates.push({ id: Number(row.id), structured: merged });
          }
          continue;
        }

        if (!row.description && !row.requirements && !row.nice_to_have && !row.sec_req && !row.sec_pref && !row.requirements_structured) {
          stats.unchanged += 1;
          continue;
        }
        if (row.description && row.description.length < 4000 && detectPollutedDescription(row.description).polluted) {
          stats.skipped_polluted += 1;
          continue;
        }

        const struct = (row.requirements_structured && typeof row.requirements_structured === 'object' && !Array.isArray(row.requirements_structured))
          ? row.requirements_structured
          : null;
        const sections = (struct?.sections && typeof struct.sections === 'object')
          ? (struct.sections as Record<string, unknown>)
          : {};
        const oldFacets = (row.old_facets && typeof row.old_facets === 'object' && !Array.isArray(row.old_facets))
          ? row.old_facets
          : ((struct?.facets && typeof struct.facets === 'object') ? (struct.facets as Record<string, unknown>) : {});

        const reqItems = toStringList(row.sec_req ?? sections.requirements);
        const prefItems = toStringList(row.sec_pref ?? sections.preferred);
        if (reqItems.length === 0 && row.requirements) {
          reqItems.push(...fastPlainText(row.requirements).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
        }
        if (prefItems.length === 0 && row.nice_to_have) {
          prefItems.push(...fastPlainText(row.nice_to_have).split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
        }

        const edu = extractJobEducation({
          title: row.title,
          requirementsItems: reqItems,
          preferredItems: prefItems,
          fullCleanText: fastPlainText(row.description),
        });

        const oldLevel = strOrNull(oldFacets.education_level);
        const oldPref = strOrNull(oldFacets.education_preferred);
        const oldField = strOrNull(oldFacets.education_field);

        const newLevel = edu.education_level ?? null;
        const newPref = edu.education_preferred ?? null;
        const newField = edu.education_field ?? null;

        if (oldLevel === newLevel && oldPref === newPref && oldField === newField) {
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

        if (samples.length < 20) {
          samples.push({
            id: Number(row.id),
            company: row.company,
            title: row.title,
            from: { level: oldLevel, pref: oldPref, field: oldField },
            to: { level: newLevel, pref: newPref, field: newField },
          });
        }

        if (apply) {
          const nextFacets: Record<string, unknown> = { ...oldFacets };
          delete nextFacets.education_level;
          delete nextFacets.education_preferred;
          delete nextFacets.education_field;
          if (newLevel) nextFacets.education_level = newLevel;
          if (newPref) nextFacets.education_preferred = newPref;
          if (newField) nextFacets.education_field = newField;

          backups.push({
            id: Number(row.id),
            old_parser_version: row.requirements_parser_version,
            old_education_level: oldLevel,
            old_education_preferred: oldPref,
            old_education_field: oldField,
          });
          updates.push({
            id: Number(row.id),
            facets: nextFacets,
          });
        }
      }

      if (apply && (updates.length > 0 || fullUpdates.length > 0) && pg) {
        await pg.query(
          `INSERT INTO public._u810_job_education_backup_20261229
             (id, old_parser_version, old_education_level, old_education_preferred, old_education_field)
           SELECT x.id, x.old_parser_version, x.old_education_level, x.old_education_preferred, x.old_education_field
             FROM jsonb_to_recordset($1::jsonb) AS x(
               id bigint,
               old_parser_version text,
               old_education_level text,
               old_education_preferred text,
               old_education_field text
             )
           ON CONFLICT (id) DO NOTHING`,
          [JSON.stringify(backups)],
        );
        stats.backed_up += backups.length;

        if (fullUpdates.length > 0) {
          const fullRes = await pg.query(
            `UPDATE public.jobs_v3 AS j
                SET requirements_structured = u.structured,
                    requirements_structured_at = CASE WHEN u.structured IS NOT NULL THEN $2::timestamptz ELSE NULL END,
                    requirements_parser_version = CASE WHEN u.structured IS NOT NULL THEN $3::text ELSE NULL END
               FROM jsonb_to_recordset($1::jsonb) AS u(
                 id bigint,
                 structured jsonb
               )
              WHERE j.id = u.id
                AND j.is_active = true`,
            [JSON.stringify(fullUpdates), now, TARGET_PARSER_VERSION],
          );
          stats.written += fullRes.rowCount ?? fullUpdates.length;
        }

        if (updates.length > 0) {
          const updRes = await pg.query(
            `UPDATE public.jobs_v3 AS j
                SET requirements_structured = jsonb_set(
                      COALESCE(j.requirements_structured, '{"sections":{},"item_count":0,"section_count":0}'::jsonb),
                      '{facets}',
                      u.facets,
                      true
                    ),
                    requirements_structured_at = $2::timestamptz,
                    requirements_parser_version = $3::text
               FROM jsonb_to_recordset($1::jsonb) AS u(
                 id bigint,
                 facets jsonb
               )
              WHERE j.id = u.id
                AND j.is_active = true`,
            [JSON.stringify(updates), now, TARGET_PARSER_VERSION],
          );
          stats.written += updRes.rowCount ?? updates.length;
        }
      }

      if (stats.scanned % 30000 < rows.length) {
        console.error(`[progress] scanned=${stats.scanned} changed=${stats.changed} written=${stats.written} cursor=${cursor}`);
      }

      if (rows.length < take) break;
    }
  } finally {
    if (pg) await pg.end();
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
