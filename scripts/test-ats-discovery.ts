import assert from 'node:assert/strict';
import { isTargetRegion } from '@/lib/job-region-scope';
import { checkRobots, isPathAllowed, parseRobots } from '@/lib/ats-discovery/robots';
import { apiRequestInitFor, apiUrlFor, isVendor, parseProviderPayload, summarizeBoard } from '@/lib/ats-discovery/providers';
import { detectAtsFromCareerPage, detectAtsFromUrl, isX2TargetRegion } from '@/lib/ats-discovery/career-detector';

let failures = 0;
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main(): Promise<void> {
await check('robots: default allow and longest disallow', () => {
  const policy = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/public\nCrawl-delay: 2\n');
  assert.equal(policy.crawlDelayMs, 2000);
  assert.equal(isPathAllowed('/', policy.rules), true);
  assert.equal(isPathAllowed('/private/x', policy.rules), false);
  assert.equal(isPathAllowed('/private/public/x', policy.rules), true);
});

await check('robots: wildcard and end anchor', () => {
  const policy = parseRobots('User-agent: *\nDisallow: /*.json$\n');
  assert.equal(isPathAllowed('/a.json', policy.rules), false);
  assert.equal(isPathAllowed('/a.json?x=1', policy.rules), true);
  assert.equal(isPathAllowed('/a.jsonl', policy.rules), true);
});

await check('robots: specific bot group overrides star', () => {
  const policy = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: LiorvixBot\nAllow: /\n');
  assert.equal(isPathAllowed('/v1/jobs', policy.rules), true);
});

await check('robots: empty disallow means allow', () => {
  const policy = parseRobots('User-agent: *\nDisallow:\n');
  assert.equal(isPathAllowed('/anything', policy.rules), true);
});

await check('robots: 404 means no policy', async () => {
  const result = await checkRobots('https://example.com/robots-target', {
    fetchImpl: async () => new Response('not found', { status: 404 }),
  });
  assert.equal(result.verdict, 'allow');
  assert.equal(result.httpStatus, 404);
});

await check('robots: 401 is unknown unless public-api exception', async () => {
  const strict = await checkRobots('https://api.example.com/jobs', {
    fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
  });
  assert.equal(strict.verdict, 'unknown');
  const exception = await checkRobots('https://api.example.com/jobs', {
    allowUnauthorized: true,
    fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
  });
  assert.equal(exception.verdict, 'allow');
});

await check('vendors: supports 8 JSON probe vendors', () => {
  for (const v of ['greenhouse', 'ashby', 'lever', 'workday', 'smartrecruiters', 'oracle_hcm', 'jibe', 'eightfold']) {
    assert.equal(isVendor(v), true, `expected ${v} to be valid vendor`);
  }
  assert.equal(isVendor('unknown_ats'), false);
  assert.equal(apiRequestInitFor('workday').method, 'POST');
  assert.equal(apiRequestInitFor('smartrecruiters').method, 'GET');
});

await check('greenhouse payload', () => {
  const parsed = parseProviderPayload('greenhouse', {
    jobs: [
      {
        id: 123,
        title: 'Software Engineer',
        absolute_url: 'https://boards.greenhouse.io/acme/jobs/123',
        location: { name: 'New York, NY' },
        updated_at: '2026-11-20T10:00:00-05:00',
      },
    ],
    meta: { total: 42 },
  }, 'acme');
  assert.equal(parsed.total, 42);
  assert.equal(parsed.jobs[0].title, 'Software Engineer');
  assert.equal(parsed.jobs[0].location, 'New York, NY');
});

await check('ashby payload', () => {
  const parsed = parseProviderPayload('ashby', {
    jobs: [
      {
        id: 'abc',
        title: 'Product Designer',
        jobUrl: 'https://jobs.ashbyhq.com/acme/abc',
        location: 'London, UK',
        department: 'Design',
        updatedAt: '2026-11-21T08:00:00Z',
      },
    ],
  }, 'acme');
  assert.equal(parsed.total, 1);
  assert.equal(parsed.jobs[0].location, 'London, UK');
});

await check('lever payload', () => {
  const parsed = parseProviderPayload('lever', [
    {
      id: 'lev-1',
      text: 'Data Analyst',
      hostedUrl: 'https://jobs.lever.co/acme/lev-1',
      categories: { location: 'Singapore', department: 'Data' },
      createdAt: 1760000000000,
    },
  ], 'acme');
  assert.equal(parsed.jobs[0].title, 'Data Analyst');
  assert.equal(parsed.jobs[0].location, 'Singapore');
  assert.match(parsed.jobs[0].postedAt ?? '', /^2025-/);
});

await check('workday payload & apiUrlFor', () => {
  assert.equal(apiUrlFor('workday', 'paypal.wd1/jobs'), 'https://paypal.wd1.myworkdayjobs.com/wday/cxs/paypal/jobs/jobs');
  const parsed = parseProviderPayload('workday', {
    total: 512,
    jobPostings: [
      {
        title: 'Senior Software Engineer',
        externalPath: '/job/San-Jose-CA/Senior-Software-Engineer_R01234',
        locationsText: 'San Jose, CA',
        postedOn: 'Posted Today',
        bulletFields: ['R01234'],
      },
    ],
  }, 'paypal.wd1/jobs');
  assert.equal(parsed.total, 512);
  assert.equal(parsed.jobs[0].id, 'R01234');
  assert.equal(parsed.jobs[0].url, 'https://paypal.wd1.myworkdayjobs.com/jobs/job/San-Jose-CA/Senior-Software-Engineer_R01234');
  assert.equal(parsed.jobs[0].location, 'San Jose, CA');
});

await check('smartrecruiters payload', () => {
  const parsed = parseProviderPayload('smartrecruiters', {
    totalFound: 280,
    content: [
      {
        id: '744000012345',
        name: 'Principal Engineer',
        releasedDate: '2026-12-20T10:00:00.000Z',
        location: { city: 'Berlin', region: 'BE', country: 'de' },
        department: { label: 'Engineering' },
      },
    ],
  }, 'BoschGroup');
  assert.equal(parsed.total, 280);
  assert.equal(parsed.jobs[0].title, 'Principal Engineer');
  assert.equal(parsed.jobs[0].location, 'Berlin, BE, de');
  assert.equal(parsed.jobs[0].department, 'Engineering');
  const summary = summarizeBoard('smartrecruiters', 'BoschGroup', parsed, 200, null, { regionScope: 'x2' });
  assert.equal(summary.status, 'active');
  assert.equal(summary.targetCount, 1);
});

await check('oracle_hcm payload', () => {
  const parsed = parseProviderPayload('oracle_hcm', {
    items: [
      {
        TotalJobsCount: 840,
        requisitionList: [
          {
            Id: '2026001',
            Title: 'Cloud Architect',
            PrimaryLocation: 'Tokyo, Japan',
            Organization: 'Cloud Engineering',
            PostedDate: '2026-12-18',
          },
        ],
      },
    ],
  }, 'iawmqy.fa.ocs.oraclecloud.com/CX_1');
  assert.equal(parsed.total, 840);
  assert.equal(parsed.jobs[0].title, 'Cloud Architect');
  assert.equal(parsed.jobs[0].location, 'Tokyo, Japan');
  assert.match(parsed.jobs[0].url ?? '', /iawmqy\.fa\.ocs\.oraclecloud\.com\/hcmUI\/CandidateExperience\/en\/sites\/CX_1\/job\/2026001/);
});

await check('jibe payload', () => {
  const parsed = parseProviderPayload('jibe', {
    totalCount: 315,
    jobs: [
      {
        data: {
          req_id: 'JR-551',
          title: 'Silicon Verification Engineer',
          city: 'Austin',
          state: 'TX',
          country: 'United States',
          department: 'Hardware',
          posted_date: '2026-12-19T00:00:00Z',
          meta_data: { canonical_url: 'https://careers.amd.com/careers-home/jobs/JR-551' },
        },
      },
    ],
  }, 'careers.amd.com');
  assert.equal(parsed.total, 315);
  assert.equal(parsed.jobs[0].id, 'JR-551');
  assert.equal(parsed.jobs[0].location, 'Austin, TX, United States');
});

await check('eightfold payload', () => {
  const parsed = parseProviderPayload('eightfold', {
    data: {
      count: 620,
      positions: [
        {
          id: 9911,
          name: 'ML Systems Engineer',
          locations: ['Seoul, South Korea'],
          department: 'AI Research',
          canonicalPositionUrl: 'https://careers.qualcomm.com/careers/job/9911',
          postedTs: 1766000000,
        },
      ],
    },
  }, 'careers.qualcomm.com|qualcomm.com');
  assert.equal(parsed.total, 620);
  assert.equal(parsed.jobs[0].title, 'ML Systems Engineer');
  assert.equal(parsed.jobs[0].location, 'Seoul, South Korea');
});

await check('career-detector: 11 ATS URL classification accuracy (100%)', () => {
  const cases: Array<[string, string, string]> = [
    ['https://boards.greenhouse.io/stripe/jobs/123', 'greenhouse', 'stripe'],
    ['https://job-boards.greenhouse.io/embed/job_board?for=datadog', 'greenhouse', 'datadog'],
    ['https://jobs.lever.co/palantir/abc-123', 'lever', 'palantir'],
    ['https://jobs.eu.lever.co/n26', 'lever', 'n26'],
    ['https://jobs.ashbyhq.com/openai/xyz', 'ashby', 'openai'],
    ['https://paypal.wd1.myworkdayjobs.com/en-US/jobs/login', 'workday', 'paypal.wd1/jobs'],
    ['https://asml.wd3.myworkdayjobs.com/asmlext1/job/Veldhoven/Engineer_R1', 'workday', 'asml.wd3/asmlext1'],
    ['https://jobs.smartrecruiters.com/Visa/74400001234', 'smartrecruiters', 'Visa'],
    ['https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/jobsearch/requisitions', 'oracle_hcm', 'eeho/jobsearch'],
    ['https://nvidia.eightfold.ai/careers?domain=nvidia.com', 'eightfold', 'nvidia'],
    ['https://careers-regeneron.icims.com/jobs/search?ss=1', 'icims', 'careers-regeneron'],
    ['https://oracle.taleo.net/careersection/2/jobsearch.ftl', 'taleo', 'oracle/2'],
    ['https://amd.jibeapply.com/jobs', 'jibe', 'amd'],
    ['https://acme.phenompeople.com/us/en/search-results', 'phenom', 'acme'],
  ];
  for (const [url, expectedVendor, expectedToken] of cases) {
    const res = detectAtsFromUrl(url);
    assert.ok(res, `expected match for ${url}`);
    assert.equal(res.vendor, expectedVendor, `vendor mismatch for ${url}`);
    assert.equal(res.token, expectedToken, `token mismatch for ${url}`);
  }
});

await check('career-detector: HTML links, scripts & custom-domain Phenom/Eightfold/Jibe', () => {
  const wdHtml = `<html><body><a href="https://autodesk.wd1.myworkdayjobs.com/en-US/Ext">View Jobs</a></body></html>`;
  const wd = detectAtsFromCareerPage('https://www.autodesk.com/careers', wdHtml);
  assert.equal(wd[0]?.vendor, 'workday');
  assert.equal(wd[0]?.apiUrl, 'https://autodesk.wd1.myworkdayjobs.com/wday/cxs/autodesk/Ext/jobs');

  const phenomHtml = `<html><script>window.phApp = { ddo: { eagerLoadRefineSearch: {} } };</script></html>`;
  const ph = detectAtsFromCareerPage('https://careers.cisco.com/global/en/home', phenomHtml);
  assert.equal(ph[0]?.vendor, 'phenom');
  assert.equal(ph[0]?.sourceUrl, 'https://careers.cisco.com/global/en/search-results');

  const efHtml = `<html><script>fetch("/api/pcsx/search?domain=qualcomm.com")</script></html>`;
  const ef = detectAtsFromCareerPage('https://careers.qualcomm.com/careers', efHtml);
  assert.equal(ef[0]?.vendor, 'eightfold');

  const jibeHtml = `<html><script src="https://cdn.jibecdn.com/app.js"></script></html>`;
  const jb = detectAtsFromCareerPage('https://careers.amd.com/careers-home/', jibeHtml);
  assert.equal(jb[0]?.vendor, 'jibe');
});

await check('region scope: legacy vs X2 D9 (NA + EU + AU + JP/KR/SG)', () => {
  // Legacy scope preserved
  assert.equal(isTargetRegion('New York, NY'), true);
  assert.equal(isTargetRegion('London, UK'), true);
  assert.equal(isTargetRegion('Singapore'), true);
  assert.equal(isTargetRegion('Berlin, Germany'), false);
  assert.equal(isTargetRegion('Remote - US'), true);

  // X2 D9 target scope: NA + EU + AU + JP/KR/SG
  assert.equal(isX2TargetRegion('Berlin, Germany'), true);
  assert.equal(isX2TargetRegion('Amsterdam, Netherlands'), true);
  assert.equal(isX2TargetRegion('Paris, France'), true);
  assert.equal(isX2TargetRegion('Zurich, Switzerland'), true);
  assert.equal(isX2TargetRegion('Tokyo, Japan'), true);
  assert.equal(isX2TargetRegion('Seoul, South Korea'), true);
  assert.equal(isX2TargetRegion('Sydney, Australia'), true);
  assert.equal(isX2TargetRegion('Toronto, ON'), true);
  assert.equal(isX2TargetRegion('Shanghai, China'), false);
  assert.equal(isX2TargetRegion('Bengaluru, India'), false);
});

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log(`all ${passed} ats-discovery tests passed`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exit(1);
});
