/**
 * Wikidata 批量补画像：一次 SPARQL 查 100 个公司名，拿英文一句话简介 / 官网 /
 * 行业 / 员工数。比逐个 wbsearchentities 快得多，也能命中 API 搜索漏掉的别名。
 *
 * 只发只读查询，不写库；结果写成 TSV，由 SQL 侧合并（只补空字段）。
 *
 * 用法：tsx .tmp/wikidata-bulk.ts .tmp/lead-wd-names.txt .tmp/wikidata-bulk.tsv
 */
import fs from 'node:fs';

const ENDPOINT = 'https://query.wikidata.org/sparql';
const UA = 'LiorvixBot/1.0 (+https://liorvix.com; company profile)';
const BATCH = 100;

const ORG_TYPES = [
  'Q4830453', // business
  'Q43229', // organization
  'Q783794', // company
  'Q6881511', // enterprise
  'Q891723', // public company
  'Q210167', // privately held company
  'Q163740', // nonprofit
  'Q1364904', // subsidiary
  'Q1201876', // startup
].map((id) => `wd:${id}`).join(' ');

type Row = {
  name: string;
  qid: string;
  description: string;
  website: string;
  industry: string;
  employees: string;
  hq: string;
};

function escapeLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildQuery(names: string[]): string {
  const values = names.map((name) => `"${escapeLiteral(name)}"@en`).join(' ');
  return `SELECT ?name ?item ?desc ?website ?industryLabel ?employees ?hqLabel WHERE {
  VALUES ?name { ${values} }
  { ?item rdfs:label ?name } UNION { ?item skos:altLabel ?name }
  ?item wdt:P31 ?type .
  VALUES ?type { ${ORG_TYPES} }
  OPTIONAL { ?item schema:description ?desc . FILTER(LANG(?desc) = "en") }
  OPTIONAL { ?item wdt:P856 ?website }
  OPTIONAL { ?item wdt:P452 ?industry . ?industry rdfs:label ?industryLabel . FILTER(LANG(?industryLabel) = "en") }
  OPTIONAL { ?item wdt:P1128 ?employees }
  OPTIONAL { ?item wdt:P159 ?hq . ?hq rdfs:label ?hqLabel . FILTER(LANG(?hqLabel) = "en") }
}
LIMIT 4000`;
}

async function runQuery(names: string[]): Promise<Row[]> {
  const body = new URLSearchParams({ query: buildQuery(names), format: 'json' });
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'user-agent': UA,
          accept: 'application/sparql-results+json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      });
      if (res.status === 429 || res.status >= 500) {
        await new Promise((resolve) => setTimeout(resolve, 3_000 * attempt));
        continue;
      }
      if (!res.ok) throw new Error(`http ${res.status}`);
      const json = (await res.json()) as {
        results: { bindings: Record<string, { value: string }>[] };
      };
      return json.results.bindings.map((binding) => ({
        name: binding.name?.value ?? '',
        qid: (binding.item?.value ?? '').split('/').pop() ?? '',
        description: binding.desc?.value ?? '',
        website: binding.website?.value ?? '',
        industry: binding.industryLabel?.value ?? '',
        employees: binding.employees?.value ?? '',
        hq: binding.hqLabel?.value ?? '',
      }));
    } catch (error) {
      if (attempt === 4) {
        console.warn(`  批次失败：${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  return [];
}

async function main(): Promise<void> {
  const [inputFile, outputFile] = process.argv.slice(2);
  if (!inputFile || !outputFile) {
    console.error('用法：tsx .tmp/wikidata-bulk.ts <names.txt> <out.tsv>');
    process.exit(2);
  }
  const names = fs.readFileSync(inputFile, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  console.log(`待查 ${names.length} 个公司名，每批 ${BATCH}`);

  const collected = new Map<string, Row>();
  for (let i = 0; i < names.length; i += BATCH) {
    const batch = names.slice(i, i + BATCH);
    const rows = await runQuery(batch);
    for (const row of rows) {
      // 同名多条时保留"有英文简介"的那条
      const key = row.name.toLowerCase();
      const existing = collected.get(key);
      if (!existing || (!existing.description && row.description)) collected.set(key, row);
    }
    console.log(`  进度 ${Math.min(i + BATCH, names.length)}/${names.length} — 命中 ${collected.size}`);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  }

  const lines = [...collected.values()].map((row) => [
    row.name,
    row.qid,
    row.description.replace(/\s+/g, ' '),
    row.website,
    row.industry,
    row.employees,
    row.hq,
  ].join('\t'));
  fs.writeFileSync(outputFile, ['name\tqid\tdescription\twebsite\tindustry\temployees\thq', ...lines].join('\n') + '\n', 'utf8');
  const withDesc = [...collected.values()].filter((row) => row.description).length;
  console.log(`\n命中 ${collected.size} 家，其中带英文简介 ${withDesc} 家 → ${outputFile}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  process.exit(1);
});
