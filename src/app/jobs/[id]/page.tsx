import type { Metadata } from 'next';

import { getSupabaseClient } from '@/storage/database/supabase-client';
import { jobReadTable } from '@/lib/job-read-source';
import {
  buildJobPostingJsonLd,
  jobSeoDescription,
  serializeJsonLd,
  type JobJsonLdInput,
} from '@/lib/job-jsonld';

import JobDetailView from './job-detail-view';

interface Props {
  params: Promise<{ id: string }>;
}

interface JobSeoRow extends JobJsonLdInput {
  description: string | null;
  requirements: string | null;
}

/**
 * 只查 SEO 需要的列：标题、公司、地点、描述、时间。
 * 认证/限流仍在 /api/jobs/[id]，这一层是给爬虫和分享卡片用的。
 */
async function loadJobForSeo(id: string): Promise<JobSeoRow | null> {
  if (!/^\d+$/.test(id)) return null;
  try {
    const client = getSupabaseClient();
    const { data } = await client
      .from(jobReadTable())
      .select('id,title,company,region,description,requirements,job_url,created_at,valid_through,job_type')
      .eq('id', id)
      .eq('is_active', true)
      .maybeSingle();
    if (!data) return null;

    const { data: company } = await client
      .from('companies')
      .select('domain')
      .eq('name', data.company)
      .maybeSingle();

    return { ...data, company_domain: company?.domain ?? null } as JobSeoRow;
  } catch {
    // 数据库抖动时宁可少一份结构化数据，也不能让页面 500。
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const job = await loadJobForSeo(id);
  if (!job) {
    return {
      title: '岗位不存在或已下架 | Liorvix',
      robots: { index: false, follow: false },
    };
  }

  const title = `${job.title} · ${job.company}`;
  const description = jobSeoDescription(job);
  const canonical = `/jobs/${job.id}`;
  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      type: 'article',
      title,
      description,
      url: canonical,
      siteName: 'Liorvix',
      images: [{ url: '/og-jobs.png', width: 1200, height: 630, alt: 'Liorvix 留学生岗位' }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: ['/og-jobs.png'],
    },
  };
}

export default async function JobDetailPage({ params }: Props) {
  const { id } = await params;
  const job = await loadJobForSeo(id);
  const jsonLd = job ? serializeJsonLd(buildJobPostingJsonLd(job)) : null;

  return (
    <>
      {jsonLd ? (
        <script
          type="application/ld+json"
          // 已转义 "<"，描述里出现 </script> 也不会截断标签
          dangerouslySetInnerHTML={{ __html: jsonLd }}
        />
      ) : null}
      <JobDetailView />
    </>
  );
}
