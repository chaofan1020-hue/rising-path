#!/usr/bin/env node
/**
 * 公开详情页巡检（E4e）：抽样 sitemap 里的岗位，检查 200/JSON-LD/OG/canonical，
 * 顺带复验匿名 API 限流。只打公网，不连库、不带密钥。
 *
 * 用法：node scripts/audit-public-pages.mjs
 * 退出码：全部通过为 0，有 FAIL 为 1。
 */

const idxRes = await fetch('https://liorvix.com/sitemap.xml');
if (!idxRes.ok) throw new Error(`index -> ${idxRes.status}`);
const idxXml = await idxRes.text();
const shardNums = [...idxXml.matchAll(/sitemap\/jobs-(\d+)\.xml/g)].map((m) => Number(m[1]));
console.log('shards:', shardNums.length);
const shards = [shardNums[0], shardNums[Math.floor(shardNums.length / 2)], shardNums[shardNums.length - 1]];

const ids = [];
for (const shard of shards) {
  const res = await fetch(`https://liorvix.com/sitemap/jobs-${shard}.xml`);
  if (!res.ok) throw new Error(`shard ${shard} -> ${res.status}`);
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>https:\/\/liorvix\.com\/jobs\/(\d+)<\/loc>/g)].map((m) => m[1]);
  for (const index of [0, Math.floor(locs.length / 3), Math.floor((locs.length * 2) / 3), locs.length - 1]) {
    ids.push(locs[index]);
  }
}

const decode = (value) =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

console.log('sampled ids:', ids.length);
const failures = [];
for (const id of ids) {
  const url = `https://liorvix.com/jobs/${id}`;
  const res = await fetch(url);
  const html = await res.text();
  const problems = [];
  if (res.status !== 200) problems.push(`status ${res.status}`);
  if (!/application\/ld\+json/.test(html)) problems.push('no json-ld');
  const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let ld = null;
  if (ldMatch) {
    try {
      ld = JSON.parse(ldMatch[1]);
    } catch {
      problems.push('json-ld invalid');
    }
  }
  if (ld && ld['@type'] !== 'JobPosting') problems.push(`type ${ld['@type']}`);
  if (!ld?.title) problems.push('no ld title');
  if (!ld?.hiringOrganization?.name) problems.push('no hiringOrganization');
  if (ld && !ld.jobLocation && !ld.jobLocationType) problems.push('no jobLocation');
  if (!/property="og:image" content="https:\/\/liorvix\.com\/og-jobs\.png"/.test(html)) problems.push('bad og:image');
  if (!/rel="canonical" href="https:\/\/liorvix\.com\/jobs\//.test(html)) problems.push('bad canonical');
  if (/岗位不存在/.test(html)) problems.push('not-found page');
  if (!ld?.description || ld.description.length < 15) problems.push('thin description');
  const title = decode((html.match(/<title>([^<]*)/) || [])[1] || '');
  if (ld && !title.includes(decode(String(ld.title)).slice(0, 20))) problems.push(`title mismatch: ${title.slice(0, 40)}`);
  if (problems.length) failures.push({ id, problems });
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${id} ${problems.join(', ')}`);
}

console.log(`\n${ids.length - failures.length}/${ids.length} passed`);

const limited = [];
for (let i = 1; i <= 12; i++) {
  const res = await fetch('https://liorvix.com/api/jobs/660200', { headers: { 'X-Forwarded-For': '198.51.100.77' } });
  limited.push(res.status);
}
console.log('rate-limit statuses:', limited.join(','), limited.includes(429) && limited.slice(-1)[0] === 429 ? '-> OK' : '-> CHECK');

if (failures.length) process.exit(1);
