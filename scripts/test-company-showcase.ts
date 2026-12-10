import assert from 'node:assert/strict';
import {
  buildCompanyShowcaseProfile,
  extractJdAboutFallback,
  toSafeHttpUrl,
} from '../src/lib/company-showcase';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
}

test('full 0183 company row produces ordered provenance sources and active_jobs', () => {
  const result = buildCompanyShowcaseProfile({
    companyRow: {
      name: 'NVIDIA',
      domain: 'nvidia.com',
      description: 'NVIDIA Corporation develops GPUs and accelerated computing platforms. It powers AI data centers worldwide.',
      industry: 'Semiconductors, Artificial Intelligence',
      size_band: '10,000+',
      hq_country: 'United States',
      website: 'https://www.nvidia.com/',
      listed_status: 'public',
      ticker: 'NVDA',
      exchange: 'NASDAQ',
      employees: 29600,
      profile_status: 'ok',
      profile_source_url: 'https://en.wikipedia.org/wiki/Nvidia',
      enrichment_source: 'sec_edgar',
      enriched_at: '2026-12-10T00:00:00Z',
      wikidata_qid: 'Q182477',
      sec_cik: '0001045810',
      profile_fields: {
        description: { source_kind: 'wikipedia', source_url: 'https://en.wikipedia.org/wiki/Nvidia', fetched_at: '2026-12-10' },
        industry: { source_kind: 'sec_edgar', source_url: 'https://data.sec.gov/submissions/CIK0001045810.json', fetched_at: '2026-12-10' },
        website: { source_kind: 'wikidata', source_url: 'https://www.wikidata.org/wiki/Q182477', fetched_at: '2026-12-10' },
      },
    },
    activeJobs: 48,
  });

  assert.ok(result);
  assert.equal(result.listed_status, 'public');
  assert.equal(result.ticker, 'NVDA');
  assert.equal(result.exchange, 'NASDAQ');
  assert.equal(result.employees, 29600);
  assert.equal(result.active_jobs, 48);
  assert.equal(result.website, 'https://www.nvidia.com/');
  assert.deepEqual(
    result.sources.map((s) => s.kind),
    ['sec_edgar', 'wikidata', 'wikipedia'],
  );
  assert.equal(result.sources[0]?.label, 'SEC EDGAR');
});

test('unknown listed_status never gets promoted to private', () => {
  const result = buildCompanyShowcaseProfile({
    companyRow: {
      name: 'Stealth Co',
      description: 'Builds specialized developer tooling for distributed telemetry pipelines across cloud regions.',
      listed_status: 'unknown',
    },
    activeJobs: 0,
  });
  assert.ok(result);
  assert.equal(result.listed_status, 'unknown');
  assert.equal(result.active_jobs, null);
});

test('missing companies row falls back to company_config, jdAbout, and active_jobs', () => {
  const jdAbout = extractJdAboutFallback({
    sections: {
      about: [
        'Airwallex builds global financial infrastructure helping businesses operate across borders with multi-currency accounts and treasury APIs.',
      ],
    },
  });
  assert.ok(jdAbout);

  const result = buildCompanyShowcaseProfile({
    companyRow: null,
    companyInfo: {
      company_name: 'Airwallex',
      industry: 'FinTech',
      headquarters: 'Singapore',
      careers_page: 'https://www.airwallex.com/careers',
    },
    activeJobs: 42,
    jdAbout,
  });

  assert.ok(result);
  assert.equal(result.name, 'Airwallex');
  assert.equal(result.industry, 'FinTech');
  assert.equal(result.hq_country, 'Singapore');
  assert.equal(result.website, 'https://www.airwallex.com/careers');
  assert.equal(result.active_jobs, 42);
  assert.equal(result.description, jdAbout);
  assert.equal(result.listed_status, 'unknown');
});

test('unsafe URLs in profile_fields, profile_source_url, and website are stripped', () => {
  assert.equal(toSafeHttpUrl('javascript:alert(1)'), null);
  assert.equal(toSafeHttpUrl('data:text/html,hi'), null);
  assert.equal(toSafeHttpUrl('/relative/path'), null);

  const result = buildCompanyShowcaseProfile({
    companyRow: {
      name: 'Safe Co',
      description: 'Safe Co develops resilient verification software for financial compliance teams worldwide.',
      website: 'javascript:alert(1)',
      profile_source_url: 'data:text/plain,bad',
      enrichment_source: 'wikipedia',
      profile_fields: {
        description: { source_kind: 'wikipedia', source_url: 'javascript:void(0)' },
      },
    },
  });

  assert.ok(result);
  assert.equal(result.website, null);
  assert.equal(result.profile_source_url, null);
  assert.equal(result.sources[0]?.kind, 'wikipedia');
  assert.equal(result.sources[0]?.url, null);
});

test('returns null when every displayable company field is empty', () => {
  const result = buildCompanyShowcaseProfile({
    companyRow: { name: 'Empty Co', listed_status: 'unknown', website: 'javascript:bad' },
    companyInfo: null,
    activeJobs: 0,
    jdAbout: 'Too short',
  });
  assert.equal(result, null);
});

console.log(`company-showcase: ${passed} checks passed`);
