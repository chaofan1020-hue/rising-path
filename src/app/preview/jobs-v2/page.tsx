'use client';

/**
 * Visual review page for the job catalogue — NOT part of the product.
 *
 * `/jobs` sits behind AuthGuard, so this renders the same browse shell against
 * fixtures. It also mirrors the real page's URL contract (see job-filter-url):
 * filters written here land in the address bar, and a reload keeps them, which
 * is the only way to check that behaviour without a session.
 */

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';

import { JobCardListV2, JobCardV2, JobCardSkeletonV2 } from '@/components/job-card-v2';
import {
  ActiveFilterChips,
  BrowseRail,
  FilterSelect,
  JobsSearchInput,
  ResultsCount,
  type BrowseGroup,
} from '@/components/jobs-v2/jobs-browse';
import { buildJobCardV2, type JobCardV2Model } from '@/lib/job-card-v2';
import { browseSearchMatches, browseStateToFilters, buildBrowseUrl, readBrowseState } from '@/lib/job-filter-url';

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const RAIL_GROUPS: BrowseGroup[] = [
  {
    key: 'direction',
    label: 'Direction',
    items: [
      { key: 'all', label: 'All directions' },
      { key: 'swe', label: 'Software Engineering' },
      { key: 'data', label: 'Data & AI' },
      { key: 'infra', label: 'Infrastructure & Security' },
      { key: 'product', label: 'Product & Design' },
      { key: 'finance', label: 'Finance & Consulting' },
      { key: 'marketing', label: 'Marketing & Growth' },
    ],
  },
  {
    key: 'region',
    label: 'Region',
    items: [
      { key: 'US', label: 'United States' },
      { key: 'GB', label: 'United Kingdom' },
      { key: 'CA', label: 'Canada' },
      { key: 'AU', label: 'Australia' },
      { key: 'SG', label: 'Singapore' },
      { key: 'HK', label: 'Hong Kong' },
    ],
  },
];

const KIND_OPTIONS = [
  { value: '社招', label: 'Full-time', count: 324194 },
  { value: '实习', label: 'Internship', count: 13359 },
  { value: '校招', label: 'New grad', count: 11235 },
  { value: '兼职', label: 'Part-time', count: 10265 },
  { value: '合同', label: 'Contract', count: 10796 },
];

const SPONSOR_OPTIONS = [
  { value: 'yes', label: 'Sponsors', count: 4869 },
  { value: 'no', label: 'No sponsor', count: 36075 },
  { value: 'unknown', label: 'Not stated', count: 476422 },
];

type Fixture = { card: JobCardV2Model; kind: string; country: string; sponsorship: string };

function card(input: Parameters<typeof buildJobCardV2>[0]): JobCardV2Model {
  return buildJobCardV2(input);
}

const JOBS: Fixture[] = [
  {
    kind: '社招',
    country: 'US',
    sponsorship: 'yes',
    card: card({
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
      company_meta: {
        name: 'Chainguard',
        short_desc: 'Cloud-native development platform providing low-to-zero CVE container images.',
        industry: 'Cloud Computing, Cyber Security, Software',
        headquarters: 'Kirkland, Washington, USA',
        employee_range: '201-500',
      },
    }),
  },
  {
    kind: '社招',
    country: 'US',
    sponsorship: 'unknown',
    card: card({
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
      company_meta: {
        name: 'Monte Carlo',
        short_desc: 'Data and AI observability platform that detects and resolves data quality issues.',
        industry: 'Artificial Intelligence (AI), Enterprise Software',
        headquarters: 'San Francisco, CA',
        employee_range: '51-200',
        funding_stage: 'Late Stage',
      },
    }),
  },
  {
    kind: '社招',
    country: 'US',
    sponsorship: 'no',
    card: card({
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
  },
  {
    kind: '实习',
    country: 'US',
    sponsorship: 'unknown',
    card: card({
      id: 4,
      title: 'Data Analyst Intern, Growth',
      company: 'Northwind Health',
      region: 'United States',
      workplace_type: 'Onsite',
      sponsorship: 'unknown',
      employment_type: 'Internship',
      posted_at: iso(180),
      job_url: 'https://example.com/careers',
      company_meta: { name: 'Northwind Health' },
    }),
  },
  {
    kind: '社招',
    country: 'US',
    sponsorship: 'yes',
    card: card({
      id: 5,
      title: 'Machine Learning Engineer, Ranking',
      company: 'Spotify',
      region: 'New York, NY',
      workplace_type: 'Hybrid',
      sponsorship: 'likely',
      employment_type: 'Full-time',
      experience_min_years: 3,
      salary_range: 'USD $168,000 - $210,000 per year',
      posted_at: iso(240),
      job_url: 'https://www.lifeatspotify.com',
      company_meta: {
        name: 'Spotify',
        short_desc: 'Audio streaming platform with a catalogue of music, podcasts and audiobooks.',
        industry: 'Music, Streaming',
        headquarters: 'Stockholm, Sweden',
        employee_range: '10001+',
        funding_stage: 'Public',
      },
    }),
  },
];

export default function PreviewJobsV2() {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [country, setCountry] = useState('');
  const [sponsor, setSponsor] = useState('');
  const [urlReady, setUrlReady] = useState(false);
  const [search, setSearch] = useState('');

  // Same seed-then-write pattern as the real page, so this preview exercises the
  // exact ordering that can blank a shared link if it is wrong.
  useEffect(() => {
    const seeded = readBrowseState(window.location.search);
    if (seeded.q) setQ(seeded.q);
    if (seeded.kinds.length > 0) setKind(seeded.kinds[0]);
    if (seeded.sponsors.length > 0) setSponsor(seeded.sponsors[0]);
    if (seeded.countries.length > 0) setCountry(seeded.countries[0]);
    setSearch(window.location.search);
    setUrlReady(true);
  }, []);

  useEffect(() => {
    if (!urlReady) return;
    const filters = browseStateToFilters({
      q,
      functions: [],
      kinds: kind ? [kind] : [],
      sponsors: sponsor ? [sponsor] : [],
      countries: country ? [country] : [],
      continents: [],
      page: 0,
    });
    if (browseSearchMatches(window.location.search, filters)) {
      setSearch(window.location.search);
      return;
    }
    const next = buildBrowseUrl(window.location.pathname, filters, window.location.search);
    window.history.replaceState(null, '', next);
    setSearch(next.slice(window.location.pathname.length));
  }, [urlReady, q, kind, country, sponsor]);

  const visible = useMemo(
    () =>
      JOBS.filter((job) => {
        if (kind && job.kind !== kind) return false;
        if (country && job.country !== country) return false;
        if (sponsor && job.sponsorship !== sponsor) return false;
        if (q.trim()) {
          const needle = q.trim().toLowerCase();
          if (!job.card.title.toLowerCase().includes(needle) && !job.card.company.name.toLowerCase().includes(needle)) return false;
        }
        return true;
      }).map((job) => job.card),
    [q, kind, country, sponsor],
  );

  const activeChips = [
    q ? { id: 'q', label: `“${q}”`, onRemove: () => setQ('') } : null,
    kind ? { id: 'kind', label: KIND_OPTIONS.find((option) => option.value === kind)?.label ?? kind, onRemove: () => setKind('') } : null,
    country ? { id: 'country', label: RAIL_GROUPS[1].items.find((item) => item.key === country)?.label ?? country, onRemove: () => setCountry('') } : null,
    sponsor ? { id: 'sponsor', label: SPONSOR_OPTIONS.find((option) => option.value === sponsor)?.label ?? sponsor, onRemove: () => setSponsor('') } : null,
  ].filter((chip): chip is { id: string; label: string; onRemove: () => void } => chip !== null);

  return (
    <main className="min-h-screen bg-[#faf7f2] pb-24 text-[#12100e] dark:bg-zinc-950 dark:text-white">
      <div className="border-b border-[#ece5db] bg-white dark:border-white/10 dark:bg-zinc-950">
        <div className="mx-auto flex h-[66px] max-w-[1200px] items-center justify-between px-5">
          <div className="flex items-center gap-2.5">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-[#12100e] text-[11px] font-black text-white">L</span>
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

      <div className="mx-auto max-w-[1200px] px-5 pt-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[26px] font-extrabold tracking-[-0.025em]">Browse jobs</h1>
            <p className="mt-1 text-[13.5px] text-[#6f675c] dark:text-zinc-400">
              517,366 openings · refreshed hourly · sponsor signals included
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/* Preview-only: shows the state that a copied link would carry. */}
            <code
              data-testid="preview-url"
              className="max-w-[420px] truncate rounded-full border border-dashed border-[#d6c9b6] bg-white/70 px-3 py-1.5 text-[11px] text-[#6f675c]"
            >
              {search || '/preview/jobs-v2'}
            </code>
            <Link
              href="/ai-match"
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[#e6ddcf] bg-white px-4 text-[13px] font-semibold text-[#3b3f46] hover:border-[#d6c9b6] dark:border-white/15 dark:bg-white/[0.04] dark:text-zinc-200"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#c46a4a]" />
              Match me with AI
            </Link>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-[248px_minmax(0,1fr)] lg:items-start">
          <aside className="hidden lg:sticky lg:top-5 lg:block">
            <BrowseRail
              railTitle="All jobs"
              railSubtitle="Browse by category"
              groups={RAIL_GROUPS}
              activeKey={country || 'all'}
              onSelect={(groupKey, itemKey) => {
                if (groupKey === 'region') setCountry(itemKey === 'all' ? '' : itemKey);
              }}
              footer={
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#a39b8f]">Sponsorship</p>
                  <p className="text-[12.5px] leading-relaxed text-[#6f675c]">
                    Every card states whether the employer sponsors visas, and on what basis.
                  </p>
                </div>
              }
            />
          </aside>

          <div className="min-w-0">
            {/* filter bar */}
            <div className="rounded-[18px] border border-[#efe7dc] bg-white p-3 shadow-[0_1px_2px_rgba(36,26,16,0.04)] dark:border-white/10 dark:bg-white/[0.04]">
              <div className="flex flex-wrap items-center gap-2">
                <JobsSearchInput value={q} onChange={setQ} placeholder="Search title, company or skill" />
                <FilterSelect
                  label="Region"
                  value={country}
                  options={RAIL_GROUPS[1].items.map((item) => ({ value: item.key, label: item.label }))}
                  onChange={setCountry}
                  anyLabel="Any region"
                />
                <FilterSelect
                  label="Job type"
                  value={kind}
                  options={KIND_OPTIONS}
                  onChange={setKind}
                  anyLabel="Any type"
                  width="w-[150px]"
                />
                <FilterSelect
                  label="Sponsorship"
                  value={sponsor}
                  options={SPONSOR_OPTIONS}
                  onChange={setSponsor}
                  anyLabel="Any"
                  width="w-[146px]"
                />
              </div>

              {(activeChips.length > 0 || true) && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#f4eee5] pt-3 dark:border-white/10">
                  <ActiveFilterChips filters={activeChips} onClearAll={() => { setQ(''); setKind(''); setCountry(''); setSponsor(''); }} />
                </div>
              )}
            </div>

            <div className="mt-4">
              <ResultsCount count={visible.length} noun="jobs" />
              {visible.length > 0 ? (
                <JobCardListV2>
                  {visible.map((job, index) => (
                    <JobCardV2 key={job.id} card={job} priority={index === 0} />
                  ))}
                </JobCardListV2>
              ) : (
                <div className="rounded-[18px] border border-dashed border-[#e0d6c6] bg-white/60 px-5 py-10 text-center">
                  <p className="text-[14px] font-bold">No jobs match these filters</p>
                  <p className="mt-1 text-[12.5px] text-[#6f675c]">
                    {/* Mirrors the product empty state: name the conditions that can be dropped. */}
                    Try relaxing one of these:
                  </p>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
                    {activeChips.slice(0, 3).map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={chip.onRemove}
                        className="rounded text-[12.5px] font-semibold text-[#a9633f] underline decoration-[#d6c9b6] underline-offset-4 hover:text-[#12100e]"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* loading state */}
            <div className="mt-10 border-t border-[#ece5db] pt-6 dark:border-white/10">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#a39b8f]">Loading</p>
              <JobCardListV2>
                <JobCardSkeletonV2 />
                <JobCardSkeletonV2 />
              </JobCardListV2>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
