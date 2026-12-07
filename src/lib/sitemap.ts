/**
 * sitemap 分片（E3）。
 *
 * 岗位总量 50 万+，单个 sitemap 上限 5 万条，所以按 2.5 万条一片切。
 * 这里只放纯函数：XML 生成与分片数学，方便单测；取数在 job-sitemap-data.ts。
 */

export const SITEMAP_SHARD_SIZE = 25_000;

/** 与 JSON-LD 共用同一套站点地址规则。 */
export function sitemapBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  return (configured && configured.startsWith('http') ? configured : 'https://liorvix.com').replace(/\/+$/, '');
}

export function shardCount(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.ceil(total / SITEMAP_SHARD_SIZE);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface SitemapUrlEntry {
  id: number;
  lastModified?: string | null;
}

/** 单页最多 5 万条；这里每片 2.5 万，单个 XML 约 2MB。 */
export function buildUrlsetXml(entries: SitemapUrlEntry[], baseUrl = sitemapBaseUrl()): string {
  const urls = entries.map((entry) => {
    const lastmod = entry.lastModified ? `<lastmod>${escapeXml(entry.lastModified)}</lastmod>` : '';
    return `<url><loc>${escapeXml(`${baseUrl}/jobs/${entry.id}`)}</loc>${lastmod}<changefreq>daily</changefreq><priority>0.8</priority></url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function buildSitemapIndexXml(shards: number, baseUrl = sitemapBaseUrl()): string {
  const entries = Array.from({ length: shards }, (_, index) => {
    return `<sitemap><loc>${escapeXml(`${baseUrl}/sitemap/jobs-${index}.xml`)}</loc></sitemap>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</sitemapindex>\n`;
}
