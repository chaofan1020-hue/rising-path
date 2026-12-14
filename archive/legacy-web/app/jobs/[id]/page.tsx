import { cache } from 'react';
import type { Metadata } from 'next';

import { loadJobDetailSeed, type JobDetailSeed } from '@/lib/job-detail-seed';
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

/** 同一次请求里 generateMetadata 和页面各读一次，用 cache 去重，别查两遍库。 */
const loadJob = cache(async (id: string): Promise<JobDetailSeed | null> => loadJobDetailSeed(id));

function toJsonLdInput(seed: JobDetailSeed): JobJsonLdInput {
  const job = seed.job;
  const field = (key: string) => (typeof job[key] === 'string' ? (job[key] as string) : null);
  return {
    id: seed.id,
    title: seed.title,
    company: seed.company,
    region: field('region'),
    description: field('description'),
    requirements: field('requirements'),
    created_at: field('created_at'),
    valid_through: field('valid_through'),
    job_type: field('employment_kind') || field('job_type') || field('employment_type'),
    company_domain: ((job.company_profile as { domain?: string } | null)?.domain) ?? null,
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const seed = await loadJob(id);
  if (!seed) {
    return {
      title: '岗位不存在或已下架 | Liorvix',
      robots: { index: false, follow: false },
    };
  }

  const title = `${seed.title} · ${seed.company}`;
  const description = jobSeoDescription(toJsonLdInput(seed));
  const canonical = `/jobs/${seed.id}`;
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
  const seed = await loadJob(id);
  const jsonLd = seed ? serializeJsonLd(buildJobPostingJsonLd(toJsonLdInput(seed))) : null;

  return (
    <>
      {jsonLd ? (
        <script
          type="application/ld+json"
          // 已转义 "<"，描述里出现 </script> 也不会截断标签
          dangerouslySetInnerHTML={{ __html: jsonLd }}
        />
      ) : null}
      <JobDetailView
        initialJob={seed?.job ?? null}
        initialRelatedJobs={seed?.relatedJobs ?? []}
        initialCompanyOpenRoles={seed?.companyOpenRoles ?? null}
      />
    </>
  );
}
