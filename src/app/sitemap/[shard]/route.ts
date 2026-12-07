import { NextResponse } from 'next/server';

import { loadJobSitemapShardXml } from '@/lib/job-sitemap-data';

const CACHE_HEADERS = {
  'Content-Type': 'application/xml; charset=utf-8',
  // 源站进程内还有 1 小时缓存；这里再给 CDN 一天，爬虫打不穿到数据库
  'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400',
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shard: string }> },
) {
  const { shard } = await params;
  const match = /^jobs-(\d+)\.xml$/.exec(shard);
  if (!match) {
    return new NextResponse('not found', { status: 404 });
  }

  try {
    const xml = await loadJobSitemapShardXml(Number(match[1]));
    if (!xml) return new NextResponse('not found', { status: 404 });
    return new NextResponse(xml, { headers: CACHE_HEADERS });
  } catch {
    return new NextResponse('sitemap unavailable', { status: 503 });
  }
}
