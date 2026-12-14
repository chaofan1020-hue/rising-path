/**
 * Visual preview of the job card grid — NOT part of the product.
 *
 * /jobs sits behind AuthGuard and the local dev proxy is read-only, so logging in
 * against it is impossible. This route renders the same <JobCard> components from
 * real production rows so the card can actually be looked at.
 *
 * Deliberately left untracked: it exists for review only and must not ship.
 */

import { JobCardList } from '@/components/job-card';
import { PreviewJobCard } from './preview-job-card';
import { buildJobCardModel } from '@/lib/job-card';
import { jobReadTable } from '@/lib/job-read-source';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const dynamic = 'force-dynamic';

const COLUMNS = [
  'id', 'title', 'company', 'region', 'sponsorship', 'employment_type',
  'employment_category', 'experience_min_years', 'experience_max_years',
  'salary_range', 'posted_at', 'first_seen_at', 'created_at', 'job_url',
  'apply_url', 'source_url', 'requirements_structured', 'field_evidence', 'is_active',
].join(',');

interface Row {
  id: number;
  title: string | null;
  company: string | null;
  region: string | null;
  sponsorship: string | null;
  employment_type: string | null;
  employment_category: string | null;
  experience_min_years: number | null;
  experience_max_years: number | null;
  salary_range: string | null;
  posted_at: string | null;
  first_seen_at: string | null;
  created_at: string | null;
  job_url: string | null;
  apply_url: string | null;
  source_url: string | null;
  requirements_structured: { facets?: { skills?: unknown } } | null;
  field_evidence: { fields?: Record<string, { status?: string | null; source?: string | null }> } | null;
  is_active: boolean | null;
}

async function load(sort: 'rich' | 'fresh'): Promise<Row[]> {
  const client = getSupabaseClient();
  let query = client.from(jobReadTable()).select(COLUMNS).eq('is_active', true);
  if (sort === 'rich') {
    // salary present, so the terracotta accent is actually visible in review
    query = query
      .not('salary_range', 'is', null)
      .not('requirements_structured', 'is', null)
      .order('last_seen_at', { ascending: false });
  } else {
    query = query.order('created_at', { ascending: false });
  }
  const { data, error } = await query.limit(12);
  if (error) return [];
  return (data ?? []) as unknown as Row[];
}

async function logosFor(rows: Row[]): Promise<Record<string, string>> {
  const companies = [...new Set(rows.map((row) => row.company).filter((value): value is string => Boolean(value)))];
  if (companies.length === 0) return {};
  const client = getSupabaseClient();
  const { data } = await client.from('company_logos').select('company_name, logo_url').in('company_name', companies);
  const map: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{ company_name: string; logo_url: string | null }>) {
    if (row.logo_url) map[row.company_name] = row.logo_url;
  }
  return map;
}

export default async function PreviewCardsPage() {
  const [rich, fresh] = await Promise.all([load('rich'), load('fresh')]);
  const logos = await logosFor([...rich, ...fresh]);
  const now = Date.now();
  const sections: Array<{ title: string; note: string; rows: Row[] }> = [
    { title: '字段较全', note: '技能 / 经验 / 雇佣类型 / 薪资至少有一项', rows: rich.slice(0, 6) },
    { title: '最新采集', note: '列表按时间倒序时的第一屏，多数还没有正文', rows: fresh.slice(0, 6) },
  ];

  return (
    <main className="min-h-screen bg-[var(--background)] px-4 py-14 dark:bg-zinc-950">
      <div className="mx-auto max-w-[820px]">
        <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-zinc-500">Job card</p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-900 md:text-3xl dark:text-zinc-50">
          岗位卡片预览
        </h1>
        <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">
          真实生产数据渲染。整行即链接，指向企业官网的原始岗位页；收藏与加入网申在悬停时出现。
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <span className="text-[11px] uppercase tracking-[0.14em] text-zinc-500">sponsorship 三态</span>
          <span className="rounded-full bg-foreground px-2 py-[3px] text-[11px] font-medium leading-none text-background">可 Sponsor</span>
          <span className="rounded-full bg-muted px-2 py-[3px] text-[11px] font-medium leading-none text-muted-foreground">不 Sponsor</span>
          <span className="text-[11px] leading-none text-muted-foreground">Sponsor 未注明</span>
          <span className="text-[11px] text-zinc-500">实心 → 浅填充 → 纯文字；只有真信号占胶囊</span>
        </div>

        {sections.map((section) => (
          <section key={section.title} className="mt-12">
            <div className="mb-3 flex items-baseline gap-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500 dark:text-zinc-400">
                {section.title}
              </h2>
              <span className="text-[11.5px] text-zinc-500 dark:text-zinc-400">{section.note}</span>
            </div>
            <JobCardList>
              {section.rows.map((row) => (
                <PreviewJobCard
                  key={`${section.title}-${row.id}`}
                  card={buildJobCardModel(row, now)}
                  locale="zh"
                  logoUrl={row.company ? logos[row.company] : undefined}
                  isActive={row.is_active !== false}
                />
              ))}
            </JobCardList>
            {section.rows.length === 0 && (
              <p className="text-sm text-zinc-400">这一组没有取到数据（检查本地代理是否运行）。</p>
            )}
          </section>
        ))}
      </div>
    </main>
  );
}
