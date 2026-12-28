/**
 * Stage U8-5 regression test suite:
 *  - Bucket 1: Multi-country / multi-currency JD extraction & semicolon multi-band selection
 *  - Bucket 2: Bare `$`/`¥` country disambiguation, ` / month` slash-space period fix, display unification
 *  - Bucket 3: Stipend annual floor rejection + non-local currency list-hide / detail-reference policy
 *  - Bucket 4: Region -> country_code inference (Canada/CA, Germany/DE, UK postcodes, WA US vs AU)
 *  - Bucket 5: Truncated / 10x asymmetric floor rejection
 */
import assert from 'node:assert/strict';

import {
  inferCountryCodeFromLocation,
  isCurrencyCompatibleWithCountry,
  resolveCurrencyForCountry,
} from '@/lib/salary-currency';
import { parseSalaryRange, parseSalaryRangeDetailed } from '@/lib/salary-parse';
import { extractSalaryFromDescription } from '@/lib/job-text-extractor';
import { deriveJobFields } from '@/lib/job-derived-fields';
import { buildJobCardV2, readSalaryView } from '@/lib/job-card-v2';
import { buildCompensationIntelligence } from '@/lib/job-detail-intelligence';
import { computeSalaryPercentiles } from '@/lib/salary-benchmark';
import { normalizeFeedItem } from '@/lib/jobs-feed';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  void name;
}

// --- Bucket 1: Real multi-country JD samples from production ----------------
check('Google #1045227: US job picks US USD over earlier Ireland EUR', () => {
  const googleJd = `
The Go-to-Market Operations (GtM) team ensures Google's Ads business runs smoothly.
Individual pay is determined by factors including job-related skills, experience, and relevant education or training.

Ireland: €94000 - €96000 (EUR) + 15% bonus target + equity + benefits
US: $124000 - $177000 (USD) + 15% bonus target + equity + benefits

Learn more about benefits at Google.
`;
  const us = extractSalaryFromDescription(googleJd, {
    countryCode: 'US',
    region: 'New York, NY, USA; Dublin, Ireland',
  });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.equal(us.parsed.min, 124000);
  assert.equal(us.parsed.max, 177000);

  // Same JD viewed for an Ireland row picks EUR!
  const ie = extractSalaryFromDescription(googleJd, {
    countryCode: 'IE',
    region: 'Dublin, Ireland',
  });
  assert.ok(ie);
  assert.equal(ie.parsed.currency, 'EUR');
  assert.equal(ie.parsed.min, 94000);
  assert.equal(ie.parsed.max, 96000);
});

check('Black Forest Labs #1047213: US SF job picks SF USD over earlier EU EUR', () => {
  const bflJd = `
This role is based in Freiburg or San Francisco.
Base Annual Salary:
EU €240,000 + Equity
SF $275,000–$345,000 + Equity
`;
  const us = extractSalaryFromDescription(bflJd, { countryCode: 'US', region: 'San Francisco (United States)' });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.equal(us.parsed.min, 275000);
  assert.equal(us.parsed.max, 345000);

  const de = extractSalaryFromDescription(bflJd, { countryCode: 'DE', region: 'Freiburg, Germany' });
  assert.ok(de);
  assert.equal(de.parsed.currency, 'EUR');
  assert.equal(de.parsed.min, 240000);
});

check('Salesforce #139318: San Francisco US picks US USD over earlier Ontario CAD', () => {
  const sfJd = `
For Ontario-based roles, the base salary hiring range for this position is CAD 54,800 to CAD 104,800 annually.
In the United States, compensation offered will be determined by factors such as location.
The typical base salary range for this position is $62,250 - $103,750 annually.
In California and New York, the base pay range for this role in those locations is $68,150 - $114,100 per year.
`;
  const us = extractSalaryFromDescription(sfJd, { countryCode: 'US', region: 'California - San Francisco, United States' });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.ok(!us.rawText.startsWith('s '), `must not eat trailing "s " from "is $...": ${us.rawText}`);
  assert.ok(us.parsed.min === 62250 || us.parsed.min === 68150);
});

check('GE Vernova #986401: US NC picks US USD over earlier CAD', () => {
  const geJd = `
For Canadian applicants, the salary range is between $126,000 and $176,000 CAD.
For candidates applying to a U.S. based position, the pay range for this position is between $111,200.00 and $213,200.00.
`;
  const us = extractSalaryFromDescription(geJd, { countryCode: 'US', region: 'Wilmington NC, United States' });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.equal(us.parsed.min, 111200);
  assert.equal(us.parsed.max, 213200);
});

check('Binance US #599305: US job picks USD over earlier CAD in same sentence', () => {
  const binanceJd = `
Salary:
The starting pay range for this role is between CAD$125,000 - CAD$140,000 per year for all Canadian remote locations and between USD$140,000 - USD$165,000 per year for all U.S. remote locations.
`;
  const us = extractSalaryFromDescription(binanceJd, { countryCode: 'US', region: 'U.S., United States' });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.equal(us.parsed.min, 140000);
  assert.equal(us.parsed.max, 165000);

  const ca = extractSalaryFromDescription(binanceJd, { countryCode: 'CA', region: 'Remote, Canada' });
  assert.ok(ca);
  assert.equal(ca.parsed.currency, 'CAD');
  assert.equal(ca.parsed.min, 125000);
  assert.equal(ca.parsed.max, 140000);
});

check('Brex #21887: mixed-currency range splits CAD vs USD honestly', () => {
  const brexJd = `
Compensation
The expected salary range for this role is $240,000 CAD - $300,000 USD.
`;
  const us = extractSalaryFromDescription(brexJd, { countryCode: 'US', region: 'New York, United States' });
  assert.ok(us);
  assert.equal(us.parsed.currency, 'USD');
  assert.equal(us.parsed.min, 300000);

  const ca = extractSalaryFromDescription(brexJd, { countryCode: 'CA', region: 'Toronto, Canada' });
  assert.ok(ca);
  assert.equal(ca.parsed.currency, 'CAD');
  assert.equal(ca.parsed.min, 240000);
});

check('Semicolon multi-band picks country-matching currency band', () => {
  // Bristol Myers Squibb US
  const bmsUs = parseSalaryRange('€135,260 - €163,904; $193,150 - $234,057', { countryCode: 'US' });
  assert.equal(bmsUs?.currency, 'USD');
  assert.equal(bmsUs?.min, 193150);
  assert.equal(bmsUs?.max, 234057);

  // S&P Global GB
  const spGb = parseSalaryRange('$104,435 to $182,604; £60,075 - £115,529.25', { countryCode: 'GB' });
  assert.equal(spGb?.currency, 'GBP');
  assert.equal(spGb?.min, 60075);
  assert.equal(spGb?.max, 115529.25);

  // HPE CA
  const hpeCa = parseSalaryRange('USD 124,000 - 236,000; CAD 118,500 - 168,500', { countryCode: 'CA' });
  assert.equal(hpeCa?.currency, 'CAD');
  assert.equal(hpeCa?.min, 118500);
  assert.equal(hpeCa?.max, 168500);

  // GSK BE
  const gskBe = parseSalaryRange('$231,000 to $385,000; EUR 138,000 to EUR 230,000', { countryCode: 'BE' });
  assert.equal(gskBe?.currency, 'EUR');
  assert.equal(gskBe?.min, 138000);
  assert.equal(gskBe?.max, 230000);
});

// --- Bucket 2: Bare $/¥ disambiguation & slash-space period bug fix ---------
check('Slash-space period fix: EUR / month, CAD / hour, EUR / year', () => {
  const nlMo = parseSalaryRange('EUR 2,500 - 2,568 / month', { countryCode: 'NL' });
  assert.ok(nlMo);
  assert.equal(nlMo.period, 'month');
  assert.equal(nlMo.periodGuessed, false);
  assert.equal(nlMo.annualMin, 2500 * 12);
  assert.equal(nlMo.annualMax, 2568 * 12);

  const caHr = parseSalaryRange('CAD 21 - 23 / hour', { countryCode: 'CA' });
  assert.ok(caHr);
  assert.equal(caHr.period, 'hour');
  assert.equal(caHr.annualMin, 21 * 2080);

  const deYr = parseSalaryRange('EUR 55,000 - 69,000 / year', { countryCode: 'DE' });
  assert.ok(deYr);
  assert.equal(deYr.period, 'year');
  assert.equal(deYr.annualMin, 55000);
});

check('Bare $ and bare ¥ disambiguate cleanly via countryCode', () => {
  const ca = parseSalaryRange('$105,000 - $155,000', { countryCode: 'CA' });
  assert.equal(ca?.currency, 'CAD');
  assert.equal(ca?.currencyInferred, true);

  const au = parseSalaryRange('$149,000', { countryCode: 'AU' });
  assert.equal(au?.currency, 'AUD');
  assert.equal(au?.currencyInferred, true);

  const sg = parseSalaryRange('$8,000 - $10,000 per month', { countryCode: 'SG' });
  assert.equal(sg?.currency, 'SGD');
  assert.equal(sg?.currencyInferred, true);

  const jp = parseSalaryRange('¥5,000,000 - ¥8,000,000', { countryCode: 'JP' });
  assert.equal(jp?.currency, 'JPY');
  assert.equal(jp?.currencyInferred, true);

  const tw = parseSalaryRange('TWD NT$1,112,860.00/Yr. - TWD NT$1,589,800.00/Yr.', { countryCode: 'TW' });
  assert.equal(tw?.currency, 'TWD');
  assert.equal(tw?.currencyInferred, undefined);

  // Explicit CAD with space before $ (`CAD $90,000.00 - $115,000.00`) must stay CAD, not bare $ -> USD!
  const medme = extractSalaryFromDescription(
    'Compensation\nThe salary range for this role is CAD $90,000.00 - $115,000.00 annually.',
    { countryCode: 'US', region: 'Remote, Delaware, United States' },
  );
  assert.equal(medme?.parsed.currency, 'CAD');

  // HK bare $ must NOT be coerced to HKD (Point72 HK $120K-$180K is USD, not HKD $15K USD!)
  const hkBare = parseSalaryRange('$120,000-$180,000', { countryCode: 'HK' });
  assert.equal(hkBare?.currency, 'USD');
  assert.equal(hkBare?.currencyInferred, undefined);

  // Explicit USD on a CA row is NOT silently overridden to CAD!
  const explicitUsdInCa = resolveCurrencyForCountry('USD', '$101,250.00 USD', 'CA');
  assert.equal(explicitUsdInCa.currency, 'USD');
  assert.equal(explicitUsdInCa.inferred, false);
});

check('deriveJobFields uses region/country_code for bare $ disambiguation', () => {
  const derivedCa = deriveJobFields({
    title: 'Software Engineer',
    salary_range: '$100,000 - $135,000',
    region: 'Toronto, ON, Canada',
  });
  assert.equal(derivedCa.salary_currency, 'CAD');
  assert.equal(derivedCa.salary_currency_inferred, true);
});

// --- Bucket 3: Stipends rejected + non-local currency list-hide / detail-ref
check('Stipends and corrupt yearly ATS entries rejected; real monthly intern pay preserved', () => {
  assert.equal(parseSalaryRange('€1,000 annually'), null);
  assert.equal(parseSalaryRange('USD 2,000 per year'), null);
  assert.equal(parseSalaryRange('min: 20; max: 30; currency: USD; interval: per-year-salary'), null);
  assert.equal(parseSalaryRange('$1,000 to $2,000'), null);
  // Real Microsoft monthly intern pay without "/month" still survives
  const msIntern = parseSalaryRange('USD $5,690 - $11,210', { countryCode: 'US' });
  assert.ok(msIntern);
  assert.equal(msIntern.min, 5690);
});

check('Bucket 3 display policy: list card hides foreign currency, detail keeps it with reference flag', () => {
  const card = buildJobCardV2({
    id: 999,
    title: 'Director, Commercial Ops',
    company: 'AbbVie',
    region: 'London, England, United Kingdom',
    country_code: 'GB',
    salary_range: 'USD 124500 - USD 236500 - yearly',
  });
  assert.equal(card.salary, null, 'List card must hide foreign-currency USD on a GB job');

  // Local GBP shows normally on GB card
  const gbCard = buildJobCardV2({
    id: 1000,
    title: 'Software Engineer',
    company: 'Monzo',
    region: 'London, United Kingdom',
    country_code: 'GB',
    salary_range: '£80,000 - £100,000',
  });
  assert.equal(gbCard.salary?.currency, 'GBP');
  assert.equal(gbCard.salary?.min, 80000);

  // Canadian bare $ card shows CAD, NOT USD!
  const caCard = buildJobCardV2({
    id: 1001,
    title: 'Analyst',
    company: 'TD Bank',
    region: 'Toronto, Canada',
    country_code: 'CA',
    salary_range: '$105,000 - $155,000',
  });
  assert.equal(caCard.salary?.currency, 'CAD');
  assert.equal(caCard.salary?.min, 105000);

  // Detail intelligence keeps published foreign currency with explicit reference flag
  // and suppresses P50 comparison & visa threshold check!
  const comp = buildCompensationIntelligence({
    salary_range: 'USD 124500 - USD 236500 - yearly',
    country_code: 'GB',
    direction: 'Software Engineering',
    salaryBenchmark: {
      sampleSize: 40,
      currency: 'GBP',
      p25: 65000,
      p50: 85000,
      p75: 110000,
      scope: 'country',
      band: 'mid',
      countryCode: 'GB',
    },
  });
  assert.ok(comp.published);
  assert.equal(comp.published.currency, 'USD');
  assert.equal(comp.published.isNonLocalCurrency, true);
  assert.equal(comp.published.expectedLocalCurrency, 'GBP');
  assert.equal(comp.comparison, null);
  assert.equal(comp.visaSalaryCheck, null);

  // Benchmark calculation excludes foreign-currency samples for a country
  const bench = computeSalaryPercentiles(
    [
      { salary_range: 'USD 120,000 - 150,000' },
      { salary_range: 'USD 130,000 - 160,000' },
      { salary_range: 'USD 140,000 - 170,000' },
    ],
    'AbbVie',
    'GB',
  );
  assert.equal(bench, null, 'Foreign USD samples must never build a GB benchmark');
});

// --- Bucket 4 & Ingest Rescue -----------------------------------------------
check('inferCountryCodeFromLocation handles CA/DE/NL/GB postcodes cleanly', () => {
  assert.equal(inferCountryCodeFromLocation('Moberly Lake, British Columbia, Canada, CA'), 'CA');
  assert.equal(inferCountryCodeFromLocation('Goodwood, ON,CA; Montreal, QC,CA'), 'CA');
  assert.equal(inferCountryCodeFromLocation('Tutbury, GB, DE13 9LY'), 'GB');
  assert.equal(inferCountryCodeFromLocation('Carlisle, GB, CA3 0HA'), 'GB');
  assert.equal(inferCountryCodeFromLocation('New York, NY, USA; Dublin, Ireland'), 'US');
  assert.equal(inferCountryCodeFromLocation('Bingen, WA'), 'US');
  assert.equal(isCurrencyCompatibleWithCountry('EUR', 'US'), false);
  assert.equal(isCurrencyCompatibleWithCountry('USD', 'US'), true);
  assert.equal(isCurrencyCompatibleWithCountry('EUR', 'PL'), true);
  assert.equal(isCurrencyCompatibleWithCountry('PLN', 'PL'), true);
});

check('normalizeFeedItem rescues Google US job when upstream sent Ireland EUR', () => {
  const prevLegacy = process.env.JOBS_FEED_ALLOW_LEGACY;
  process.env.JOBS_FEED_ALLOW_LEGACY = 'true';
  try {
    const rec = normalizeFeedItem({
      id: '103331524354417350',
      external_job_id: '103331524354417350',
      company_name: 'Google',
      title: 'Strategy and Operations Senior Associate, gTech Ads Programs',
      location: 'New York, NY, USA; Dublin, Ireland',
      country: 'United States',
      source_url: 'https://www.google.com/about/careers/applications/jobs/results/103331524354417350',
      salary_range: '€94000 - €96000',
      description:
        'Individual pay is determined by factors including job-related skills.\n\n'
        + 'Ireland: €94000 - €96000 (EUR) + 15% bonus target + equity + benefits\n'
        + 'US: $124000 - $177000 (USD) + 15% bonus target + equity + benefits\n',
      source_evidence: {
        source_type: 'official_careers',
        structured_field_sources: {
          salary_range: 'official_description',
          location: 'official_payload',
        },
      },
    });
    assert.ok(rec);
    assert.ok(rec.salary_range?.includes('124000'), `expected US USD rescue, got: ${rec.salary_range}`);
    assert.ok(rec.salary_range?.includes('177000'));
  } finally {
    if (prevLegacy === undefined) delete process.env.JOBS_FEED_ALLOW_LEGACY;
    else process.env.JOBS_FEED_ALLOW_LEGACY = prevLegacy;
  }
});

// --- Bucket 5: Truncated / 10x asymmetric ranges rejected -------------------
check('Truncated and placeholder 10x+ ranges are refused', () => {
  assert.equal(parseSalaryRangeDetailed('0.70 to $28.00 per hour').refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('1.20 to $59.16', { inferHourly: true }).refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('5.13 - $53.69', { inferHourly: true }).refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('9 to $115,680 per year').refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('$1 to $250,000').refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('$100.00 to $117.000').refusal, 'truncated');
  assert.equal(parseSalaryRangeDetailed('3.95 to $30.00 per hour').refusal, 'out_of_range');
  assert.equal(readSalaryView('0.70 to $28.00 per hour', { countryCode: 'CA' }), null);
});

console.log(`test-u8-5-salary-currency: ${passed} checks passed`);
