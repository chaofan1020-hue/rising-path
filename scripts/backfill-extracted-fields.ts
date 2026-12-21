/**
 * Zero-AI backfill for missing salary, experience, workplace_type, and skills
 * from clean official job descriptions.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-extracted-fields.ts --limit=500
 *   pnpm exec tsx scripts/backfill-extracted-fields.ts --limit=5000 --company=Zocdoc
 *   pnpm exec tsx scripts/backfill-extracted-fields.ts --limit=10000 --apply
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient } from '@supabase/supabase-js';

import { detectPollutedDescription } from '../src/lib/job-description-quality';
import { extractFieldsFromDescription } from '../src/lib/job-text-extractor';
import { parseSponsorshipFromText } from '../src/lib/job-sponsorship-parser';
import {
  NATIVE_STRUCTURER_VERSION,
  mergeNativeStructuredRequirements,
  structureJobNative,
} from '../src/lib/job-native-structurer';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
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
const pageSize = Math.min(Math.max(1, Number(args.get('batch') ?? 200)), 500);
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

console.log(`target      ${new URL(url).origin} (${host})`);
console.log(`mode        ${apply ? 'APPLY' : 'dry-run'}`);
console.log(`limit       ${limit}, batch ${pageSize}${company ? `, company ${company}` : ''}`);

if (apply && isLoopback && !allowLocal) {
  console.error(
    '\nRefusing to write: SUPABASE_URL points at localhost/loopback.\n' +
      'Export the target Supabase URL for a production run, or pass --allow-local explicitly for local testing.',
  );
  process.exit(2);
}

const client = createClient(url, key, { auth: { persistSession: false } });

interface JobRow {
  id: number;
  title: string | null;
  company: string | null;
  job_url: string | null;
  description: string | null;
  requirements: string | null;
  responsibilities: string | null;
  nice_to_have: string | null;
  salary_range: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  experience_text: string | null;
  workplace_type: string | null;
  sponsorship: string | null;
  field_evidence: Record<string, unknown> | null;
  requirements_structured: Record<string, unknown> | null;
  requirements_parser_version: string | null;
}

const stats = {
  scanned: 0,
  skipped_polluted: 0,
  candidates: 0,
  salary_filled: 0,
  experience_filled: 0,
  workplace_filled: 0,
  sponsorship_filled: 0,
  structured_filled: 0,
  skills_filled: 0,
  written: 0,
  write_failed: 0,
};

const samples: Array<Record<string, unknown>> = [];

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function buildPatch(row: JobRow, now: string): {
  patch: Record<string, unknown>;
  filled: {
    salary?: string;
    experience?: string;
    workplace?: string;
    sponsorship?: string;
    structured?: boolean;
    skills?: string[];
  };
} | null {
  if (!row.description) return null;
  if (detectPollutedDescription(row.description).polluted) {
    stats.skipped_polluted += 1;
    return null;
  }

  const missingSalary = !text(row.salary_range);
  const missingExp = row.experience_min_years == null && row.experience_max_years == null && !text(row.experience_text);
  const missingWorkplace = !text(row.workplace_type);
  const sponsorRaw = text(row.sponsorship).toLowerCase();
  const missingSponsor = !sponsorRaw || sponsorRaw === 'unknown';
  const existingFacets = row.requirements_structured?.facets as Record<string, unknown> | undefined;
  const existingSkills = Array.isArray(existingFacets?.skills) ? existingFacets.skills : [];
  const missingSkills = existingSkills.length === 0;
  const hasLlm = Boolean(row.requirements_structured && typeof row.requirements_structured.llm === 'object');
  const needsNativeStruct = !hasLlm && row.requirements_parser_version !== NATIVE_STRUCTURER_VERSION;

  if (!missingSalary && !missingExp && !missingWorkplace && !missingSponsor && !missingSkills && !needsNativeStruct) {
    return null;
  }

  const extracted = extractFieldsFromDescription(row.description, row.title);
  const patch: Record<string, unknown> = {};
  const filled: {
    salary?: string;
    experience?: string;
    workplace?: string;
    sponsorship?: string;
    structured?: boolean;
    skills?: string[];
  } = {};

  const baseEvidence: Record<string, unknown> = row.field_evidence && typeof row.field_evidence === 'object' && !Array.isArray(row.field_evidence)
    ? { ...row.field_evidence }
    : { version: 1 };
  const baseFields = baseEvidence.fields && typeof baseEvidence.fields === 'object' && !Array.isArray(baseEvidence.fields)
    ? { ...(baseEvidence.fields as Record<string, unknown>) }
    : {};
  let evidenceTouched = false;

  const evidenceEntry = {
    status: 'verified',
    source: 'official_description',
    evidence_url: row.job_url || null,
    evidence_kind: 'official_detail_page',
    verified_at: now,
  };

  if (missingSalary && extracted.salary) {
    const { rawText, parsed } = extracted.salary;
    patch.salary_range = rawText;
    patch.salary_source = 'official_description';
    patch.salary_min = parsed.min;
    patch.salary_max = parsed.max;
    patch.salary_currency = parsed.currency;
    patch.salary_period = parsed.period;
    patch.salary_annual_min = parsed.annualMin;
    patch.salary_annual_max = parsed.annualMax;
    patch.salary_period_guessed = parsed.periodGuessed;
    patch.salary_period_inferred = parsed.periodInferred;
    baseFields.salary = evidenceEntry;
    evidenceTouched = true;
    filled.salary = rawText;
  }

  if (missingExp && (extracted.experience.min != null || extracted.experience.max != null || extracted.experience.text)) {
    patch.experience_min_years = extracted.experience.min;
    patch.experience_max_years = extracted.experience.max;
    patch.experience_text = extracted.experience.text?.slice(0, 500) || null;
    baseFields.experience = evidenceEntry;
    evidenceTouched = true;
    filled.experience = extracted.experience.text || `${extracted.experience.min ?? ''}-${extracted.experience.max ?? ''}`;
  }

  if (missingWorkplace && extracted.workplaceType) {
    patch.workplace_type = extracted.workplaceType;
    baseFields.workplace_type = evidenceEntry;
    evidenceTouched = true;
    filled.workplace = extracted.workplaceType;
  }

  if (missingSponsor) {
    const parsedSponsor = parseSponsorshipFromText(row.description);
    if (parsedSponsor.state !== 'unknown') {
      patch.sponsorship = parsedSponsor.state;
      baseFields.sponsorship = {
        ...evidenceEntry,
        reason: parsedSponsor.reason,
        ...(parsedSponsor.quote ? { quote: parsedSponsor.quote } : {}),
      };
      evidenceTouched = true;
      filled.sponsorship = `${parsedSponsor.state}:${parsedSponsor.reason}`;
    }
  }

  if (needsNativeStruct) {
    const nativeStructured = structureJobNative({
      title: row.title,
      company: row.company,
      description: row.description,
      requirements: row.requirements,
      responsibilities: row.responsibilities,
      nice_to_have: row.nice_to_have,
    });
    if (nativeStructured && (nativeStructured.item_count > 0 || Object.keys(nativeStructured.facets).length > 0)) {
      patch.requirements_structured = mergeNativeStructuredRequirements(row.requirements_structured, nativeStructured);
      patch.requirements_structured_at = now;
      patch.requirements_parser_version = NATIVE_STRUCTURER_VERSION;
      filled.structured = true;
      if (missingSkills && nativeStructured.facets.skills && nativeStructured.facets.skills.length > 0) {
        filled.skills = nativeStructured.facets.skills;
      }
    }
  } else if (missingSkills && extracted.skills.length > 0) {
    const baseStruct: Record<string, unknown> = row.requirements_structured && typeof row.requirements_structured === 'object' && !Array.isArray(row.requirements_structured)
      ? { ...row.requirements_structured }
      : { sections: {}, item_count: 0, section_count: 0 };
    const nextFacets = baseStruct.facets && typeof baseStruct.facets === 'object' && !Array.isArray(baseStruct.facets)
      ? { ...(baseStruct.facets as Record<string, unknown>) }
      : {};
    nextFacets.skills = extracted.skills;
    baseStruct.facets = nextFacets;
    patch.requirements_structured = baseStruct;
    filled.skills = extracted.skills;
  }

  if (Object.keys(patch).length === 0) return null;

  if (evidenceTouched) {
    baseEvidence.fields = baseFields;
    patch.field_evidence = baseEvidence;
  }
  patch.updated_at = now;
  return { patch, filled };
}

async function main() {
  let cursor = 2_147_483_647;
  const now = new Date().toISOString();

  while (stats.scanned < limit) {
    const remaining = limit - stats.scanned;
    let query = client
      .from('jobs_v3')
      .select('id,title,company,job_url,description,requirements,responsibilities,nice_to_have,salary_range,experience_min_years,experience_max_years,experience_text,workplace_type,sponsorship,field_evidence,requirements_structured,requirements_parser_version')
      .eq('is_active', true)
      .eq('is_closed', false)
      .not('description', 'is', null)
      .lt('id', cursor)
      .order('id', { ascending: false })
      .limit(Math.min(pageSize, remaining));

    if (company) query = query.eq('company', company);

    const { data, error } = await query;
    if (error) throw new Error(`select failed: ${error.message}`);
    const rows = (data ?? []) as JobRow[];
    if (rows.length === 0) break;

    stats.scanned += rows.length;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      const built = buildPatch(row, now);
      if (!built) continue;

      stats.candidates += 1;
      if (built.filled.salary) stats.salary_filled += 1;
      if (built.filled.experience) stats.experience_filled += 1;
      if (built.filled.workplace) stats.workplace_filled += 1;
      if (built.filled.sponsorship) stats.sponsorship_filled += 1;
      if (built.filled.structured) stats.structured_filled += 1;
      if (built.filled.skills) stats.skills_filled += 1;

      if (samples.length < 10 && (built.filled.salary || built.filled.experience || built.filled.workplace || built.filled.sponsorship)) {
        samples.push({
          id: row.id,
          company: row.company,
          title: row.title,
          filled: built.filled,
        });
      }

      if (apply) {
        const { error: writeError } = await client
          .from('jobs_v3')
          .update(built.patch)
          .eq('id', row.id)
          .eq('is_active', true);
        if (writeError) {
          stats.write_failed += 1;
          console.error(`write failed ${row.id}: ${writeError.message}`);
        } else {
          stats.written += 1;
        }
      }
    }

    if (rows.length < Math.min(pageSize, remaining)) break;
  }

  console.log(JSON.stringify({ stats, samples }, null, 2));
  if (!apply) {
    console.log('\nDry-run only. Re-run with --apply against target DB to write.');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
