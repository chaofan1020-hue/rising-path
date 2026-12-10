/**
 * 公司基础画像补厚（D1-5 / 2026-12-10）。
 *
 * 按"在招岗位数"取 Top N 公司，用 SEC EDGAR / Wikidata / Wikipedia / 官网四个来源
 * 补 description / industry / employees / size_band / hq_country / website /
 * listed_status / ticker / exchange / 官方实体 ID，逐字段留证。
 *
 * 关键约束（与 scripts/company-profiles.ts 同一套）：
 *   - 只补空、不覆盖；抓不到就留空，不用模型猜；
 *   - 默认 dry-run，不写库；`--apply` 才写；
 *   - 连接读 .env.local 的 UPSTREAM_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY，
 *     写库前拒绝回环地址（本地代理只读）；
 *   - 30 天内已补过的公司默认跳过（`--retry` 强制重跑）；
 *   - 单源失败只记错误，不中断整批。
 *
 * 用法：
 *   tsx scripts/company-profile-enrich.ts --limit=3 --dry-run
 *   tsx scripts/company-profile-enrich.ts --limit=1000 --apply
 *   tsx scripts/company-profile-enrich.ts --only-file=.tmp/only.txt --sources=sec,wikidata
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  companyNameKey,
  enrichCompany,
  summarizeOutcome,
  type CompanyRecord,
} from '../src/lib/company-enrichment';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const CACHE_FILE = path.join(repoRoot, '.tmp', 'company-enrich-cache', 'sec-company-tickers.json');
const PAGE_SIZE = 1000;
const RETRY_WINDOW_DAYS = 30;

/* --------------------------------------------------------------- 参数 */
function parseArgs(argv: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (!match) continue;
    map.set(match[1], match[2] ?? 'true');
  }
  return map;
}

const args = parseArgs(process.argv.slice(2));
const dryRun = !args.has('apply');
const limit = Number(args.get('limit') ?? 1000);
const minJobs = Number(args.get('min-jobs') ?? 1);
const concurrency = Math.max(1, Math.min(16, Number(args.get('concurrency') ?? 4)));
const retry = args.has('retry');
const reportArg = args.get('report');
const onlyFile = args.get('only-file');

function loadEnv(): Record<string, string> {
  const file = path.join(repoRoot, '.env.local');
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
      .map((line) => {
        const at = line.indexOf('=');
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

const SOURCE_FLAGS = {
  sec: true,
  wikidata: true,
  wikipedia: true,
  site: true,
} as const;

function parseSources(value: string | undefined): { flags: Record<keyof typeof SOURCE_FLAGS, boolean>; unknown: string[] } {
  const flags: Record<keyof typeof SOURCE_FLAGS, boolean> = { ...SOURCE_FLAGS };
  if (!value) return { flags, unknown: [] };
  const wanted = value.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  const unknown = wanted.filter((item) => !(item in flags));
  for (const key of Object.keys(flags) as Array<keyof typeof flags>) flags[key] = wanted.includes(key);
  return { flags, unknown };
}

/* --------------------------------------------------------------- 报告 */
function stamp(date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/* --------------------------------------------------------------- 数据 */

const ENRICH_COLUMNS = [
  'id', 'name', 'domain', 'description', 'industry', 'size_band', 'hq_country', 'website',
  'listed_status', 'ticker', 'exchange', 'employees', 'wikidata_qid', 'sec_cik',
  'profile_status', 'profile_source_url', 'profile_fields', 'enrichment_source', 'enriched_at',
].join(',');

const BASE_COLUMNS = 'id,name,domain,description,industry,size_band,hq_country,website,profile_status,profile_source_url';

interface VolumeRow { name_key: string; name: string; active_jobs: number }

/** 分页取全表（Supabase 单次默认最多 1000 行）。 */
async function selectAll<T>(
  sb: SupabaseClient,
  table: string,
  columns: string,
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await sb.from(table).select(columns).range(from, from + PAGE_SIZE - 1);
    if (error) return { rows, error: error.message };
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, error: null };
  }
}

async function loadCompanies(sb: SupabaseClient): Promise<{ rows: CompanyRecord[]; schemaReady: boolean; error: string | null }> {
  const full = await selectAll<CompanyRecord>(sb, 'companies', ENRICH_COLUMNS);
  if (!full.error) return { rows: full.rows, schemaReady: true, error: null };

  // 0183 未应用时退回基础列：只允许 dry-run，报告里仍然能看到合并结果
  const base = await selectAll<Record<string, unknown>>(sb, 'companies', BASE_COLUMNS);
  if (base.error) return { rows: [], schemaReady: false, error: base.error };
  const rows = base.rows.map((row) => ({
    ...(row as unknown as CompanyRecord),
    listed_status: null,
    ticker: null,
    exchange: null,
    employees: null,
    wikidata_qid: null,
    sec_cik: null,
    profile_fields: null,
    enrichment_source: null,
    enriched_at: null,
  }));
  return { rows, schemaReady: false, error: full.error };
}

/** 岗位量视图全量拉下来，在内存里过滤 + 排序 + 截断，避免分页和 order 打架。 */
async function loadVolume(sb: SupabaseClient): Promise<{ rows: VolumeRow[]; error: string | null }> {
  const all = await selectAll<VolumeRow>(sb, 'company_job_volume', 'name_key,name,active_jobs');
  if (all.error) return all;
  return {
    rows: all.rows
      .filter((row) => row.active_jobs >= minJobs)
      .sort((a, b) => b.active_jobs - a.active_jobs),
    error: null,
  };
}

function recentEnough(row: CompanyRecord): boolean {
  if (!row.enriched_at) return false;
  const at = Date.parse(row.enriched_at);
  if (!Number.isFinite(at)) return false;
  return Date.now() - at < RETRY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

/* --------------------------------------------------------------- 主流程 */

interface OutcomeRecord {
  id: number;
  name: string;
  name_key: string;
  active_jobs: number;
  status: 'dry_run' | 'written' | 'skip_recent' | 'skip_no_change' | 'skip_no_company' | 'error';
  columns: string[];
  fields?: unknown;
  evidence?: unknown;
  attempts?: unknown;
  profile_status?: string | null;
  enrichment_source?: string | null;
  notes?: string[];
  error?: string | null;
}

async function writePatch(sb: SupabaseClient, id: number, patch: Record<string, unknown>): Promise<string | null> {
  const payload = { ...patch, updated_at: new Date().toISOString() };
  let lastError = 'unknown error';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await sb.from('companies').update(payload).eq('id', id);
    if (!result.error) return null;
    lastError = result.error.message;
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return lastError;
}

function describe(record: OutcomeRecord): string {
  const fields = (record.fields ?? {}) as Record<string, unknown>;
  const text = (key: string): string => {
    const value = fields[key];
    if (value === null || value === undefined || value === '') return '—';
    return String(value);
  };
  const description = text('description');
  return [
    `${record.status === 'written' ? '✓' : record.status === 'error' ? '✗' : record.status === 'dry_run' ? '·' : '⤼'} ${record.name}`,
    `jobs=${record.active_jobs}`,
    `desc=${description === '—' ? '—' : `${description.slice(0, 60)}${description.length > 60 ? '…' : ''}`}`,
    `industry=${text('industry')}`,
    `emp=${text('employees')}`,
    `hq=${text('hq_country')}`,
    `web=${text('website')}`,
    `listed=${text('listed_status')}`,
    `src=${record.enrichment_source ?? '—'}`,
    record.error ? `error=${record.error}` : '',
  ].filter(Boolean).join(' | ');
}

async function main(): Promise<void> {
  if (!Number.isFinite(limit) || limit <= 0) {
    console.error(`--limit 无效：${args.get('limit')}`);
    process.exit(2);
  }
  const { flags, unknown } = parseSources(args.get('sources'));
  if (unknown.length > 0) console.warn(`忽略未知来源：${unknown.join(', ')}`);

  const env = { ...loadEnv(), ...process.env };
  const url = (env.UPSTREAM_SUPABASE_URL || env.SUPABASE_URL || '').trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    console.error('缺少 UPSTREAM_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(2);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.error(`UPSTREAM_SUPABASE_URL 不是合法 URL：${url}`);
    process.exit(2);
  }
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(parsed.hostname) || parsed.port.length > 0;
  if (loopback && !dryRun) {
    console.error(`拒绝写入回环/带端口的地址 ${url}（本地代理只读）。改用生产 UPSTREAM_SUPABASE_URL 或加 --dry-run。`);
    process.exit(2);
  }

  const sb = createClient(url, key, { auth: { persistSession: false } });

  const volume = await loadVolume(sb);
  if (volume.error) {
    console.error(`读取 company_job_volume 失败：${volume.error}（0183 迁移是否已应用？）`);
    process.exit(1);
  }
  const companies = await loadCompanies(sb);
  if (companies.error) {
    console.error(`读取 companies 失败：${companies.error}`);
    process.exit(1);
  }
  if (!companies.schemaReady) {
    console.warn(`⚠ 0183 未应用（${companies.error}）：只能 dry-run，写入会被拒绝`);
    if (!dryRun) process.exit(2);
  }

  const byKey = new Map<string, CompanyRecord>();
  for (const row of companies.rows) byKey.set(companyNameKey(row.name), row);

  const onlyKeys = onlyFile
    ? new Set(
        fs.readFileSync(onlyFile, 'utf8').split(/\r?\n/)
          .map((line) => line.trim()).filter(Boolean).map(companyNameKey),
      )
    : null;

  const candidates = volume.rows.slice(0, limit);
  const targets: Array<{ volume: VolumeRow; company: CompanyRecord }> = [];
  const records: OutcomeRecord[] = [];
  for (const item of candidates) {
    if (onlyKeys && !onlyKeys.has(item.name_key)) continue;
    const company = byKey.get(item.name_key);
    if (!company) {
      records.push({
        id: -1, name: item.name, name_key: item.name_key, active_jobs: item.active_jobs,
        status: 'skip_no_company', columns: [],
      });
      continue;
    }
    if (!retry && recentEnough(company)) {
      records.push({
        id: company.id, name: company.name, name_key: item.name_key, active_jobs: item.active_jobs,
        status: 'skip_recent', columns: [],
      });
      continue;
    }
    targets.push({ volume: item, company: { ...company, active_jobs: item.active_jobs } });
  }

  if (onlyKeys) {
    const seen = new Set(targets.map((item) => companyNameKey(item.company.name)));
    const missing = [...onlyKeys].filter((key) => !seen.has(key));
    if (missing.length > 0) console.warn(`--only-file 里有 ${missing.length} 家不在 Top ${limit} 内：${missing.slice(0, 5).join(', ')}`);
  }

  console.log(
    `候选 ${targets.length} 家（Top ${limit} 按 in-demand 岗位 / min-jobs=${minJobs}）`
    + `${dryRun ? '，dry-run 不写库' : ''}｜来源 ${Object.entries(flags).filter(([, on]) => on).map(([k]) => k).join(',') || '无'}`,
  );

  const tally = {
    written: 0, dryRun: 0, skipped: records.length, failed: 0,
    bySource: { sec: { hit: 0, miss: 0, error: 0 }, wikidata: { hit: 0, miss: 0, error: 0 }, wikipedia: { hit: 0, miss: 0, error: 0 }, site: { hit: 0, miss: 0, error: 0 } },
  };
  let processed = 0;
  const queue = [...targets];

  const worker = async (): Promise<void> => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      const outcome = await enrichCompany(item.company, {
        fetchImpl: fetch,
        cacheFile: CACHE_FILE,
        sources: flags,
      });
      const summary = summarizeOutcome(outcome);
      const record: OutcomeRecord = {
        id: item.company.id,
        name: item.company.name,
        name_key: item.volume.name_key,
        active_jobs: item.volume.active_jobs,
        status: 'dry_run',
        columns: summary.columns as string[],
        fields: summary.fields,
        evidence: summary.evidence,
        attempts: summary.attempts,
        profile_status: summary.profile_status as string | null,
        enrichment_source: summary.enrichment_source as string | null,
        notes: summary.notes as string[],
      };

      for (const attempt of outcome.attempts) {
        if (attempt.status === 'hit') tally.bySource[attempt.source].hit += 1;
        else if (attempt.status === 'miss') tally.bySource[attempt.source].miss += 1;
        else if (attempt.status === 'error') tally.bySource[attempt.source].error += 1;
      }

      if (!outcome.merged.changed) {
        record.status = 'skip_no_change';
        record.notes = [...(record.notes ?? []), '无新增字段'];
        tally.skipped += 1;
      } else if (dryRun) {
        tally.dryRun += 1;
      } else {
        const error = await writePatch(sb, item.company.id, outcome.merged.patch);
        if (error) {
          record.status = 'error';
          record.error = error;
          tally.failed += 1;
        } else {
          record.status = 'written';
          tally.written += 1;
        }
      }

      records.push(record);
      processed += 1;
      if (processed % 25 === 0 || processed === targets.length) {
        console.log(`  进度 ${processed}/${targets.length} — 写入 ${tally.written} / dry-run ${tally.dryRun} / 跳过 ${tally.skipped} / 失败 ${tally.failed}`);
      }
      console.log(`  ${describe(record)}`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, worker));

  records.sort((a, b) => b.active_jobs - a.active_jobs);
  const reportPath = reportArg
    ? path.resolve(repoRoot, reportArg)
    : path.join(repoRoot, '.tmp', `company-enrich-${stamp()}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({
    generated_at: new Date().toISOString(),
    dry_run: dryRun,
    limit,
    min_jobs: minJobs,
    sources: flags,
    schema_ready: companies.schemaReady,
    tally,
    records,
  }, null, 2), 'utf8');

  console.log('\n完成：');
  console.log(`  companies_job_volume 候选 ${candidates.length} / 实际处理 ${targets.length} / 跳过 ${tally.skipped}`);
  console.log(`  写入 ${tally.written} / dry-run 变更 ${tally.dryRun} / 失败 ${tally.failed}`);
  for (const [source, counts] of Object.entries(tally.bySource)) {
    console.log(`  ${source}: 命中 ${counts.hit} / 未匹配 ${counts.miss} / 失败 ${counts.error}`);
  }
  console.log(`  报告：${reportPath}`);
  if (tally.failed > 0) process.exit(1);
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
