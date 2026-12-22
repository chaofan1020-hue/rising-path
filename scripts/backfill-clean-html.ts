/**
 * Zero-AI deterministic backfill to purge residual HTML tags, split-line
 * HTML fragments (e.g. Deloitte `required_skills`), HTML entities (`&amp;`,
 * `&#xa0;`, `&#x27;`, `&#8211;`, `&nbsp;`, `&raquo;`), SmartRecruiters
 * browser-warning headers, and orphan `href=...>` attributes across active
 * `jobs_v3` and `companies` rows.
 *
 * Defaults to DRY-RUN. Pass `--apply` against production Supabase.
 *
 * Usage:
 *   pnpm exec tsx scripts/backfill-clean-html.ts --dry-run
 *   pnpm exec tsx scripts/backfill-clean-html.ts --apply
 */
import { config as loadDotenv } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { cleanPlainJobText, jobHtmlToPlainText } from '@/lib/job-content';
import { normalizeCompanyName } from '@/lib/job-company-name';
import {
  mergeNativeStructuredRequirements,
  NATIVE_STRUCTURER_VERSION,
  structureJobNative,
} from '@/lib/job-native-structurer';

loadDotenv({ path: '.env.local', quiet: true });

const APPLY = process.argv.includes('--apply');
const BATCH_CONCURRENCY = 20;

const HTML_TAG_RE = /<\/?(?:p|div|span|br|ul|ol|li|h[1-6]|strong|b|em|i|a|table|tr|td|section|article|style|script|font|hr|img)[\s>/]|<!--/i;
const HTML_ENTITY_RE = /&(?:[a-zA-Z]{2,12}|#[0-9]{2,6}|#x[0-9a-fA-F]{2,6});/;
const ORPHAN_ATTR_RE = /(?:^|[\s\n])(?:href|src|class|style)\s*=/i;
const SR_JUNK_RE = /Google Chrome\s*-\s*Microsoft Edge|\|\s*SmartRecruiters[\s\S]{0,40}Google Chrome/i;

function isDirtyRichText(val: string | null | undefined): boolean {
  if (!val) return false;
  return HTML_TAG_RE.test(val) || HTML_ENTITY_RE.test(val) || ORPHAN_ATTR_RE.test(val) || SR_JUNK_RE.test(val);
}

function isDirtyPlain(val: string | null | undefined): boolean {
  if (!val) return false;
  return HTML_TAG_RE.test(val) || HTML_ENTITY_RE.test(val) || /[\u00a0\u200b\ufeff]/.test(val);
}

async function main() {
  const url = (process.env.UPSTREAM_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  if (APPLY && /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(url)) {
    throw new Error(`Refusing --apply against loopback URL (${url})`);
  }

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // 1. Clean companies table (name + description)
  console.log(`\n=== [1/2] Scanning companies (${APPLY ? 'APPLY' : 'DRY-RUN'}) ===`);
  let compDirty = 0;
  let compUpdated = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from('companies')
      .select('id,name,description')
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`Failed reading companies: ${error.message}`);
    const rows = (data ?? []) as Array<{ id: number; name: string; description: string | null }>;
    if (rows.length === 0) break;

    for (const row of rows) {
      const patch: Record<string, unknown> = {};
      if (isDirtyPlain(row.description) || isDirtyRichText(row.description)) {
        const cleanedDesc = jobHtmlToPlainText(row.description).replace(/\s+/g, ' ').replace(/\s*Read more\s*»?\s*$/i, '').trim();
        if (cleanedDesc && cleanedDesc !== row.description) patch.description = cleanedDesc;
      }
      if (isDirtyPlain(row.name)) {
        const cleanedName = normalizeCompanyName(row.name);
        if (cleanedName && cleanedName !== row.name) patch.name = cleanedName;
      }
      if (Object.keys(patch).length === 0) continue;
      compDirty += 1;
      console.log(`  company #${row.id} "${row.name}" ->`, JSON.stringify(patch).slice(0, 140));
      if (APPLY) {
        const { error: upErr } = await sb.from('companies').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', row.id);
        if (upErr) {
          // Unique name collision means clean company row already exists; skip rename safely.
          console.warn(`    ! skip company #${row.id} update (${upErr.message})`);
        } else {
          compUpdated += 1;
        }
      }
    }
    if (rows.length < 1000) break;
  }
  console.log(`Companies dirty=${compDirty}, updated=${compUpdated}`);

  // 2. Scan active jobs_v3 rows matching dirty markers via id cursor (passed via --ids-file or full filtered scan)
  const idsArg = process.argv.find((a) => a.startsWith('--ids-file='));
  if (!idsArg) {
    console.log('\nPass --ids-file=<path> with newline-separated job IDs exported from SQL for fast targeted backfill.');
    return;
  }
  const fs = await import('node:fs');
  const ids = fs.readFileSync(idsArg.slice('--ids-file='.length), 'utf8')
    .split(/\r?\n/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  console.log(`\n=== [2/2] Cleaning ${ids.length} targeted jobs_v3 rows (${APPLY ? 'APPLY' : 'DRY-RUN'}) ===`);

  let scanned = 0;
  let changed = 0;
  let updated = 0;
  let failed = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < ids.length; i += 200) {
    const chunkIds = ids.slice(i, i + 200);
    const { data, error } = await sb
      .from('jobs_v3')
      .select('id,title,company,region,description,requirements,responsibilities,nice_to_have,requirements_structured')
      .in('id', chunkIds);
    if (error) {
      console.error(`Batch read failed at offset ${i}: ${error.message}`);
      failed += chunkIds.length;
      continue;
    }
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    scanned += rows.length;

    const tasks: Array<{ id: number; patch: Record<string, unknown> }> = [];
    for (const row of rows) {
      const id = Number(row.id);
      const patch: Record<string, unknown> = {};

      const title = typeof row.title === 'string' ? row.title : '';
      if (isDirtyPlain(title)) {
        const cleanTitle = cleanPlainJobText(title);
        if (cleanTitle && cleanTitle !== title) patch.title = cleanTitle.slice(0, 255);
      }

      const company = typeof row.company === 'string' ? row.company : '';
      if (isDirtyPlain(company)) {
        const cleanCompany = normalizeCompanyName(company);
        if (cleanCompany && cleanCompany !== company) patch.company = cleanCompany.slice(0, 255);
      }

      const region = typeof row.region === 'string' ? row.region : '';
      if (isDirtyPlain(region)) {
        const cleanRegion = cleanPlainJobText(region);
        if (cleanRegion && cleanRegion !== region) patch.region = cleanRegion.slice(0, 100);
      }

      let desc = typeof row.description === 'string' ? row.description : null;
      if (desc && isDirtyRichText(desc)) {
        const cleanDesc = jobHtmlToPlainText(desc);
        if (cleanDesc !== desc) {
          desc = cleanDesc || null;
          patch.description = desc;
        }
      }

      let req = typeof row.requirements === 'string' ? row.requirements : null;
      if (req && isDirtyRichText(req)) {
        const cleanReq = jobHtmlToPlainText(req);
        if (cleanReq !== req) {
          req = cleanReq || null;
          patch.requirements = req;
        }
      }

      let resp = typeof row.responsibilities === 'string' ? row.responsibilities : null;
      if (resp && isDirtyRichText(resp)) {
        const cleanResp = jobHtmlToPlainText(resp);
        if (cleanResp !== resp) {
          resp = cleanResp || null;
          patch.responsibilities = resp;
        }
      }

      let nice = typeof row.nice_to_have === 'string' ? row.nice_to_have : null;
      if (nice && isDirtyRichText(nice)) {
        const cleanNice = jobHtmlToPlainText(nice);
        if (cleanNice !== nice) {
          nice = cleanNice || null;
          patch.nice_to_have = nice;
        }
      }

      const structStr = row.requirements_structured ? JSON.stringify(row.requirements_structured) : '';
      const structDirty = Boolean(structStr && (HTML_TAG_RE.test(structStr) || HTML_ENTITY_RE.test(structStr) || ORPHAN_ATTR_RE.test(structStr) || SR_JUNK_RE.test(structStr)));
      if (structDirty || 'description' in patch || 'requirements' in patch || 'responsibilities' in patch) {
        const recomputed = structureJobNative({
          title: (patch.title as string) ?? title,
          company: (patch.company as string) ?? company,
          description: desc,
          requirements: req,
          responsibilities: resp,
          nice_to_have: nice,
        });
        if (recomputed) {
          // If existing structured had dirty sections, replace sections cleanly with recomputed native-v2
          if (structDirty) {
            patch.requirements_structured = recomputed as unknown as Record<string, unknown>;
          } else {
            patch.requirements_structured = mergeNativeStructuredRequirements(row.requirements_structured, recomputed);
          }
          patch.requirements_structured_at = now;
          patch.requirements_parser_version = NATIVE_STRUCTURER_VERSION;
        } else if (structDirty) {
          patch.requirements_structured = null;
        }
      }

      if (Object.keys(patch).length > 0) {
        changed += 1;
        tasks.push({ id, patch });
      }
    }

    if (APPLY && tasks.length > 0) {
      for (let j = 0; j < tasks.length; j += BATCH_CONCURRENCY) {
        const slice = tasks.slice(j, j + BATCH_CONCURRENCY);
        await Promise.all(slice.map(async ({ id, patch }) => {
          const { error: upErr } = await sb
            .from('jobs_v3')
            .update({ ...patch, updated_at: now })
            .eq('id', id);
          if (upErr) {
            failed += 1;
            console.warn(`  ! job #${id} failed: ${upErr.message}`);
          } else {
            updated += 1;
          }
        }));
      }
    }

    if ((i + 200) % 1000 === 0 || i + 200 >= ids.length) {
      console.log(`  progress: scanned=${scanned}/${ids.length} changed=${changed} updated=${updated} failed=${failed}`);
    }
  }
  console.log(`\nDone: scanned=${scanned} changed=${changed} updated=${updated} failed=${failed}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
