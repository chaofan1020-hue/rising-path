/**
 * 公司档案抽取（JOB-12 / 阶段 D）。
 *
 * 只对"有域名且 logo 已确认"的公司，抓它自己站点的首页 + 最多两个 about/company
 * 页，抽取行业 / 规模 / 总部 / 一句话描述。所有字段强制来自同一个页面，
 * `profile_source_url` 记录该页——复核时能直接打开看原文。
 *
 * 明确不做的事（D9）：
 *   - 不用模型补全、不按域名或公司名猜测行业/规模/总部
 *   - 抽不到就留空并记 missing/review，UI 显示「未提供」
 *   - 不覆盖已有值（只补缺失字段）
 *
 * 用法：
 *   tsx scripts/company-profiles.ts --dry-run --limit=20
 *   tsx scripts/company-profiles.ts --limit=100 --concurrency=4
 *   tsx scripts/company-profiles.ts --retry --only=Asana,Stripe
 *   tsx scripts/company-profiles.ts --logo-any --limit=120
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  extractCompanyProfile,
  pickAboutLinks,
  type ExtractedProfile,
} from '../src/lib/company-profile';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [k, v] = arg.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);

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

const TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;

type Page = { url: string; html: string };

async function fetchHtml(url: string, timeoutMs = TIMEOUT_MS): Promise<Page | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company profile fetch)',
        accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml/i.test(contentType)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_HTML_BYTES) return null;
    return { url: res.url || url, html: buf.toString('utf8') };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Row = {
  id: number;
  name: string;
  domain: string;
  industry: string | null;
  size_band: string | null;
  hq_country: string | null;
  description: string | null;
};

function scoreProfile(profile: ExtractedProfile): number {
  return (profile.description ? 4 : 0)
    + (profile.hq ? 1 : 0)
    + (profile.sizeBand ? 1 : 0)
    + (profile.industries.length ? 1 : 0)
    + (profile.confidence === 'ok' ? 3 : 0);
}

/** 首页 + 关于页 + 兜底路径，去重后最多抓 3 页。 */
function candidateUrls(homeUrl: string, homeHtml: string): string[] {
  const links = pickAboutLinks(homeHtml, homeUrl);
  const origin = new URL(homeUrl).origin;
  const fallbacks = [
    '/about', '/about-us', '/company',
    // 规模/人数常挂在 facts & figures 这类子页
    '/facts', '/about/facts', '/company/facts', '/facts-and-figures', '/company-profile',
  ].map((p) => `${origin}${p}`);
  const ordered = [...links, ...fallbacks];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of ordered) {
    const key = url.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
    if (out.length >= 3) break;
  }
  return out;
}

async function processRow(row: Row, dryRun: boolean, sb: SupabaseClient): Promise<'ok' | 'review' | 'missing' | 'error'> {
  const home = await fetchHtml(`https://${row.domain}/`);
  if (!home) {
    console.log(`  ✗ ${row.name} (${row.domain}) — 首页不可达`);
    if (!dryRun) {
      await sb.from('companies').update({
        profile_status: 'missing',
        updated_at: new Date().toISOString(),
      }).eq('id', row.id);
    }
    return 'missing';
  }

  const pages: Page[] = [home];
  for (const url of candidateUrls(home.url, home.html)) {
    const page = await fetchHtml(url);
    if (page) pages.push(page);
  }

  const extracted = pages
    .map((page) => extractCompanyProfile(page.html, page.url, row.name))
    .sort((a, b) => scoreProfile(b) - scoreProfile(a));
  const best = extracted[0];
  if (!best) {
    console.log(`  ✗ ${row.name} — 无可解析页面`);
    return 'error';
  }

  const hasAny = Boolean(best.description || best.hq || best.sizeBand || best.industries.length);
  const status: 'ok' | 'review' | 'missing' = !hasAny ? 'missing' : best.confidence === 'ok' ? 'ok' : 'review';
  const summary = [
    best.description ? `desc=${best.description.slice(0, 70)}${best.description.length > 70 ? '…' : ''}` : 'desc=—',
    `hq=${best.hq ?? '—'}`,
    `size=${best.sizeBand ?? '—'}`,
    `industry=${best.industries.join('/') || '—'}`,
    `source=${best.sourceUrl}`,
    `status=${status}${best.reasons.length ? ` (${best.reasons.join('; ')})` : ''}`,
  ].join(' | ');
  console.log(`  ${status === 'missing' ? '✗' : status === 'review' ? '△' : '✓'} ${row.name} (${row.domain}) — ${summary}`);

  if (dryRun) return status;
  if (status === 'missing') {
    // 记 missing 而不是留在 pending：否则每次全量跑都会重新选中这批
    await sb.from('companies').update({
      profile_status: 'missing',
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);
    return status;
  }

  // 只补空字段：已有值不覆盖
  const patch: Record<string, unknown> = {
    profile_status: status,
    profile_source_url: best.sourceUrl,
    updated_at: new Date().toISOString(),
  };
  if (best.description && !row.description) patch.description = best.description;
  if (best.hq && !row.hq_country) patch.hq_country = best.hq;
  if (best.sizeBand && !row.size_band) patch.size_band = best.sizeBand;
  if (best.industries.length && !row.industry) patch.industry = best.industries.join(', ');

  const { error } = await sb.from('companies').update(patch).eq('id', row.id);
  if (error) {
    console.log(`  ✗ ${row.name} — 写库失败：${error.message}`);
    return 'error';
  }
  return status;
}

async function main(): Promise<void> {
  const env = { ...loadEnv(), ...process.env };
  const url = (env.UPSTREAM_SUPABASE_URL || env.SUPABASE_URL || '').trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const dryRun = args.has('dry-run');
  const limit = Number(args.get('limit') ?? 50);
  const concurrency = Number(args.get('concurrency') ?? 4);
  // 同 company-logos：公司名里可能带逗号，精确指定时用 --only-file（一行一个）
  const onlyFile = args.get('only-file');
  const only = onlyFile
    ? fs.readFileSync(onlyFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : args.get('only')?.split(',').map((s) => s.trim()).filter(Boolean);
  const retry = args.has('retry');

  if (!url || !key) {
    console.error('缺少 UPSTREAM_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(2);
  }
  if (/127\.0\.0\.1|localhost|:\d{2,5}$/.test(new URL(url).hostname) && !dryRun) {
    console.error(`拒绝写入回环地址 ${url}（本地代理只读）。改用 UPSTREAM_SUPABASE_URL 或加 --dry-run。`);
    process.exit(2);
  }

  const sb: SupabaseClient = createClient(url, key, { auth: { persistSession: false } });

  // --logo-any：logo 没拿到不代表站点不可达（大站常把图标挡掉），
  // 这批公司域名已验证，档案照样可以抽；抓不到页面会自然记 missing。
  const logoAny = args.has('logo-any');
  let query = sb
    .from('companies')
    .select('id,name,domain,industry,size_band,hq_country,description')
    .not('domain', 'is', null)
    .order('id')
    .limit(limit);
  if (!logoAny) query = query.eq('logo_status', 'ok');
  query = retry
    ? query.in('profile_status', ['missing', 'review'])
    : query.eq('profile_status', 'pending');
  if (only?.length) query = query.in('name', only);

  const { data, error } = await query;
  if (error) {
    console.error(`读取 companies 失败：${error.message}`);
    process.exit(1);
  }
  const rows = (data ?? []) as Row[];
  if (rows.length === 0) {
    console.log('没有待抽取的公司（domain 非空、logo_status=ok、profile_status=pending）');
    return;
  }

  console.log(`待抽取 ${rows.length} 家${dryRun ? '（dry-run，不写库）' : ''}`);
  const tally = { ok: 0, review: 0, missing: 0, error: 0 };

  for (let i = 0; i < rows.length; i += concurrency) {
    const slice = rows.slice(i, i + concurrency);
    const outcomes = await Promise.all(slice.map((row) => processRow(row, dryRun, sb)));
    for (const outcome of outcomes) tally[outcome] += 1;
    console.log(`  进度 ${Math.min(i + concurrency, rows.length)}/${rows.length}`);
  }

  console.log(`\n完成：ok ${tally.ok} / review ${tally.review} / missing ${tally.missing} / error ${tally.error}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
