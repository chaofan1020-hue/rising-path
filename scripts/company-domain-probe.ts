/**
 * 公司域名探测（JOB-10 / B3）。
 *
 * 只读 + 只发外部 HTTP：把结果写成 TSV，供人工复核后再入库。
 * 不写数据库——写入通道是生产 psql（见 docs/EXECUTION-PLAN.md 阶段 B）。
 *
 * 解析阶梯（每级都要有证据）：
 *   1. apply_url 的 host，且不是 ATS 域名            -> domain_source=apply_url
 *   2. ATS 路径里的 slug + 候选域名，需 HTTP 校验通过 -> domain_source=ats_path
 *   3. src/lib/company-logo.ts 的人工映射表           -> domain_source=curated
 *   4. 都不中                                          -> 空（禁止猜 .com）
 *
 * 校验规则见 src/lib/company-domain.ts 的 looksLikeCompany：宁可漏，不可错。
 *
 * 用法：
 *   pnpm exec tsx scripts/company-domain-probe.ts --limit=25
 *   pnpm exec tsx scripts/company-domain-probe.ts --names=tmp/top200.txt --limit=50 --out=tmp/domains.tsv
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { COMPANY_DOMAINS } from '../src/lib/company-logo';
import {
  atsSlug,
  hostOf,
  isAtsHost,
  isParkedTitle,
  looksLikeCompany,
  normalizeCompanyName,
  titleOf,
} from '../src/lib/company-domain';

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

const TIMEOUT_MS = 8000;
const CONCURRENCY = Number(args.get('concurrency') ?? 4);

async function fetchText(url: string): Promise<{ status: number; html: string; finalUrl: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'LiorvixBot/1.0 (+https://liorvix.com; company profile enrichment)' },
    });
    const html = res.ok ? (await res.text()).slice(0, 200_000) : '';
    return { status: res.status, html, finalUrl: res.url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Workday 的 URL 里藏着租户名和站点名：
 *   https://ngc.wd1.myworkdayjobs.com/Northrop_Grumman_External_Site/job/...
 *   → ngc / northropgrumman
 * 这里只是"候选"，仍然要过 HTTP + 标题校验才算数——Workday 没有公开接口能反查
 * 公司官网，不给候选的话这批公司永远解析不出来。
 */
function workdayTokens(url: string | null | undefined): string[] {
  const host = hostOf(url);
  if (!host || !host.includes('myworkdayjobs.com')) return [];
  const tenant = host.split('.')[0]?.replace(/[^a-z0-9]/gi, '').toLowerCase();
  let site = '';
  try {
    const first = new URL(url!).pathname.split('/').filter(Boolean)[0] ?? '';
    // 站点名按分隔符拆开，再丢掉 Workday 的固定词（rec/ext/external/site…）。
    // 直接对整段做正则替换不可靠：`_rec` 后面紧跟 `_`，\b 不成立。
    const parts = first
      .split(/[_\-\s]+/)
      .filter(Boolean)
      .filter((p) => !/^(rec|ext|external|site|careers|jobs|job|prod|gateway|us|usa|global|www|home)$/i.test(p));
    site = parts.join('').replace(/[^a-z0-9]/gi, '').toLowerCase();
  } catch {
    site = '';
  }
  return [tenant, site].filter((v): v is string => Boolean(v) && v.length >= 3);
}

/**
 * 公司名的别名变体：岗位数据里常见 "RTX (Raytheon)" 这种写法，
 * 只要页面标题命中"括号外"或"括号内"任一部分即可——但仍然是标题里的
 * 真实词，不是猜测。
 */
function nameVariants(name: string): string[] {
  const base = name.trim();
  const withoutParens = base.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const inner = [...base.matchAll(/\(([^)]+)\)/g)].map((m) => m[1].trim());
  return [...new Set([base, withoutParens, ...inner].filter((v) => v.length >= 2))];
}

function titleMatches(name: string, title: string): boolean {
  return nameVariants(name).some((variant) => looksLikeCompany(variant, title));
}

type Resolution = {
  name: string;
  domain: string;
  source: 'apply_url' | 'ats_path' | 'curated' | '';
  evidence: string;
  status: string;
};

async function resolve(
  sb: SupabaseClient,
  name: string,
): Promise<Resolution> {
  const { data } = await sb
    .from('jobs_search_v1')
    .select('apply_url')
    .eq('company', name)
    .eq('is_active', true)
    .not('apply_url', 'is', null)
    .limit(1);

  const row = (data ?? [])[0] as { apply_url?: string | null } | undefined;
  const applyUrl = row?.apply_url ?? null;
  const host = hostOf(applyUrl);

  // 1. 官方域名
  if (applyUrl && host && !isAtsHost(host)) {
    return { name, domain: host, source: 'apply_url', evidence: applyUrl.slice(0, 120), status: 'unverified' };
  }

  // 2. ATS slug -> 候选域名 -> HTTP 校验
  const slug = atsSlug(applyUrl);
  const nameSlug = normalizeCompanyName(name).replace(/\s+/g, '');
  const candidates = [...new Set(
    [slug, nameSlug, slug?.replace(/(group|global|careers|jobs|inc|llc|corp)$/, ''), ...workdayTokens(applyUrl)]
      .filter((v): v is string => Boolean(v) && /^[a-z0-9][a-z0-9-]{1,60}$/.test(v!)),
  )].slice(0, 6);

  if (args.has('debug')) {
    console.log(`  [debug] ${name} candidates=${JSON.stringify(candidates)} applyUrl=${applyUrl}`);
  }

  for (const candidate of candidates) {
    // .com 先试；如果 .com 是 403/429/999（站点挡爬虫），不能退到 .io/.co 碰运气——
    // 12-04 实测 northropgrumman.com 挡爬虫、northropgrumman.io 是冒名站，
    // 一旦回落就会把冒名站当官网。
    const comDomain = `${candidate}.com`;
    const com = await fetchText(`https://${comDomain}`);
    if (com && (com.status === 403 || com.status === 429 || com.status === 999)) {
      return {
        name,
        domain: comDomain,
        source: 'ats_path',
        evidence: `${applyUrl?.slice(0, 70)} -> HTTP ${com.status} (需人工确认)`,
        status: 'blocked',
      };
    }
    if (com && com.status === 200) {
      const title = titleOf(com.html);
      if (title && !isParkedTitle(title, comDomain) && titleMatches(name, title)) {
        return {
          name,
          domain: comDomain,
          source: 'ats_path',
          evidence: `${applyUrl?.slice(0, 60)} -> ${title.slice(0, 120)}`,
          status: 'verified',
        };
      }
      // 标题对不上就停下，不再试 .io/.co
      continue;
    }

    // .com 明确不存在（404/DNS 失败）时才考虑 .io/.co，且只接受标题校验通过的
    for (const tld of ['io', 'co']) {
      const domain = `${candidate}.${tld}`;
      const page = await fetchText(`https://${domain}`);
      if (!page || page.status !== 200) continue;
      const title = titleOf(page.html);
      if (title && !isParkedTitle(title, domain) && titleMatches(name, title)) {
        return {
          name,
          domain,
          source: 'ats_path',
          evidence: `${applyUrl?.slice(0, 60)} -> ${title.slice(0, 120)}`,
          status: 'verified',
        };
      }
    }
  }

  // 3. 人工映射表（精确名 / 忽略大小写）
  const curated = COMPANY_DOMAINS[name] ?? Object.entries(COMPANY_DOMAINS).find(
    ([k]) => k.toLowerCase() === name.toLowerCase(),
  )?.[1];
  if (curated) {
    return { name, domain: curated, source: 'curated', evidence: 'company-logo.ts map', status: 'curated' };
  }

  return { name, domain: '', source: '', evidence: applyUrl?.slice(0, 80) ?? '', status: 'unresolved' };
}

async function main(): Promise<void> {
  const env = { ...loadEnv(), ...process.env };
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || env.SUPABASE_ANON_KEY?.trim();
  if (!url || !key) {
    console.error('缺少 SUPABASE_URL / SUPABASE_*_KEY');
    process.exit(2);
  }
  const sb = createClient(url, key, { auth: { persistSession: false } });

  const limit = Number(args.get('limit') ?? 25);
  const outFile = args.get('out') ? path.resolve(repoRoot, args.get('out')!) : null;
  const namesArg = args.get('names');

  let names: string[];
  if (namesArg) {
    names = fs
      .readFileSync(path.resolve(repoRoot, namesArg), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.split('\t')[0].split('|')[0].trim())
      .filter(Boolean);
  } else {
    // 没有名单时按岗位量取头部：先取一批公司名，无法在 PostgREST 里 group，
    // 因此这里退化成"按 id 取前 N 家"，仅用于冒烟。
    const { data } = await sb.from('companies').select('name').order('id').limit(limit);
    names = (data ?? []).map((r) => r.name as string);
  }

  const batch = names.slice(0, limit);
  const results: Resolution[] = [];
  for (let i = 0; i < batch.length; i += CONCURRENCY) {
    const slice = batch.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(slice.map((n) => resolve(sb, n)));
    results.push(...settled);
    console.log(`  进度 ${Math.min(i + CONCURRENCY, batch.length)}/${batch.length}`);
  }

  const rows = results.map((r) => [r.name, r.domain, r.source, r.status, r.evidence].join('\t'));
  const header = ['name', 'domain', 'source', 'status', 'evidence'].join('\t');
  const payload = [header, ...rows].join('\n');
  if (outFile) {
    fs.writeFileSync(outFile, payload, 'utf8');
    console.log(`\n写入 ${outFile}`);
  } else {
    console.log(`\n${payload}`);
  }

  const bySource = new Map<string, number>();
  for (const r of results) {
    const k = r.source || 'unresolved';
    bySource.set(k, (bySource.get(k) ?? 0) + 1);
  }
  console.log('\n来源分布：');
  for (const [k, v] of bySource) console.log(`  ${k}: ${v}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});






