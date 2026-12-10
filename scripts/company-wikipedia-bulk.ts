/**
 * Wikipedia 批量补简介：先 search 找条目，再取 summary 首段。
 *
 * 与既有 wiki 适配器的区别：那条链路依赖 Wikidata 的 enwiki sitelink，名字匹配
 * 不上就整块跳过。这里直接用搜索接口按公司名找条目，覆盖"有维基条目、但 Wikidata
 * 标签对不上"的公司（如带地名/集团后缀的名字）。
 *
 * 只读外部接口，不写库；结果写 TSV，SQL 侧只补空字段。
 *
 * 用法：tsx .tmp/wikipedia-bulk.ts <names.txt> <out.tsv>
 */
import fs from 'node:fs';

import { normalizeCompanyName, looksLikeCompany } from '../src/lib/company-domain';

const UA = 'LiorvixBot/1.0 (+https://liorvix.com; company profile)';
const SEARCH = 'https://en.wikipedia.org/w/api.php';
const SUMMARY = 'https://en.wikipedia.org/api/rest_v1/page/summary/';

/** 明显不是公司的条目：影视/专辑/人物/地名/消歧义。 */
const NOT_COMPANY = /\b(film|movie|album|song|band|novel|video game|tv series|television series|municipality|village|town|genus|species|surname|given name|footballer|cricketer|politician|actor|actress)\b/i;

/** 普通名词条目："A scribe is a person who…"——公司名恰好是个通用词时最容易撞上。 */
const GENERIC_NOUN = /^(?:a|an|the)\s+([a-z][a-z\s-]{1,40}?)\s+(?:is|was|are|were|refers to)\b/i;

type Hit = { name: string; title: string; extract: string; url: string };

async function fetchJson(url: string): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { 'user-agent': UA, accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function searchTitles(name: string): Promise<string[]> {
  const url = `${SEARCH}?action=query&list=search&srsearch=${encodeURIComponent(name)}&srlimit=4&format=json&origin=*`;
  const json = (await fetchJson(url)) as { query?: { search?: Array<{ title?: string }> } } | null;
  return (json?.query?.search ?? []).map((item) => item.title ?? '').filter(Boolean);
}

async function summaryOf(title: string): Promise<{ extract: string; url: string; type: string } | null> {
  const json = (await fetchJson(`${SUMMARY}${encodeURIComponent(title.replace(/ /g, '_'))}`)) as
    | { extract?: string; content_urls?: { desktop?: { page?: string } }; type?: string }
    | null;
  if (!json?.extract) return null;
  return {
    extract: json.extract.replace(/\s+/g, ' ').trim(),
    url: json.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    type: json.type ?? '',
  };
}

function acceptable(name: string, title: string, extract: string, type: string): boolean {
  if (type === 'disambiguation') return false;
  if (extract.length < 60) return false;
  if (NOT_COMPANY.test(extract.slice(0, 220))) return false;
  if (/may refer to/i.test(extract.slice(0, 160))) return false;
  // "A scribe is a person who…" 这类通用词条目不是公司
  const generic = GENERIC_NOUN.exec(extract.slice(0, 120));
  if (generic && normalizeCompanyName(generic[1]) === normalizeCompanyName(name)) return false;
  // 条目名与公司名要么归一后相等，要么互相包含（"Acme Robotics, Inc." vs "Acme Robotics"）
  const a = normalizeCompanyName(name).replace(/\s+/g, '');
  const b = normalizeCompanyName(title).replace(/\s+/g, '');
  if (!a || !b) return false;
  if (a !== b && !b.startsWith(a) && !a.startsWith(b)) return false;
  return looksLikeCompany(name, extract);
}

async function main(): Promise<void> {
  const [inputFile, outputFile, concurrencyRaw] = process.argv.slice(2);
  if (!inputFile || !outputFile) {
    console.error('用法：tsx .tmp/wikipedia-bulk.ts <names.txt> <out.tsv> [concurrency]');
    process.exit(2);
  }
  const concurrency = Math.max(1, Math.min(16, Number(concurrencyRaw ?? 6)));
  const names = fs.readFileSync(inputFile, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  console.log(`待查 ${names.length} 家，并发 ${concurrency}`);

  const hits: Hit[] = [];
  let index = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const i = index;
      index += 1;
      if (i >= names.length) return;
      const name = names[i];
      const titles = await searchTitles(name);
      let picked: Hit | null = null;
      for (const title of titles.slice(0, 3)) {
        const summary = await summaryOf(title);
        if (!summary) continue;
        if (!acceptable(name, title, summary.extract, summary.type)) continue;
        picked = { name, title, extract: summary.extract.slice(0, 600), url: summary.url };
        break;
      }
      if (picked) hits.push(picked);
      done += 1;
      if (done % 100 === 0) console.log(`  进度 ${done}/${names.length} — 命中 ${hits.length}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));

  const lines = hits.map((hit) => [hit.name, hit.title, hit.extract, hit.url].join('\t'));
  fs.writeFileSync(outputFile, ['name\ttitle\textract\turl', ...lines].join('\n') + '\n', 'utf8');
  console.log(`\n命中 ${hits.length}/${names.length} → ${outputFile}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
