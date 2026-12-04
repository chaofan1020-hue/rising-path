/**
 * 公司 Logo 抓取与入库（JOB-11 / 阶段 C）。
 *
 * 数据来源必须是公司自己站点上的 apple-touch-icon / icon / og:image，
 * 抓到的图落到我们自己的存储（默认 risingpath-assets 公共桶），渲染时
 * 不再依赖 favicon.im、google s2 这类第三方服务。
 *
 * 明确不做的事：
 *   - 不猜域名（域名来自 companies.domain，由 company-domain-probe 带证据写入）
 *   - 不生成、不"补画"任何 logo；抓不到就记 missing，UI 回落到首字母
 *
 * 用法：
 *   tsx scripts/company-logos.ts --dry-run --limit=10
 *   tsx scripts/company-logos.ts --limit=50 --concurrency=3
 *   tsx scripts/company-logos.ts --only=Amazon,Bosch
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { extractLogoCandidates, inspectImage, isUsableLogo, safeSlug } from '../src/lib/logo-candidates';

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

const TIMEOUT_MS = 12_000;
const MAX_BYTES = 3 * 1024 * 1024;

async function fetchBuffer(url: string): Promise<{ status: number; buf: Buffer; contentType: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company logo fetch)' },
    });
    if (!res.ok) return { status: res.status, buf: Buffer.alloc(0), contentType: '' };
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_BYTES) return { status: 413, buf: Buffer.alloc(0), contentType: '' };
    return { status: res.status, buf: Buffer.from(ab), contentType: res.headers.get('content-type') ?? '' };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Row = { id: number; name: string; domain: string };

type Outcome =
  | { kind: 'ok'; logoUrl: string; sourceUrl: string; bytes: number; mime: string }
  | { kind: 'missing'; reason: string }
  | { kind: 'error'; reason: string };

async function resolveLogo(row: Row): Promise<Outcome> {
  const page = await fetchBuffer(`https://${row.domain}`);
  if (!page) return { kind: 'error', reason: 'homepage unreachable' };
  if (page.status !== 200 || page.buf.length === 0) {
    return { kind: 'missing', reason: `homepage ${page.status}` };
  }
  const html = page.buf.toString('utf8').slice(0, 400_000);
  const candidates = extractLogoCandidates(html, `https://${row.domain}/`);
  if (candidates.length === 0) return { kind: 'missing', reason: 'no icon/og:image' };

  for (const candidate of candidates) {
    const img = await fetchBuffer(candidate.url);
    if (!img || img.status !== 200 || img.buf.length === 0) continue;
    const info = inspectImage(img.buf);
    if (!info || !isUsableLogo(info, candidate.kind)) continue;
    return {
      kind: 'ok',
      logoUrl: '',
      sourceUrl: candidate.url,
      bytes: img.buf.length,
      mime: info.mime,
    };
  }
  return { kind: 'missing', reason: 'candidates too small or unreadable' };
}

async function main(): Promise<void> {
  const env = { ...loadEnv(), ...process.env };
  const url = (env.UPSTREAM_SUPABASE_URL || env.SUPABASE_URL || '').trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const bucket = env.SUPABASE_ASSETS_BUCKET?.trim() || 'risingpath-assets';
  const dryRun = args.has('dry-run');
  const limit = Number(args.get('limit') ?? 20);
  const concurrency = Number(args.get('concurrency') ?? 3);
  const only = args.get('only')?.split(',').map((s) => s.trim()).filter(Boolean);

  if (!url || !key) {
    console.error('缺少 UPSTREAM_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(2);
  }
  if (/127\.0\.0\.1|localhost|:\d{2,5}$/.test(new URL(url).hostname) && !dryRun) {
    console.error(`拒绝写入回环地址 ${url}（本地代理只读）。改用 UPSTREAM_SUPABASE_URL 或加 --dry-run。`);
    process.exit(2);
  }

  const sb: SupabaseClient = createClient(url, key, { auth: { persistSession: false } });

  let query = sb
    .from('companies')
    .select('id,name,domain')
    .not('domain', 'is', null)
    .eq('logo_status', 'pending')
    .order('id')
    .limit(limit);
  if (only?.length) query = query.in('name', only);

  const { data, error } = await query;
  if (error) {
    console.error(`读取 companies 失败：${error.message}`);
    process.exit(1);
  }
  const rows = (data ?? []) as Row[];
  if (rows.length === 0) {
    console.log('没有待处理的公司（logo_status=pending 且 domain 非空）');
    return;
  }

  console.log(`待处理 ${rows.length} 家${dryRun ? '（dry-run，不写库）' : ''}`);
  const tally = { ok: 0, missing: 0, error: 0 };

  for (let i = 0; i < rows.length; i += concurrency) {
    const slice = rows.slice(i, i + concurrency);
    const outcomes = await Promise.all(slice.map(async (row) => ({ row, outcome: await resolveLogo(row) })));

    for (const { row, outcome } of outcomes) {
      if (outcome.kind !== 'ok') {
        tally[outcome.kind] += 1;
        console.log(`  ✗ ${row.name} (${row.domain}) — ${outcome.reason}`);
        if (!dryRun) {
          await sb
            .from('companies')
            .update({
              logo_status: outcome.kind,
              logo_attempted_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', row.id);
        }
        continue;
      }

      const img = await fetchBuffer(outcome.sourceUrl);
      if (!img || img.buf.length === 0) {
        tally.error += 1;
        continue;
      }
      const info = inspectImage(img.buf);
      if (!info) {
        tally.missing += 1;
        continue;
      }
      const objectPath = `company-logos/${safeSlug(row.name)}-${row.id}.${info.ext}`;
      const publicUrl = `${url.replace(/\/$/, '')}/storage/v1/object/public/${bucket}/${objectPath}`;

      if (dryRun) {
        tally.ok += 1;
        console.log(`  ✓ ${row.name} (${row.domain}) — ${info.width}×${info.height} ${info.mime} → ${objectPath}`);
        continue;
      }

      const up = await sb.storage.from(bucket).upload(objectPath, img.buf, {
        contentType: info.mime,
        upsert: true,
      });
      if (up.error) {
        tally.error += 1;
        console.log(`  ✗ ${row.name} — 上传失败：${up.error.message}`);
        continue;
      }

      const patch = await sb
        .from('companies')
        .update({
          logo_url: publicUrl,
          logo_source_url: outcome.sourceUrl,
          logo_status: 'ok',
          logo_attempted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id);
      if (patch.error) {
        tally.error += 1;
        console.log(`  ✗ ${row.name} — 写库失败：${patch.error.message}`);
        continue;
      }
      tally.ok += 1;
      console.log(`  ✓ ${row.name} (${row.domain}) — ${info.width}×${info.height} ${info.mime} → ${publicUrl}`);
    }
    console.log(`  进度 ${Math.min(i + concurrency, rows.length)}/${rows.length}`);
  }

  console.log(`\n完成：ok ${tally.ok} / missing ${tally.missing} / error ${tally.error}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
