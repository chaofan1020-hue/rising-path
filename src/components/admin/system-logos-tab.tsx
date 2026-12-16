'use client';

import { useCallback, useEffect, useState } from 'react';
import { ImageIcon, Pencil, Plus, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LogoUploadDialog } from '@/components/logo-upload-dialog';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminStatusPill,
} from '@/components/admin/ui-primitives';

interface LogoEntry {
  id: number | null;
  company_name: string;
  logo_url: string | null;
  fallback_logo_url: string | null;
  source: 'uploaded' | 'imported' | 'configured' | 'automatic';
  job_count: number;
}

const PAGE_SIZE = 24;

function LogoThumb({ item }: { item: LogoEntry }) {
  const [srcMode, setSrcMode] = useState<'primary' | 'fallback' | 'initial'>(
    item.logo_url ? 'primary' : item.fallback_logo_url ? 'fallback' : 'initial',
  );
  const url = srcMode === 'primary' ? item.logo_url : srcMode === 'fallback' ? item.fallback_logo_url : null;
  if (url) {
    return (
      <img
        src={url}
        alt={item.company_name}
        loading="lazy"
        className="h-10 w-10 rounded-lg object-contain p-1"
        style={{ backgroundColor: 'var(--admin-sur-2)' }}
        onError={() => setSrcMode(srcMode === 'primary' && item.fallback_logo_url ? 'fallback' : 'initial')}
      />
    );
  }
  return (
    <span
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
      style={{ backgroundColor: 'var(--admin-sur-2)', color: 'var(--admin-ink)' }}
    >
      {item.company_name.slice(0, 2).toUpperCase()}
    </span>
  );
}

export function SystemLogosTab() {
  const [logos, setLogos] = useState<LogoEntry[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState(0);
  const [source, setSource] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState('');
  const [editingPreview, setEditingPreview] = useState<{ url: string | null; fallback: string | null } | undefined>();

  useEffect(() => {
    const t = window.setTimeout(() => {
      setPage(1);
      setSearch(searchInput.trim());
    }, 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (search) params.set('search', search);
      if (source !== 'all') params.set('source', source);
      const res = await fetch(`/api/admin/company-logos?${params.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '读取企业 Logo 失败');
      setLogos(Array.isArray(json.logos) ? json.logos : []);
      setTotal(Number(json.total || 0));
      setTotalAll(Number(json.totalAll || json.total || 0));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取企业 Logo 失败');
    } finally {
      setLoading(false);
    }
  }, [page, search, source]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = (item?: LogoEntry) => {
    setEditingCompany(item?.company_name || '');
    setEditingPreview(item ? { url: item.logo_url, fallback: item.fallback_logo_url } : undefined);
    setDialogOpen(true);
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}

      <AdminSectionCard
        noPadding
        title={`企业 Logo 资产库（全库 ${totalAll.toLocaleString('zh-CN')} 家）`}
        description="服务端 24 条/页分页检索，按需替换官方高清 Logo"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48 sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
              <Input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="搜公司名…" className="h-8 pl-8 text-xs" />
            </div>
            <Select value={source} onValueChange={(v) => { setSource(v); setPage(1); }}>
              <SelectTrigger className="h-8 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部来源</SelectItem>
                <SelectItem value="uploaded">手工上传</SelectItem>
                <SelectItem value="imported">官方导入</SelectItem>
                <SelectItem value="configured">配置链接</SelectItem>
                <SelectItem value="automatic">自动推导</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />刷新
            </Button>
            <Button size="sm" className="admin-lime-btn h-8 text-xs" onClick={() => openEditor()}>
              <Plus className="mr-1 h-3.5 w-3.5" />上传 Logo
            </Button>
          </div>
        }
      >
        {loading ? (
          <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="admin-skeleton h-16 w-full" />
            ))}
          </div>
        ) : logos.length === 0 ? (
          <AdminEmptyState icon={<ImageIcon className="h-5 w-5" />} title="没有匹配的企业 Logo" />
        ) : (
          <div className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-3">
            {logos.map((item) => (
              <div
                key={item.company_name}
                className="flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors hover:bg-[var(--admin-sur-hover)]"
                style={{ borderColor: 'var(--admin-line-soft)' }}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <LogoThumb item={item} />
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold" style={{ color: 'var(--admin-ink)' }}>
                      {item.company_name}
                    </p>
                    <div className="mt-1 flex items-center gap-1.5">
                      <AdminStatusPill
                        label={item.source === 'uploaded' ? '上传' : item.source === 'imported' ? '导入' : item.source === 'configured' ? '配置' : '自动'}
                        tone={item.source === 'uploaded' || item.source === 'imported' ? 'emerald' : 'slate'}
                      />
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--admin-muted-2)' }}>
                        {item.job_count} 岗
                      </span>
                    </div>
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0" onClick={() => openEditor(item)} title="替换 Logo">
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
        <AdminPagination page={page} totalPages={totalPages} total={total} label="家公司" onPageChange={setPage} disabled={loading} />
      </AdminSectionCard>

      <LogoUploadDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        initialCompanyName={editingCompany}
        currentLogoUrl={editingPreview?.url || undefined}
        fallbackLogoUrl={editingPreview?.fallback || undefined}
        onSuccess={() => { void load(); }}
      />
    </div>
  );
}
