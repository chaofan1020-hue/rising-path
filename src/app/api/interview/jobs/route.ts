import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { sanitizeJobContent } from '@/lib/job-content';
import { TARGET_REGION_KEYWORDS, targetRegionPostgrestClauses } from '@/lib/job-region-scope';

import { jobReadTable } from '@/lib/job-read-source';
import { fetchStoredCompanyLogos } from '@/lib/company-logo-source';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';
export const runtime = 'nodejs';
// The endpoint has two query shapes (company catalog and company jobs), so
// keep request routing dynamic. Public cache headers and client-side caching
// still make the read-only responses reusable without build-time evaluation.
export const dynamic = 'force-dynamic';
const COMPANY_CACHE_TTL_MS = 300_000;
const JOBS_CACHE_TTL_MS = 300_000;
const PUBLIC_CATALOG_HEADERS = {
  // The catalog contains public job/company names and is safe to cache at the
  // browser and CDN. This removes the cold database wait from repeat visits.
  'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  'CDN-Cache-Control': 'public, max-age=300, stale-while-revalidate=600',
};
interface CompanyLogoEntry {
  logo_url: string | null;
  logo_fallback_url: string | null;
}

interface CompanyCatalogPayload {
  companies: string[];
  companyLogos: Record<string, CompanyLogoEntry>;
}

let companyCache: { expiresAt: number; payload: CompanyCatalogPayload } | null = null;
let companyCatalogInFlight: Promise<CompanyCatalogPayload> | null = null;
interface InterviewPickerJob {
  id: number;
  title: string;
  company: string;
  region?: string | null;
  logo_url?: string | null;
  logo_fallback_url?: string | null;
}

const jobsCache = new Map<string, { expiresAt: number; jobs: InterviewPickerJob[] }>();
const jobsInFlight = new Map<string, Promise<InterviewPickerJob[]>>();

function interviewRegionPatterns(): string[] {
  return Object.values(TARGET_REGION_KEYWORDS).flat().map((keyword) => `%${keyword}%`);
}

async function resolveLogosMap(companies: string[]): Promise<Record<string, CompanyLogoEntry>> {
  const client = getSupabaseClient();
  const unique = [...new Set(companies.map((c) => c.trim()).filter(Boolean))];
  const stored = new Map<string, string>();
  const domainMap = new Map<string, { domain: string | null; website: string | null }>();
  const CHUNK = 150;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const [storedChunk, mastersRes] = await Promise.all([
      fetchStoredCompanyLogos(client, slice).catch(() => new Map<string, string>()),
      client.from('companies').select('name, domain, website').in('name', slice),
    ]);
    for (const [k, v] of storedChunk) stored.set(k, v);
    if (!mastersRes.error && Array.isArray(mastersRes.data)) {
      for (const row of mastersRes.data as Array<{ name: string | null; domain: string | null; website: string | null }>) {
        if (row.name) domainMap.set(row.name, { domain: row.domain ?? null, website: row.website ?? null });
      }
    }
  }
  const out: Record<string, CompanyLogoEntry> = {};
  for (const name of unique) {
    const meta = domainMap.get(name);
    const resolved = resolveDisplayLogoUrls(
      name,
      null,
      stored.get(name) ?? null,
      meta?.domain ?? null,
      meta?.website ?? null,
    );
    if (resolved.logo_url || resolved.logo_fallback_url) {
      out[name] = resolved;
    }
  }
  return out;
}

async function loadCompanyCatalog(): Promise<CompanyCatalogPayload> {
  if (companyCatalogInFlight) return companyCatalogInFlight;
  companyCatalogInFlight = (async () => {
    const client = getSupabaseClient();
    const { data, error } = await client.rpc('get_interview_company_catalog', {
      p_region_patterns: interviewRegionPatterns(),
    });
    if (error) throw error;
    const companies = (data || [])
      .map((row: { company: string | null }) => row.company?.trim() || '')
      .filter(Boolean);
    const companyLogos = await resolveLogosMap(companies);
    return { companies, companyLogos };
  })();
  try {
    return await companyCatalogInFlight;
  } finally {
    companyCatalogInFlight = null;
  }
}

async function loadJobsForCompany(company: string): Promise<InterviewPickerJob[]> {
  const key = company.trim().toLocaleLowerCase();
  const cached = jobsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.jobs;
  const running = jobsInFlight.get(key);
  if (running) return running;
  const request = (async () => {
    const client = getSupabaseClient();
    const [{ data, error }, logosMap] = await Promise.all([
      client
        .from(jobReadTable())
        .select('id, title, company, region, job_url')
        .eq('company', company)
        .eq('is_active', true)
        .or(targetRegionPostgrestClauses().join(','))
        .order('created_at', { ascending: false })
        .limit(50),
      fetchStoredCompanyLogos(client, [company]).catch(() => new Map<string, string>()),
    ]);
    if (error) throw error;
    const storedLogo = logosMap.get(company) ?? null;
    const jobs = (data || []).map((job) => {
      const logos = resolveDisplayLogoUrls(job.company, job.job_url ?? null, storedLogo);
      return {
        id: job.id,
        title: sanitizeJobContent(job).title,
        company: job.company,
        region: job.region ?? null,
        logo_url: logos.logo_url,
        logo_fallback_url: logos.logo_fallback_url,
      };
    });
    jobsCache.set(key, { expiresAt: Date.now() + JOBS_CACHE_TTL_MS, jobs });
    return jobs;
  })();
  jobsInFlight.set(key, request);
  try {
    return await request;
  } finally {
    jobsInFlight.delete(key);
  }
}

// 获取可用于模拟面试的公司/岗位列表（岗位是公共数据，不依赖用户会话）
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const company = searchParams.get('company');

    if (company) {
      const jobs = await loadJobsForCompany(company);
      return NextResponse.json(
        { jobs, cached: Boolean(jobsCache.get(company.trim().toLocaleLowerCase())) },
        { headers: PUBLIC_CATALOG_HEADERS },
      );
    }

    if (companyCache && companyCache.expiresAt > Date.now()) {
      return NextResponse.json({
        companies: companyCache.payload.companies,
        companyLogos: companyCache.payload.companyLogos,
        count: companyCache.payload.companies.length,
        total: companyCache.payload.companies.length,
        appliedRegionFilter: true,
        hasMore: false,
        cached: true,
      }, { headers: PUBLIC_CATALOG_HEADERS });
    }

    const catalog = await loadCompanyCatalog();
    companyCache = { payload: catalog, expiresAt: Date.now() + COMPANY_CACHE_TTL_MS };
    return NextResponse.json({
      companies: catalog.companies,
      companyLogos: catalog.companyLogos,
      count: catalog.companies.length,
      total: catalog.companies.length,
      appliedRegionFilter: true,
      hasMore: false,
      cached: false,
    }, { headers: PUBLIC_CATALOG_HEADERS });
  } catch (error) {
    console.error('Interview jobs error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '获取岗位失败' },
      { status: 500 }
    );
  }
}
