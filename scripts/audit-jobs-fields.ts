/**
 * Read-only audit: how much of the real catalogue can the card v2 model render?
 *
 * Talks to the local read-only Supabase proxy (see
 * `scripts/dev-supabase-proxy.mjs`), so it cannot mutate production. Run it
 * whenever the card contract changes, to see coverage move instead of guessing.
 *
 *   node scripts/dev-supabase-proxy.mjs        # in another shell
 *   npx tsx scripts/audit-jobs-fields.ts       # default 300 rows
 *   npx tsx scripts/audit-jobs-fields.ts 1000
 */
import { config as loadDotenv } from 'dotenv';

import { buildJobCardV2, formatSalaryView, readEducation, readOverview, readSectionCounts, type JobCardV2Model } from '@/lib/job-card-v2';

loadDotenv({ path: '.env.local', quiet: true });

const BASE = (process.env.SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
if (!KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY missing');

const LIMIT = Number(process.argv[2] || 300);
const TABLE = process.env.AUDIT_JOBS_TABLE || 'jobs_v3';

interface Row {
  id: number;
  title: string;
  company: string;
  region: string | null;
  salary_range: string | null;
  posted_at: string | null;
  employment_type: string | null;
  workplace_type: string | null;
  sponsorship: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  requirements_structured: unknown;
  field_evidence: Record<string, unknown> | null;
  apply_url: string | null;
  job_url: string | null;
  is_active: boolean | null;
  description: string | null;
}

async function fetchRows(): Promise<Row[]> {
  const params = new URLSearchParams({
    select: [
      'id', 'title', 'company', 'region', 'salary_range', 'posted_at',
      'employment_type', 'workplace_type', 'sponsorship',
      'experience_min_years', 'experience_max_years',
      'requirements_structured', 'field_evidence', 'apply_url', 'job_url', 'is_active', 'description',
    ].join(','),
    order: 'posted_at.desc.nullslast',
    limit: String(LIMIT),
  });
  // The upstream occasionally resets a large response; three attempts is enough
  // to make the audit boring.
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(`${BASE}/rest/v1/${TABLE}?${params}`, {
        headers: { apikey: KEY!, Authorization: `Bearer ${KEY}` },
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
      return (await res.json()) as Row[];
    } catch (error) {
      lastError = error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw lastError;
}

function pct(part: number, total: number): string {
  return `${((part / total) * 100).toFixed(1)}%`;
}

async function main() {
  const rows = await fetchRows();
  const cards: Array<{ row: Row; card: JobCardV2Model }> = rows.map((row) => ({
  row,
  card: buildJobCardV2({
    ...row,
    employment_category: null,
  } as never),
  }));

  const total = cards.length;
  const has = (pick: (card: JobCardV2Model) => unknown) => cards.filter(({ card }) => pick(card)).length;

  console.log(`audited ${total} rows from ${TABLE}\n`);
  console.log('field coverage (of rows with a renderable value)');
  console.log(`  salary parsed        ${pct(has((c) => c.salary), total)}   raw present ${pct(rows.filter((r) => r.salary_range).length, total)}`);
  console.log(`  location shown       ${pct(has((c) => c.location.label || c.location.count), total)}   count-only ${pct(has((c) => c.location.count), total)}`);
  console.log(`  work model           ${pct(has((c) => c.location.workModel), total)}`);
  console.log(`  seniority            ${pct(has((c) => c.level), total)}`);
  console.log(`  employment type      ${pct(has((c) => c.employment), total)}`);
  console.log(`  skills (>=1)         ${pct(has((c) => c.skills.length > 0), total)}`);
  console.log(`  company one-liner    ${pct(has((c) => c.company.oneLiner), total)}`);
  console.log(`  logo candidate       ${pct(has((c) => c.company.logoUrl), total)}`);
  console.log(`  apply url            ${pct(has((c) => c.applyUrl), total)}`);

  const sponsorDist = cards.reduce<Record<string, number>>((acc, { card }) => {
  acc[card.sponsorship.kind] = (acc[card.sponsorship.kind] || 0) + 1;
  return acc;
  }, {});
  console.log('  sponsorship kinds   ', JSON.stringify(sponsorDist));

  const salarySamples = cards
  .filter(({ card }) => card.salary)
  .slice(0, 6)
  .map(({ row, card }) => `${formatSalaryView(card.salary, 'en')}  <=  ${row.salary_range}`);
  console.log('\nsalary render samples');
  for (const line of salarySamples) console.log('  ' + line);

  const unparsed = rows
  .filter((row) => row.salary_range && !buildJobCardV2({ ...row, employment_category: null } as never).salary)
  .slice(0, 10)
  .map((row) => row.salary_range);
  console.log(`\nunparsed salary strings (${unparsed.length} shown)`);
  for (const line of unparsed) console.log('  ' + String(line).slice(0, 110));

  const quoted = rows.filter((row) => readOverview(row.description)).length;
  console.log('\ndetail page: overview');
  console.log(`  curated overview     0.0%   quoted from description ${pct(quoted, total)}`);

  const education = rows.map((row) => readEducation(row.requirements_structured));
  const counts = rows.map((row) => readSectionCounts(row.requirements_structured));
  const withGlance = rows.filter((row, index) => {
    const edu = education[index];
    const c = counts[index];
    return Boolean(edu.level || edu.field || c.responsibilities || c.requirements || c.preferred || c.benefits);
  }).length;
  const avg = (pick: (c: (typeof counts)[number]) => number) =>
    (counts.reduce((sum, c) => sum + pick(c), 0) / total).toFixed(1);
  console.log('\ndetail page: at-a-glance availability');
  console.log(`  with any glance fact   ${pct(withGlance, total)}`);
  console.log(`  education level        ${pct(education.filter((e) => e.level).length, total)}   field ${pct(education.filter((e) => e.field).length, total)}`);
  console.log(`  avg responsibilities   ${avg((c) => c.responsibilities)}   requirements ${avg((c) => c.requirements)}`);

  const oddLabels = new Map<string, number>();
  for (const { card } of cards) {
  const label = card.location.label;
  if (label && /location|multiple|various|remote\b/i.test(label)) {
    oddLabels.set(label, (oddLabels.get(label) || 0) + 1);
  }
  }
  console.log('\nlocation labels that likely need normalising');
  for (const [label, n] of [...oddLabels.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
  console.log(`  ${String(n).padStart(3)}  ${label}`);
  }

  console.log('\nfirst 3 cards as rendered');
  for (const { card } of cards.slice(0, 3)) {
  console.log('  ' + JSON.stringify({
    title: card.title.slice(0, 46),
    company: card.company.name,
    facts: [
      card.location.label,
      card.location.workModel,
      card.level,
      card.employment,
      formatSalaryView(card.salary, 'en'),
    ].filter(Boolean),
    skills: card.skills.map((s) => (s.must ? `${s.name}*` : s.name)),
    sponsor: card.sponsorship.kind,
  }));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
