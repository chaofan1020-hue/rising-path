import { NextResponse } from 'next/server';

import { activeJobCount } from '@/lib/job-sitemap-data';
import { buildSitemapIndexXml, shardCount } from '@/lib/sitemap';

export const revalidate = 3600;

export async function GET() {
  try {
    const total = await activeJobCount();
    const shards = Math.max(1, shardCount(total));
    return new NextResponse(buildSitemapIndexXml(shards), {
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400',
      },
    });
  } catch {
    return new NextResponse('sitemap index unavailable', { status: 503 });
  }
}
