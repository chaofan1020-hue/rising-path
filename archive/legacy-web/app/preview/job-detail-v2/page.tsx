/**
 * Visual review page for the job surfaces — NOT part of the product.
 *
 * `/jobs` and `/jobs/[id]` sit behind AuthGuard, so the real pages cannot be
 * opened while reviewing the design. This route renders the *same* components
 * against fixtures, including the sparse cases that matter: no logo, no salary,
 * no company profile.
 *
 * The layout follows the benchmark's information architecture (tabs → identity →
 * fact grid → summary → taxonomy → sectioned copy → decision rail) with Liorvix's
 * own material: warm paper, near-black ink, one terracotta accent.
 */

import Link from 'next/link';
import { ArrowUpRight, Zap } from 'lucide-react';

import {
  CompanyPanel,
  DetailList,
  DetailSection,
  DetailTabs,
  FreeBadge,
  JobDetailHeader,
  JobPaper,
  RailCard,
  SalaryBenchmarkNote,
  SalarySummary,
  SimilarJobsPanel,
  SkillChips,
  SponsorshipPanel,
} from '@/components/job-detail/job-detail-ui';
import { JobCardListV2, JobCardV2 } from '@/components/job-card-v2';
import { buildJobCardV2, formatSalaryView, type JobCardV2Model } from '@/lib/job-card-v2';

export const dynamic = 'force-dynamic';

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const SECTIONS = {
  responsibilities: [
    'Build and improve the internal developer platform: CI/CD, agentic AI infrastructure and shared build systems.',
    'Make the monorepo pipeline faster and more reliable so engineers spend time shipping, not waiting on builds.',
    'Productionise the agent platform: observability, retrieval and the context-engineering patterns that keep agents reliable.',
    'Consolidate fragmented build systems into a single paved road so new products can ship to production quickly.',
    'Partner with engineers across the company to find toil, codify patterns and automate it away.',
  ],
  requirements: [
    '5+ years building and operating production services and platform infrastructure in modern cloud environments.',
    'Proficiency with Go (Golang), or strong readiness to ramp quickly.',
    'Experience with CI/CD systems and container-based orchestration at monorepo scale.',
    'Strong communication: able to work with engineers across the company to automate manual work.',
    'Comfortable with ambiguity in a high-paced "ship it" culture.',
  ],
  benefits: [
    'Flexible, remote-first culture with bi-annual destination summits.',
    'Stock options on hire and promotion, with a 10-year exercise window.',
    '100% covered health, vision and dental premiums for you and your dependents.',
    '18 weeks paid parental leave for birthing parents.',
  ],
};

function card(input: Parameters<typeof buildJobCardV2>[0]): JobCardV2Model {
  return buildJobCardV2(input);
}

const CARDS: JobCardV2Model[] = [
  card({
    id: 1,
    title: 'Senior Software Engineer, Developer Platform',
    company: 'Chainguard',
    region: 'Seattle, WA; Bellevue, WA',
    workplace_type: 'Remote',
    sponsorship: 'yes',
    employment_type: 'Full-time',
    experience_min_years: 5,
    salary_range: 'USD $157,000 - $184,000 per year',
    posted_at: iso(15),
    job_url: 'https://www.chainguard.dev/careers',
    requirements_structured: { facets: { skills: ['go', 'kubernetes', 'ci_cd', 'terraform'] } },
    company_meta: {
      name: 'Chainguard',
      short_desc: 'Cloud-native development platform providing low-to-zero CVE container images.',
      industry: 'Cloud Computing, Cyber Security, Software',
      headquarters: 'Kirkland, Washington, USA',
      employee_range: '201-500',
    },
  }),
  card({
    id: 2,
    title: 'Senior Backend Engineer',
    company: 'Monte Carlo',
    region: 'United States',
    workplace_type: 'Remote',
    experience_min_years: 6,
    salary_range: 'USD $180,000 - $230,000 per year',
    posted_at: iso(27),
    job_url: 'https://www.montecarlodata.com/careers',
    company_sponsorship_history: { similarRolesLastThreeYears: 3 },
    requirements_structured: { facets: { skills: ['python', 'distributed systems', 'dbt'] } },
    company_meta: {
      name: 'Monte Carlo',
      short_desc: 'Data and AI observability platform that detects and resolves data quality issues.',
      industry: 'Artificial Intelligence (AI), Enterprise Software',
      headquarters: 'San Francisco, CA',
      employee_range: '51-200',
      funding_stage: 'Late Stage',
    },
  }),
  card({
    id: 3,
    title: 'Software Engineer 4/5 – Model Serving Systems, AI Platform',
    company: 'Netflix',
    region: 'Los Gatos, CA',
    workplace_type: 'Hybrid',
    sponsorship: 'no',
    employment_type: 'Full-time',
    experience_min_years: 8,
    salary_range: 'USD $500,000 - $860,000 per year',
    posted_at: iso(50),
    job_url: 'https://jobs.netflix.com',
    company_meta: {
      name: 'Netflix',
      short_desc: 'Streaming platform for TV series and films.',
      industry: 'Digital Media, Video',
      employee_range: '10001+',
      funding_stage: 'Public',
    },
  }),
  card({
    id: 4,
    title: 'Data Analyst, Growth',
    company: 'Northwind Health',
    region: '3 Locations',
    sponsorship: 'unknown',
    employment_type: 'Full-time',
    posted_at: iso(180),
    job_url: 'https://example.com/careers',
    company_meta: { name: 'Northwind Health' },
  }),
];

const BENCHMARK = {
  sampleSize: 17904,
  currency: 'USD',
  p25: 125000,
  p50: 160500,
  p75: 201400,
  scope: 'country' as const,
  band: 'senior' as const,
};

export default function PreviewJobDetailV2() {
  const rich = CARDS[0];
  const salaryLabel = formatSalaryView(rich.salary, 'en');

  const facts = [
    salaryLabel ? `${salaryLabel} · published salary` : 'Salary not listed',
    'Full-time',
    'Remote',
    'Senior level',
    '5+ years exp',
    'Seattle, WA + 1 more',
  ];

  return (
    <main className="min-h-screen bg-[#faf7f2] pb-24 text-[#12100e] dark:bg-zinc-950 dark:text-white">
      {/* site chrome, preview only */}
      <div className="border-b border-[#ece5db] bg-white dark:border-white/10 dark:bg-zinc-950">
        <div className="mx-auto flex h-[66px] max-w-[1200px] items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-[#12100e] text-[11px] font-black text-white">
              L
            </span>
            <span className="text-[19px] font-extrabold tracking-[-0.02em]">Liorvix</span>
          </div>
          <nav className="hidden items-center gap-7 text-[14.5px] font-semibold text-[#3b3f46] md:flex">
            <span className="-mb-[21px] border-b-2 border-[#12100e] pb-[21px] text-[#0b0c0e]">Jobs</span>
            <span>AI Match</span>
            <span>Resume</span>
            <span>Applications</span>
          </nav>
          <span className="rounded-full bg-[#0b0c0e] px-5 py-2.5 text-[13px] font-bold text-white">OPEN APP</span>
        </div>
      </div>

      <div className="mx-auto max-w-[1200px] px-5 pt-5">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          {/* ------------------------------------------------------------ paper */}
          <JobPaper>
            <DetailTabs
              items={[{ label: 'Overview', active: true }, { label: 'Company', href: '/jobs?company=Chainguard' }]}
              actions={
                <>
                  <a
                    href="https://www.chainguard.dev/careers"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[13.5px] font-semibold text-[#3b3f46] hover:underline"
                  >
                    Apply on Employer Site
                  </a>
                  <button
                    type="button"
                    className="rounded-full bg-[#12100e] px-5 py-2.5 text-[12.5px] font-extrabold uppercase tracking-[0.06em] text-white transition-colors hover:bg-[#241f1a]"
                  >
                    Apply now
                  </button>
                </>
              }
            />

            <JobDetailHeader
              title={rich.title}
              company={rich.company.name}
              postedLabel="16 minutes ago"
              facts={facts}
              sponsorship={rich.sponsorship}
              tags={['Cloud Computing', 'Cyber Security', 'Software', 'DevOps', 'Kubernetes']}
              highlights={<span className="rounded-full bg-[#f8e9e2] px-2.5 py-[5px] text-[12.5px] font-semibold text-[#4a2318]">Series C · $356M raised</span>}
              summary={
                <>
                  <b className="font-extrabold">Chainguard</b> is hiring a Senior Engineer for its Developer Platform
                  team. The role owns the internal platform — CI/CD, agentic AI infrastructure and shared build systems —
                  and exists to reduce developer toil so product teams ship safely and quickly.
                </>
              }
            />

            <div className="mx-5 border-t border-[#efe7dc] sm:mx-7" />

            <DetailSection title="Responsibilities">
              <DetailList items={SECTIONS.responsibilities} />
            </DetailSection>

            <DetailSection title="Qualification" subtitle="6 skills">
              <SkillChips
                skills={[
                  { name: 'Go', must: true },
                  { name: 'Kubernetes', must: true },
                  { name: 'CI/CD', must: true },
                  { name: 'Argo Workflows', must: false },
                  { name: 'Terraform', must: false },
                  { name: 'Context Engineering', must: false },
                ]}
              />
              <DetailList items={SECTIONS.requirements} />
            </DetailSection>

            <DetailSection title="Benefits">
              <DetailList items={SECTIONS.benefits} />
            </DetailSection>

            <div className="h-6" />
          </JobPaper>

          {/* -------------------------------------------------------------- rail */}
          <aside className="space-y-4 lg:sticky lg:top-5 lg:self-start">
            <RailCard title="Apply in one click" badge={<FreeBadge />} hint="Your saved resume is sent to the employer.">
              <button
                type="button"
                className="flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-[#12100e] text-[14px] font-bold text-white transition-colors hover:bg-[#241f1a]"
              >
                <Zap className="h-4 w-4" />
                Auto apply
              </button>
              <a
                href="https://www.chainguard.dev/careers"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 flex h-10 w-full items-center justify-center gap-1 rounded-[10px] border border-[#efe7dc] text-[13px] font-semibold text-[#3b3f46] hover:bg-[#faf7f2]"
              >
                Apply on Chainguard&apos;s site
                <ArrowUpRight className="h-3 w-3" />
              </a>
            </RailCard>

            <RailCard>
              <CompanyPanel
                name="Chainguard"
                oneLiner="Cloud-native development platform providing low-to-zero CVE container images."
                headquarters="Kirkland, Washington, USA"
                industry={['Cloud Computing', 'Cyber Security']}
                employeeRange="201-500"
                website="https://www.chainguard.dev"
                careersHref="https://www.chainguard.dev/careers"
                openRoles={14}
                jobsHref="/jobs?company=Chainguard"
              />
            </RailCard>

            <RailCard title="Sponsorship">
              <SponsorshipPanel kind="explicit" basis="jd" companyName="Chainguard" />
            </RailCard>

            <RailCard title="Similar jobs">
              <SimilarJobsPanel
                jobs={[
                  { id: 11, title: 'Staff Software Engineer, Platform', location: 'Remote · US', salary: '$190K–225K' },
                  { id: 12, title: 'Senior Backend Engineer, Registry', location: 'Seattle, WA', salary: '$165K–195K' },
                  { id: 13, title: 'Software Engineer, Supply Chain', location: 'Kirkland, WA', salary: '$150K–180K' },
                ]}
              />
            </RailCard>
          </aside>
        </div>

        {/* ------------------------------------------------- sparse-state block */}
        <section className="mt-14 border-t border-[#ece5db] pt-8 dark:border-white/10">
          <h2 className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#6f675c] dark:text-zinc-500">States</h2>

          <div className="mt-4 grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
            <RailCard title="No published pay">
              <SalarySummary salaryLabel={null} employmentLabel="Full-time" levelLabel="Senior" />
              <div className="mt-3">
                <SalaryBenchmarkNote benchmark={BENCHMARK} />
              </div>
            </RailCard>

            <div className="space-y-3">
              <p className="text-[13px] text-[#6f675c] dark:text-zinc-400">List cards, including a sparse one</p>
              <JobCardListV2>
                {CARDS.map((item, index) => (
                  <JobCardV2 key={item.id} card={item} priority={index === 0} />
                ))}
              </JobCardListV2>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-4 text-[13px] text-[#6f675c] dark:text-zinc-400">
            <Link href="/jobs" className="font-semibold text-[#12100e] hover:underline dark:text-white">
              Open the real list
            </Link>
            <span className="text-[#d8cfc2] dark:text-zinc-700">|</span>
            <Link href="/jobs/1" className="font-semibold text-[#12100e] hover:underline dark:text-white">
              Open the real detail page
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
