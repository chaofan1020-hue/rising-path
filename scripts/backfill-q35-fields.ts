/**
 * Stage Q3.5-3 high-throughput zero-AI backfill (PostgreSQL direct).
 *
 * Strictly fills ONLY missing/unknown fields using the exact same deterministic
 * TypeScript modules used at ingest (`src/lib/*`). Never touches lifecycle columns
 * (`is_active`, `is_closed`) and never calls any LLM.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-q35-fields.ts --dry-run --limit=5000
 *   pnpm exec tsx scripts/backfill-q35-fields.ts --apply --shard=0/4 --upstream-meta-table=_q35_upstream_meta
 */
import { Client } from 'pg';

import { detectPollutedDescription } from '../src/lib/job-description-quality';
import {
  extractEmploymentTypeFromText,
  extractExperienceFromDescription,
  extractSalaryFromDescription,
  extractSkillsFromDescription,
  extractWorkplaceFromDescription,
  type ExtractedEmploymentType,
} from '../src/lib/job-text-extractor';
import { parseSponsorshipFromText } from '../src/lib/job-sponsorship-parser';
import { classifyJobFunction } from '../src/lib/job-function';
import { cleanWorkdaySiteCodeLocation, extractCityFromLocation } from '../src/lib/job-location';
import { normalizeEmploymentCategory, normalizeWorkplace } from '../src/lib/job-connectors/utils';
import { parseJobDeadline, resolveJobDeadline } from '../src/lib/job-deadline';
import { parseSalaryRange } from '../src/lib/salary-parse';

function getArg(name: string): string | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const apply = hasFlag('apply');
const limitArg = getArg('limit');
const maxRows = limitArg ? Math.max(1, Number(limitArg)) : Number.POSITIVE_INFINITY;
const batchSize = Math.min(Math.max(100, Number(getArg('batch') ?? 1000)), 3000);
const shardRaw = getArg('shard') ?? '0/1';
const [shardIdx, shardTotal] = shardRaw.split('/').map((n) => Number(n));
const metaTable = getArg('upstream-meta-table');
const dbUrl = getArg('db-url') || process.env.DATABASE_URL || '';

if (!Number.isInteger(shardIdx) || !Number.isInteger(shardTotal) || shardTotal < 1 || shardIdx < 0 || shardIdx >= shardTotal) {
  console.error(`Invalid --shard=${shardRaw}`);
  process.exit(1);
}
if (!dbUrl) {
  console.error('Missing --db-url or DATABASE_URL');
  process.exit(1);
}

const VALID_ISO2 = new Set([
  'US', 'CA', 'GB', 'DE', 'FR', 'NL', 'IE', 'CH', 'ES', 'IT', 'SE', 'NO', 'DK', 'FI',
  'PL', 'PT', 'BE', 'AT', 'CZ', 'RO', 'HU', 'GR', 'LU', 'AU', 'NZ', 'SG', 'JP', 'KR',
  'CN', 'HK', 'TW', 'IN', 'IL', 'MX', 'BR', 'ZA', 'AE', 'PH', 'VN', 'TH', 'MY', 'ID',
]);

function canonicalEmployment(raw: string | null | undefined): ExtractedEmploymentType | null {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/\b(?:intern|internship|co-?op|stage|praktikum)\b/.test(s)) return 'Internship';
  if (/\b(?:part[- _]?time|prn|temps\s+partiel|teilzeit)\b/.test(s)) return 'Part-time';
  if (/\b(?:contract(?:or)?|freelance|fixed[- ]?term|contingent|cdd)\b/.test(s)) return 'Contract';
  if (/\b(?:temporary|temp|seasonal)\b/.test(s)) return 'Temporary';
  if (/\b(?:full[- _]?time|permanent|regular|salaried|cdi|temps\s+plein|vollzeit)\b/.test(s)) return 'Full-time';
  return null;
}

interface Row {
  id: number;
  title: string | null;
  company: string | null;
  region: string | null;
  country_code: string | null;
  city: string | null;
  city_source: string | null;
  description: string | null;
  salary_range: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  experience_text: string | null;
  workplace_type: string | null;
  employment_type: string | null;
  employment_category: string | null;
  sponsorship: string | null;
  valid_through: string | null;
  job_function: string | null;
  requirements_structured: Record<string, unknown> | null;
  posted_at: string | null;
  up_department?: string | null;
  up_commitment?: string | null;
  up_remote_type?: string | null;
  up_end_date?: string | null;
  up_city?: string | null;
}

interface Patch {
  id: number;
  city?: string;
  city_source?: string;
  region?: string;
  country_code?: string;
  workplace_type?: string;
  employment_type?: string;
  employment_category?: string;
  salary_range?: string;
  salary_source?: string;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency?: string | null;
  salary_period?: string | null;
  salary_annual_min?: number | null;
  salary_annual_max?: number | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  experience_text?: string | null;
  sponsorship?: string;
  valid_through?: string;
  deadline_source?: string;
  job_function?: string;
  job_function_confidence?: string;
  job_function_reason?: string | null;
  skills?: string[];
}

function cleanText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function computePatch(row: Row): Patch | null {
  const patch: Patch = { id: row.id };
  let changed = false;

  const title = cleanText(row.title);
  const rawRegion = cleanText(row.region);
  const desc = cleanText(row.description);
  const descClean = Boolean(desc) && !detectPollutedDescription(desc).polluted;

  // 1. Clean Workday site code in `region` & recover country_code from ISO2-SUB-CITY prefix
  let workingRegion = rawRegion;
  if (rawRegion && (rawRegion.includes(' ~ ') || /^[A-Z]{2}-[A-Z0-9]{2,3}-/.test(rawRegion))) {
    const cleaned = cleanWorkdaySiteCodeLocation(rawRegion);
    if (cleaned && cleaned !== rawRegion) {
      patch.region = cleaned.slice(0, 100);
      workingRegion = cleaned;
      changed = true;
    }
    if (!cleanText(row.country_code)) {
      const m = /^([A-Z]{2})-[A-Z0-9]{2,3}-/.exec(rawRegion);
      if (m && VALID_ISO2.has(m[1])) {
        patch.country_code = m[1];
        changed = true;
      }
    }
  }

  // 2. Structured `city` backfill (upstream city > deterministic region parse)
  if (!cleanText(row.city)) {
    const upCity = cleanText(row.up_city);
    const derivedCity = (upCity && upCity.length >= 2 && upCity.length <= 60 && !/^\d/.test(upCity) && !upCity.includes('~'))
      ? upCity
      : extractCityFromLocation(workingRegion);
    if (derivedCity) {
      patch.city = derivedCity.slice(0, 80);
      patch.city_source = upCity && derivedCity === upCity ? 'upstream' : 'region_parsed';
      changed = true;
    }
  }

  // 3. `workplace_type` (upstream remoteType > description/title/region)
  if (!cleanText(row.workplace_type)) {
    const upWp = cleanText(row.up_remote_type)
      ? normalizeWorkplace([row.up_remote_type]).workplaceType
      : null;
    const wp = upWp ?? (descClean ? extractWorkplaceFromDescription(desc, title, workingRegion) : extractWorkplaceFromDescription('', title, workingRegion));
    if (wp) {
      patch.workplace_type = wp;
      changed = true;
    }
  }

  // 4. `employment_type` & `employment_category` (upstream commitment > text extractor)
  if (!cleanText(row.employment_type)) {
    const upEmp = canonicalEmployment(row.up_commitment);
    const emp = upEmp ?? extractEmploymentTypeFromText(descClean ? desc : '', title);
    if (emp) {
      patch.employment_type = emp;
      changed = true;
      const curCat = cleanText(row.employment_category);
      if (!curCat || curCat === '未知') {
        const nextCat = normalizeEmploymentCategory([emp, title]);
        if (nextCat && nextCat !== '未知') {
          patch.employment_category = nextCat;
        }
      }
    }
  }

  // 5. `salary_range`
  if (!cleanText(row.salary_range) && descClean) {
    const sal = extractSalaryFromDescription(desc);
    if (sal) {
      patch.salary_range = sal.rawText;
      patch.salary_source = 'official_description';
      const parsed = parseSalaryRange(sal.rawText, { inferHourly: true });
      if (parsed) {
        patch.salary_min = parsed.min;
        patch.salary_max = parsed.max;
        patch.salary_currency = parsed.currency;
        patch.salary_period = parsed.period;
        patch.salary_annual_min = parsed.annualMin;
        patch.salary_annual_max = parsed.annualMax;
      }
      changed = true;
    }
  }

  // 6. `experience_*`
  if (row.experience_min_years == null && row.experience_max_years == null && !cleanText(row.experience_text) && descClean) {
    const exp = extractExperienceFromDescription(desc);
    if (exp.min != null || exp.max != null) {
      patch.experience_min_years = exp.min;
      patch.experience_max_years = exp.max;
      patch.experience_text = exp.text?.slice(0, 500) ?? null;
      changed = true;
    }
  }

  // 7. `sponsorship`
  const curSpon = cleanText(row.sponsorship).toLowerCase();
  if ((!curSpon || curSpon === 'unknown') && descClean) {
    const spon = parseSponsorshipFromText(desc);
    if (spon.state === 'yes' || spon.state === 'no') {
      patch.sponsorship = spon.state;
      changed = true;
    }
  }

  // 8. `valid_through` (upstream endDate > explicit anchored deadline in JD)
  if (!row.valid_through) {
    const upDate = cleanText(row.up_end_date) ? parseJobDeadline(row.up_end_date) : null;
    if (upDate && Date.parse(upDate) >= Date.UTC(2024, 0, 1)) {
      patch.valid_through = upDate;
      patch.deadline_source = 'official_payload';
      changed = true;
    } else if (descClean) {
      const resolved = resolveJobDeadline({
        description: desc,
        date_posted: row.posted_at ?? undefined,
        source_evidence: {
          structured_field_sources: { description: 'official_description' },
        },
      });
      if (resolved?.value) {
        patch.valid_through = resolved.value;
        patch.deadline_source = 'official_description';
        changed = true;
      }
    }
  }

  // 9. `job_function` (new rules + upstream department fallback)
  const curJf = cleanText(row.job_function).toLowerCase();
  if (!curJf || curJf === 'unknown') {
    const jf = classifyJobFunction(title, row.up_department);
    if (jf.jobFunction !== 'unknown') {
      patch.job_function = jf.jobFunction;
      patch.job_function_confidence = jf.confidence;
      patch.job_function_reason = jf.reason;
      changed = true;
    }
  }

  // 10. `skills` inside `requirements_structured.facets.skills` (only when currently empty)
  if (descClean && row.requirements_structured && typeof row.requirements_structured === 'object') {
    const facets = row.requirements_structured.facets as Record<string, unknown> | undefined;
    const curSkills = Array.isArray(facets?.skills) ? facets.skills : [];
    if (curSkills.length === 0) {
      const skills = extractSkillsFromDescription(desc, 12);
      if (skills.length > 0) {
        patch.skills = skills;
        changed = true;
      }
    }
  }

  return changed ? patch : null;
}

async function applyPatches(client: Client, patches: Patch[]): Promise<number> {
  if (patches.length === 0) return 0;
  let updated = 0;
  const chunkSize = 200;
  for (let i = 0; i < patches.length; i += chunkSize) {
    const chunk = patches.slice(i, i + chunkSize);
    await client.query('BEGIN');
    try {
      for (const p of chunk) {
        const sets: string[] = [];
        const vals: unknown[] = [];
        let idx = 1;
        const add = (col: string, val: unknown) => {
          sets.push(`${col} = $${idx}`);
          vals.push(val);
          idx += 1;
        };
        if (p.city !== undefined) {
          add('city', p.city);
          add('city_source', p.city_source ?? 'region_parsed');
        }
        if (p.region !== undefined) add('region', p.region);
        if (p.country_code !== undefined) add('country_code', p.country_code);
        if (p.workplace_type !== undefined) add('workplace_type', p.workplace_type);
        if (p.employment_type !== undefined) add('employment_type', p.employment_type);
        if (p.employment_category !== undefined) add('employment_category', p.employment_category);
        if (p.salary_range !== undefined) {
          add('salary_range', p.salary_range);
          add('salary_source', p.salary_source ?? 'official_description');
          if (p.salary_min !== undefined) add('salary_min', p.salary_min);
          if (p.salary_max !== undefined) add('salary_max', p.salary_max);
          if (p.salary_currency !== undefined) add('salary_currency', p.salary_currency);
          if (p.salary_period !== undefined) add('salary_period', p.salary_period);
          if (p.salary_annual_min !== undefined) add('salary_annual_min', p.salary_annual_min);
          if (p.salary_annual_max !== undefined) add('salary_annual_max', p.salary_annual_max);
        }
        if (p.experience_min_years !== undefined || p.experience_max_years !== undefined) {
          add('experience_min_years', p.experience_min_years ?? null);
          add('experience_max_years', p.experience_max_years ?? null);
          add('experience_text', p.experience_text ?? null);
        }
        if (p.sponsorship !== undefined) add('sponsorship', p.sponsorship);
        if (p.valid_through !== undefined) {
          add('valid_through', p.valid_through);
          add('deadline_source', p.deadline_source ?? 'official_description');
        }
        if (p.job_function !== undefined) {
          add('job_function', p.job_function);
          add('job_function_confidence', p.job_function_confidence ?? 'medium');
          add('job_function_reason', p.job_function_reason ?? null);
        }
        if (p.skills !== undefined) {
          sets.push(
            `requirements_structured = jsonb_set(COALESCE(requirements_structured, '{}'::jsonb), '{facets,skills}', $${idx}::jsonb, true)`,
          );
          vals.push(JSON.stringify(p.skills));
          idx += 1;
        }
        if (sets.length === 0) continue;
        vals.push(p.id);
        await client.query(`UPDATE public.jobs_v3 SET ${sets.join(', ')} WHERE id = $${idx}`, vals);
        updated += 1;
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
  return updated;
}

async function main() {
  const startedAt = Date.now();
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  if (!apply) {
    await client.query('SET default_transaction_read_only = on');
  }
  await client.query("SET statement_timeout = '120s'");

  const safeMeta = metaTable && /^[a-z_][a-z0-9_]*$/i.test(metaTable) ? metaTable : null;
  const joinSql = safeMeta
    ? `LEFT JOIN ${safeMeta} m ON m.job_key = j.external_job_id`
    : '';
  const metaCols = safeMeta
    ? ', m.department AS up_department, m.commitment AS up_commitment, m.remote_type AS up_remote_type, m.end_date AS up_end_date, m.city AS up_city'
    : '';

  const stats = {
    shard: `${shardIdx}/${shardTotal}`,
    mode: apply ? 'APPLY' : 'DRY-RUN',
    scanned: 0,
    matched: 0,
    written: 0,
    city: 0,
    region_cleaned: 0,
    country_code: 0,
    workplace: 0,
    employment: 0,
    salary: 0,
    experience: 0,
    sponsorship: 0,
    valid_through: 0,
    job_function: 0,
    skills: 0,
  };
  const samples: Array<Record<string, unknown>> = [];

  let lastId = 0;
  while (stats.scanned < maxRows) {
    const fetchLimit = Math.min(batchSize, maxRows - stats.scanned);
    const sql = `
      SELECT
        j.id, j.title, j.company, j.region, j.country_code, j.city, j.city_source,
        j.description, j.salary_range,
        j.experience_min_years, j.experience_max_years, j.experience_text,
        j.workplace_type, j.employment_type, j.employment_category,
        j.sponsorship, j.valid_through::text AS valid_through,
        j.job_function, j.requirements_structured, j.posted_at::text AS posted_at
        ${metaCols}
      FROM public.jobs_v3 j
      ${joinSql}
      WHERE j.is_active = true AND j.is_closed = false
        AND j.id > $1
        AND mod(j.id, $2) = $3
      ORDER BY j.id ASC
      LIMIT $4
    `;
    const res = await client.query<Row>(sql, [lastId, shardTotal, shardIdx, fetchLimit]);
    if (res.rows.length === 0) break;

    const patches: Patch[] = [];
    for (const row of res.rows) {
      stats.scanned += 1;
      lastId = row.id;
      const p = computePatch(row);
      if (!p) continue;
      stats.matched += 1;
      if (p.city) stats.city += 1;
      if (p.region) stats.region_cleaned += 1;
      if (p.country_code) stats.country_code += 1;
      if (p.workplace_type) stats.workplace += 1;
      if (p.employment_type) stats.employment += 1;
      if (p.salary_range) stats.salary += 1;
      if (p.experience_min_years !== undefined || p.experience_max_years !== undefined) stats.experience += 1;
      if (p.sponsorship) stats.sponsorship += 1;
      if (p.valid_through) stats.valid_through += 1;
      if (p.job_function) stats.job_function += 1;
      if (p.skills) stats.skills += 1;
      if (samples.length < 12) {
        samples.push({ id: row.id, company: row.company, title: row.title, patch: p });
      }
      patches.push(p);
    }

    if (apply && patches.length > 0) {
      stats.written += await applyPatches(client, patches);
    }

    if (stats.scanned % 20000 < batchSize) {
      console.log(
        `[shard ${shardIdx}/${shardTotal}] scanned=${stats.scanned} matched=${stats.matched} written=${stats.written} `
        + `city=${stats.city} wp=${stats.workplace} emp=${stats.employment} jf=${stats.job_function} `
        + `skills=${stats.skills} exp=${stats.experience} vt=${stats.valid_through} spon=${stats.sponsorship}`,
      );
    }
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('=== SUMMARY ===');
  console.log(JSON.stringify({ ...stats, elapsed_sec: Number(elapsedSec) }));
  if (!apply) {
    console.log('=== SAMPLES ===');
    for (const s of samples) console.log(JSON.stringify(s));
  }
  await client.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
