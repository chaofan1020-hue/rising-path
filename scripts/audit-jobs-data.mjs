#!/usr/bin/env node
/**
 * Read-only health report for the live jobs data (production, via the local
 * read-only proxy). Never writes.
 *
 *   node tmp/jobs-health.mjs
 */
import { config as loadDotenv } from 'dotenv';

loadDotenv({ path: '.env.local', quiet: true });

const BASE = (process.env.SUPABASE_URL || 'http://127.0.0.1:5439').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
if (!KEY) throw new Error('missing supabase key');

const headers = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function req(path, extra = {}) {
  const res = await fetch(`${BASE}/rest/v1/${path}`, { headers: { ...headers, ...extra } });
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}

async function count(table, filter = '') {
  const res = await req(`${table}?select=id${filter}`, {
    Prefer: 'count=exact',
    Range: '0-0',
  });
  const total = (res.headers.get('content-range') || '').split('/')[1];
  return total ? Number(total) : 0;
}

async function groupBy(table, column, total, limit = 12) {
  const values = await (await req(`${table}?select=${column}&limit=2000`)).json();
  const distinct = [...new Set(values.map((row) => row[column] ?? 'null'))];
  const rows = [];
  for (const value of distinct.slice(0, limit)) {
    const filter = value === 'null' ? `&${column}=is.null` : `&${column}=eq.${encodeURIComponent(value)}`;
    const n = await count(table, filter);
    rows.push([value, n, ((n / total) * 100).toFixed(1)]);
  }
  return rows.sort((a, b) => b[1] - a[1]);
}

const TABLE = 'jobs_v3';
const total = await count(TABLE);
console.log(`=== ${TABLE} === total=${total.toLocaleString()}`);

const NULL_FIELDS = [
  'salary_range', 'overview', 'responsibilities', 'requirements', 'nice_to_have',
  'experience_text', 'experience_min_years', 'employment_type', 'workplace_type',
  'valid_through', 'posted_at', 'apply_url', 'country_code', 'field_evidence',
  'requirements_structured', 'description',
];

console.log('\n-- null coverage --');
for (const field of NULL_FIELDS) {
  try {
    const missing = await count(TABLE, `&${field}=is.null`);
    console.log(
      `  ${field.padEnd(24)} null=${String(missing).padStart(7)}  present=${(((total - missing) / total) * 100).toFixed(1)}%`,
    );
  } catch (error) {
    console.log(`  ${field.padEnd(24)} ERROR ${error.message.slice(0, 80)}`);
  }
}

console.log('\n-- display_status --');
for (const [value, n, pct] of await groupBy(TABLE, 'display_status', total)) {
  console.log(`  ${String(value).padEnd(12)} ${String(n).padStart(7)}  ${pct}%`);
}

console.log('\n-- source_system --');
for (const [value, n, pct] of await groupBy(TABLE, 'source_system', total, 15)) {
  console.log(`  ${String(value).padEnd(22)} ${String(n).padStart(7)}  ${pct}%`);
}

console.log('\n-- salary by source_tier --');
const tiers = await groupBy(TABLE, 'source_tier', total, 8);
for (const [tier] of tiers) {
  const filter = `&source_tier=eq.${encodeURIComponent(String(tier))}`;
  const all = await count(TABLE, filter);
  const withSalary = await count(TABLE, `${filter}&salary_range=not.is.null`);
  const pct = all ? ((withSalary / all) * 100).toFixed(1) : '0.0';
  console.log(`  ${String(tier).padEnd(18)} n=${String(all).padStart(7)} salary=${pct}%`);
}

console.log('\n-- company tables --');
for (const table of ['company_config', 'company_logos', 'company_dna']) {
  try {
    console.log(`  ${table.padEnd(18)} rows=${(await count(table)).toLocaleString()}`);
  } catch (error) {
    console.log(`  ${table.padEnd(18)} ERROR ${error.message.slice(0, 60)}`);
  }
}

console.log('\n-- sample rows --');
const sample = await (await req(`${TABLE}?select=id,title,company,region,salary_range,posted_at,employment_type,workplace_type,sponsorship,requirements_structured,experience_min_years,display_status&salary_range=not.is.null&limit=3`)).json();
for (const row of sample) {
  console.log(JSON.stringify({
    id: row.id,
    company: row.company,
    title: row.title?.slice(0, 50),
    region: row.region,
    salary: row.salary_range,
    posted: row.posted_at,
    emp: row.employment_type,
    wm: row.workplace_type,
    sponsor: row.sponsorship,
    exp: row.experience_min_years,
    structured: Boolean(row.requirements_structured),
    status: row.display_status,
  }));
}
