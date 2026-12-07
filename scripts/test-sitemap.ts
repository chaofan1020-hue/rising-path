import assert from 'node:assert/strict';

import {
  SITEMAP_SHARD_SIZE,
  buildSitemapIndexXml,
  buildUrlsetXml,
  shardCount,
  sitemapBaseUrl,
} from '../src/lib/sitemap';

// 分片数学
assert.equal(SITEMAP_SHARD_SIZE, 25_000);
assert.equal(shardCount(0), 0);
assert.equal(shardCount(-5), 0);
assert.equal(shardCount(1), 1);
assert.equal(shardCount(25_000), 1);
assert.equal(shardCount(25_001), 2);
assert.equal(shardCount(517_921), 21);

// 站点地址：默认生产域名，可用环境变量覆盖并去掉尾斜杠
delete process.env.NEXT_PUBLIC_SITE_URL;
assert.equal(sitemapBaseUrl(), 'https://liorvix.com');
process.env.NEXT_PUBLIC_SITE_URL = 'https://staging.liorvix.com/';
assert.equal(sitemapBaseUrl(), 'https://staging.liorvix.com');
delete process.env.NEXT_PUBLIC_SITE_URL;

// urlset：绝对地址、lastmod 可选、XML 特殊字符转义
const urlset = buildUrlsetXml([
  { id: 660200, lastModified: '2026-12-07T01:00:00.000Z' },
  { id: 660201, lastModified: null },
]);
assert.ok(urlset.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
assert.ok(urlset.includes('<loc>https://liorvix.com/jobs/660200</loc>'));
assert.ok(urlset.includes('<lastmod>2026-12-07T01:00:00.000Z</lastmod>'));
assert.ok(urlset.includes('<loc>https://liorvix.com/jobs/660201</loc>'));
assert.ok(!urlset.includes('<lastmod></lastmod>'));
assert.ok(urlset.trimEnd().endsWith('</urlset>'));

const escaped = buildUrlsetXml([{ id: 1 }], 'https://x.test/?a=1&b=2');
assert.ok(escaped.includes('https://x.test/?a=1&amp;b=2/jobs/1'));

// 索引：片数与文件名
const index = buildSitemapIndexXml(3);
assert.ok(index.includes('<loc>https://liorvix.com/sitemap/jobs-0.xml</loc>'));
assert.ok(index.includes('<loc>https://liorvix.com/sitemap/jobs-2.xml</loc>'));
assert.ok(index.trimEnd().endsWith('</sitemapindex>'));

console.log('sitemap tests passed');
