import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseClient } from '@/storage/database/supabase-client';
import { loadStorageSkill } from '@/lib/storage-utils';
import { ADMIN_PERMISSIONS, requireAdminPermission } from '@/lib/admin-permissions';
import { recordAdminAuditEvent, recordAdminAuditFailure } from '@/lib/admin-audit';
import { resolveDisplayLogoUrls } from '@/lib/company-logo';

interface CompanyLogoCatalogRow {
  id: number | null;
  company_name: string;
  logo_url: string | null;
  fallback_logo_url: string | null;
  source: 'uploaded' | 'imported' | 'configured' | 'automatic';
  job_count: number;
  updated_at: string | null;
}

let catalogCache: { expiresAt: number; logos: CompanyLogoCatalogRow[] } | null = null;
const CATALOG_CACHE_MS = 30_000;

function invalidateCatalogCache() {
  catalogCache = null;
}

async function loadCompanyLogoCatalog(): Promise<CompanyLogoCatalogRow[]> {
  if (catalogCache && catalogCache.expiresAt > Date.now()) return catalogCache.logos;

  const supabase = getSupabaseClient();
  const [{ data: uploadedLogos, error: uploadedError }, { data: configuredCompanies, error: configuredError }, activeCompanies] = await Promise.all([
    supabase.from('company_logos').select('id, company_name, logo_url, updated_at').order('company_name'),
    supabase.from('company_config').select('id, company_name, logo_url, updated_at').order('company_name'),
    supabase.rpc('list_active_company_options'),
  ]);

  if (uploadedError) throw new Error(`读取已上传 logo 失败: ${uploadedError.message}`);
  if (configuredError) throw new Error(`读取企业配置失败: ${configuredError.message}`);

  if (activeCompanies.error) throw new Error(`读取岗位公司失败: ${activeCompanies.error.message}`);

  const companyJobs = new Map<string, { jobUrl: string | null; jobCount: number }>(
    (activeCompanies.data ?? []).map((job: { company_name: string; job_url: string | null; job_count: number }) => [
      job.company_name.trim(),
      { jobUrl: job.job_url, jobCount: Number(job.job_count) },
    ] as const),
  );

  const uploadedByCompany = new Map((uploadedLogos || []).map((logo) => [logo.company_name, logo]));
  const configuredByCompany = new Map((configuredCompanies || []).map((company) => [company.company_name, company]));
  const companyNames = new Set([
    ...companyJobs.keys(),
    ...uploadedByCompany.keys(),
    ...configuredByCompany.keys(),
  ]);

  const logos = [...companyNames]
    .sort((a, b) => a.localeCompare(b))
    .map((companyName): CompanyLogoCatalogRow => {
      const uploaded = uploadedByCompany.get(companyName);
      const configured = configuredByCompany.get(companyName);
      const job = companyJobs.get(companyName);
      const configuredLogo = typeof configured?.logo_url === 'string' && configured.logo_url.trim()
        ? configured.logo_url.trim()
        : null;
      const logos = resolveDisplayLogoUrls(companyName, job?.jobUrl, uploaded?.logo_url || configuredLogo);
      const source: CompanyLogoCatalogRow['source'] = uploaded?.logo_url
        ? uploaded.logo_url.includes('/logos/imported/') ? 'imported' : 'uploaded'
        : configuredLogo
          ? 'configured'
          : 'automatic';

      return {
        id: uploaded?.id || configured?.id || null,
        company_name: companyName,
        logo_url: logos.logo_url,
        fallback_logo_url: logos.logo_fallback_url,
        source,
        job_count: job?.jobCount || 0,
        updated_at: uploaded?.updated_at || configured?.updated_at || null,
      };
    });

  catalogCache = { expiresAt: Date.now() + CATALOG_CACHE_MS, logos };
  return logos;
}

export async function GET(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const allLogos = await loadCompanyLogoCatalog();
    const params = request.nextUrl.searchParams;
    const search = (params.get('search') || '').trim().toLowerCase();
    const sourceFilter = (params.get('source') || '').trim().toLowerCase();
    const wantAll = params.get('all') === '1';

    let filtered = allLogos;
    if (search) {
      filtered = filtered.filter((item) => item.company_name.toLowerCase().includes(search));
    }
    if (sourceFilter && sourceFilter !== 'all') {
      filtered = filtered.filter((item) => item.source === sourceFilter);
    }

    if (wantAll) {
      return NextResponse.json({ logos: filtered, total: filtered.length, totalAll: allLogos.length });
    }

    const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(params.get('pageSize') || '24', 10) || 24));
    const start = (page - 1) * pageSize;
    const logos = filtered.slice(start, start + pageSize);

    return NextResponse.json({
      logos,
      total: filtered.length,
      totalAll: allLogos.length,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
    });
  } catch (error) {
    console.error('Error fetching logos:', error);
    return NextResponse.json({ error: '获取 logo 列表失败' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const supabase = getSupabaseClient();
    const formData = await request.formData();
    
    const companyName = formData.get('company_name') as string;
    const logoFile = formData.get('logo') as File;
    
    if (!companyName) {
      return NextResponse.json({ error: '公司名称不能为空' }, { status: 400 });
    }
    
    if (!logoFile) {
      return NextResponse.json({ error: '请选择 logo 文件' }, { status: 400 });
    }
    
    // 验证文件类型
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'];
    if (!allowedTypes.includes(logoFile.type)) {
      return NextResponse.json({ error: '只支持 JPG、PNG、GIF、WebP 格式' }, { status: 400 });
    }
    
    // 验证文件大小（最大 500KB）
    if (logoFile.size > 500 * 1024) {
      return NextResponse.json({ error: 'Logo 文件不能超过 500KB' }, { status: 400 });
    }
    
    // 上传到存储
    const storageUtils = await loadStorageSkill();
    const fileName = `logos/${companyName.toLowerCase().replace(/\s+/g, '_')}_${randomUUID()}.${logoFile.name.split('.').pop()}`;
    const logoUrl = await storageUtils.uploadFile(logoFile, fileName);
    
    if (!logoUrl) {
      return NextResponse.json({ error: '上传失败' }, { status: 500 });
    }
    
    // 保存到数据库
    const { data, error } = await supabase
      .from('company_logos')
      .upsert({
        company_name: companyName,
        logo_url: logoUrl,
        updated_at: new Date().toISOString(),
      })
      .select()
      .single();
    
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateCatalogCache();

    await recordAdminAuditEvent({
      request,
      action: 'company_logo.upsert',
      resourceType: 'company_logo',
      resourceId: companyName,
      metadata: { company_name: companyName, file_size: logoFile.size, content_type: logoFile.type },
    });
    
    return NextResponse.json({
      success: true,
      data,
    });
  } catch (error) {
    console.error('Error uploading logo:', error);
    await recordAdminAuditFailure({ request, action: 'company_logo.upsert', resourceType: 'company_logo', error });
    return NextResponse.json({ error: '上传失败' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const permissionError = await requireAdminPermission(request, ADMIN_PERMISSIONS.configWrite);
  if (permissionError) return permissionError;

  try {
    const supabase = getSupabaseClient();
    const searchParams = request.nextUrl.searchParams;
    const companyName = searchParams.get('company_name');
    
    if (!companyName) {
      return NextResponse.json({ error: '公司名称不能为空' }, { status: 400 });
    }
    
    const { error } = await supabase
      .from('company_logos')
      .delete()
      .eq('company_name', companyName);
    
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateCatalogCache();

    await recordAdminAuditEvent({
      request,
      action: 'company_logo.delete',
      resourceType: 'company_logo',
      resourceId: companyName,
    });
    
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting logo:', error);
    await recordAdminAuditFailure({ request, action: 'company_logo.delete', resourceType: 'company_logo', error });
    return NextResponse.json({ error: '删除失败' }, { status: 500 });
  }
}
