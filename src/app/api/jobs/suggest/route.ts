import { NextRequest, NextResponse } from 'next/server';
import {
  loadJobSearchDirectory,
  suggestFromDirectory,
} from '@/lib/job-search-directory';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  try {
    const rawQ = (request.nextUrl.searchParams.get('q') || '').trim().slice(0, 60);
    const directory = await loadJobSearchDirectory();
    const suggestions = suggestFromDirectory(rawQ, directory, {
      companies: 6,
      cities: 3,
      roles: 3,
    });
    return NextResponse.json(suggestions, {
      headers: {
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
      },
    });
  } catch (error) {
    console.error('[Jobs Suggest] failed:', error);
    return NextResponse.json(
      { query: '', companies: [], cities: [], roles: [] },
      { status: 200 },
    );
  }
}
