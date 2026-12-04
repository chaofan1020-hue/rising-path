/**
 * 扩量触发器周报（GROW-12）。
 *
 * 回答一个问题：现在该不该扩量。输出四类数字：
 *   1. 活跃岗位总数
 *   2. 近 N 天新增（first_seen_at）与关闭（jobs_v3.is_closed），以及净增
 *   3. 「市场 × 职能」组合的结果量分布（判断哪里"搜不到"）
 *   4. 触发结论（该扩 / 不该扩 / 为什么）
 *
 * 只读：连 .env.local 里的只读代理，绝不对生产写。
 *
 * 用法：
 *   pnpm exec tsx scripts/jobs-inventory-report.ts
 *   pnpm exec tsx scripts/jobs-inventory-report.ts --days=30
 *   pnpm exec tsx scripts/jobs-inventory-report.ts --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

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
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);

type Filter = { op: 'eq' | 'gte'; column: string; value: string | boolean | number };

async function countOf(sb: SupabaseClient, table: string, filters: Filter[] = []): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let q = sb.from(table).select('*', { count: 'exact', head: true });
    for (const f of filters) {
      q = f.op === 'eq' ? q.eq(f.column, f.value) : q.gte(f.column, f.value as string);
    }
    const { count, error } = await q;
    if (!error) return count ?? null;
    // 只读代理偶发限流/超时：退避重试，失败返回 null（不能当成 0）
    if (attempt === 2) {
      console.error(`  ! ${table} 计数失败：${error.message}`);
      return null;
    }
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  return null;
}

async function main(): Promise<void> {
  const env = { ...loadEnv(), ...process.env };
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || env.SUPABASE_ANON_KEY?.trim();
  if (!url || !key) {
    console.error('缺少 SUPABASE_URL / SUPABASE_*_KEY（读 .env.local）');
    process.exit(2);
  }

  const days = Number(args.get('days') ?? 7);
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const sb = createClient(url, key, { auth: { persistSession: false } });

  async function facetTop(dimension: string, limit: number): Promise<Array<{ value: string; jobs: number }>> {
    const { data, error } = await sb
      .from('job_facet_counts')
      .select('value,jobs')
      .eq('dimension', dimension)
      .order('jobs', { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return data as Array<{ value: string; jobs: number }>;
  }

  const active = (await countOf(sb, 'jobs_search_v1', [{ op: 'eq', column: 'is_active', value: true }])) ?? 0;
  const added = await countOf(sb, 'jobs_search_v1', [{ op: 'gte', column: 'first_seen_at', value: since }]);
  const closed = await countOf(sb, 'jobs_v3', [
    { op: 'eq', column: 'is_closed', value: true },
    { op: 'gte', column: 'updated_at', value: since },
  ]);

  const functions = await facetTop('job_function', 8);
  const countries = await facetTop('country', 6);

  const matrix: Array<{ country: string; job_function: string; jobs: number }> = [];
  let unreadable = 0;
  for (const c of countries) {
    for (const f of functions) {
      if (c.value === 'unknown' || f.value === 'unknown') continue;
      const n = await countOf(sb, 'jobs_search_v1', [
        { op: 'eq', column: 'is_active', value: true },
        { op: 'eq', column: 'country_code', value: c.value },
        { op: 'eq', column: 'job_function', value: f.value },
      ]);
      if (n === null) {
        unreadable += 1;
        continue;
      }
      matrix.push({ country: c.value, job_function: f.value, jobs: n });
    }
  }

  const sizes = matrix.map((m) => m.jobs).sort((a, b) => a - b);
  const pick = (p: number) =>
    sizes.length ? sizes[Math.min(sizes.length - 1, Math.floor(p * sizes.length))] : 0;
  const thin = matrix.filter((m) => m.jobs < 100);

  const net = added === null || closed === null ? null : added - closed;
  const verdict: string[] = [];
  if (net !== null && net < 0) verdict.push('净增为负：启动 E4 剩余批次');
  if (closed !== null && added !== null && closed > added) verdict.push('关闭快于新增：启动扩量');
  if (thin.length / Math.max(1, matrix.length) > 0.2) {
    verdict.push(`${thin.length}/${matrix.length} 个「市场×职能」组合结果 <100：按缺口定向扩`);
  }
  if (verdict.length === 0) verdict.push('无触发：不扩量，继续岗位主线');

  const report = {
    generated_at: new Date().toISOString(),
    window_days: days,
    active,
    added,
    closed,
    net,
    market_function: {
      combinations: matrix.length,
    unreadable,
      min: sizes[0] ?? 0,
      p10: pick(0.1),
      p50: pick(0.5),
      max: sizes[sizes.length - 1] ?? 0,
      thin_countries_functions: thin.slice(0, 10),
    },
    verdict,
  };

  if (args.get('json') === 'true') {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const n = (v: number | null) => (v === null ? '不可读' : v.toLocaleString('en-US'));
  console.log(`扩量周报 · ${report.generated_at.slice(0, 10)} · 窗口 ${days} 天\n`);
  console.log(`活跃岗位      ${n(active)}`);
  console.log(`新增          ${n(added)}`);
  console.log(`关闭          ${n(closed)}`);
  console.log(`净增          ${n(net)}\n`);
  if (added !== null && active > 0 && added > active * 0.05) {
    console.log('注意：新增数含迁移/回填噪声（created_at/first_seen_at 在 v3 重建时被重置），只看趋势，不当绝对值。\n');
  }
  console.log(
    `市场×职能组合 ${matrix.length} 个（不可读 ${unreadable}）：min ${report.market_function.min} / p10 ${report.market_function.p10} / p50 ${report.market_function.p50} / max ${report.market_function.max}`,
  );
  if (thin.length) {
    console.log(`结果 <100 的组合 ${thin.length} 个，前 10：`);
    for (const t of thin.slice(0, 10)) console.log(`  ${t.country} × ${t.job_function}: ${t.jobs}`);
  }
  console.log('\n结论：');
  for (const v of verdict) console.log(`  - ${v}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});


