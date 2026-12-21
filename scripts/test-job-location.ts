/**
 * D1-4 / T4 assertions: unified location cleaning & bilingual display,
 * zero backend-fabricated "未注明", repeated city deduplication, and
 * list/detail/JSON-LD consistency.
 *
 *   pnpm exec tsx scripts/test-job-location.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  cleanJobLocation,
  extractCityFromLocation,
  formatJobLocation,
  isMissingLocationText,
  parseJobLocations,
} from '../src/lib/job-location';
import { formatLocationDisplay, localizeJobEnum } from '../src/lib/job-display';
import { buildJobCardV2, readLocations } from '../src/lib/job-card-v2';
import { buildJobDetailPayload } from '../src/lib/job-detail-payload';
import { buildJobPostingJsonLd } from '../src/lib/job-jsonld';
import { formatEmploymentKind } from '../src/lib/job-employment-kind';

// 1. Placeholder tokens collapse consistently everywhere.
for (const placeholder of ['未注明', '未知', 'unknown', 'Unknown', 'N/A', 'not specified', '—', '', '  ', null, undefined]) {
  assert.equal(isMissingLocationText(placeholder), true, `expected missing: ${String(placeholder)}`);
  assert.equal(cleanJobLocation(placeholder), '');
  assert.deepEqual(parseJobLocations(placeholder), []);
  assert.equal(formatJobLocation(placeholder, 'en'), null);
  assert.equal(formatJobLocation(placeholder, 'zh-CN'), null);
}

// 2. Repeated place-name segments deduplicate on card, detail, JSON-LD, and display helpers.
assert.equal(cleanJobLocation('Melbourne, Melbourne'), 'Melbourne');
assert.equal(formatLocationDisplay('Melbourne, Melbourne'), 'Melbourne');
assert.equal(cleanJobLocation('Toronto, Toronto, Canada'), 'Toronto, Canada');
assert.deepEqual(parseJobLocations('Melbourne, Melbourne; Sydney, Sydney'), ['Melbourne', 'Sydney']);
assert.deepEqual(readLocations('Melbourne, Melbourne; 未注明'), ['Melbourne']);

// 3. Bilingual consistency across US/GB/CA/AU/SG/HK/DE + preserving US state codes like San Francisco, CA.
assert.equal(formatJobLocation('US', 'en'), 'United States');
assert.equal(formatJobLocation('United States', 'en'), 'United States');
assert.equal(formatJobLocation('美国', 'en'), 'United States');
assert.equal(formatJobLocation('US', 'zh-CN'), '美国');
assert.equal(formatJobLocation('United States', 'zh-CN'), '美国');
assert.equal(formatJobLocation('美国', 'zh-CN'), '美国');
assert.equal(formatJobLocation('US', 'zh-TW'), '美國');

assert.equal(formatJobLocation('GB', 'en'), 'United Kingdom');
assert.equal(formatJobLocation('UK', 'zh-CN'), '英国');
assert.equal(formatJobLocation('DE', 'en'), 'Germany');
assert.equal(formatJobLocation('DE', 'zh-CN'), '德国');
assert.equal(formatJobLocation('San Francisco, CA', 'en'), 'San Francisco, CA');
assert.equal(formatJobLocation('San Francisco, CA', 'zh-CN'), 'San Francisco, CA');
assert.equal(formatJobLocation('Remote, US', 'en'), 'Remote, United States');
assert.equal(formatJobLocation('Remote, US', 'zh-CN'), 'Remote, 美国');
assert.equal(formatJobLocation('Melbourne, Melbourne', 'en'), 'Melbourne');

// 4. Same row across list card, detail payload, and JSON-LD agrees on employment & location without Chinese leakage.
const enTranslator = (key: string): string => ({
  'jobs.enum.internship': 'Internship',
  'jobs.enum.newGrad': 'New Grad',
  'jobs.enum.experienced': 'Full-time',
  'jobs.enum.partTime': 'Part-time',
  'jobs.enum.contract': 'Contract',
  'jobs.enum.notSpecified': 'Not specified',
  'jobs.region.us': 'United States',
}[key] ?? key);

const sampleRow = {
  id: 101,
  title: 'Software Engineer Intern',
  company: 'Acme',
  region: 'Melbourne, Melbourne',
  country_code: 'AU',
  location_source: 'official_payload',
  job_type: 'Internship',
  employment_type: 'Intern',
  employment_category: 'Internship',
  description: 'Build cloud services and APIs cleanly.',
};

const listCard = buildJobCardV2(sampleRow);
const detailPayload = buildJobDetailPayload(sampleRow);
const detailCard = buildJobCardV2({
  id: Number(detailPayload.id),
  title: String(detailPayload.title ?? ''),
  company: String(detailPayload.company ?? ''),
  region: typeof detailPayload.region === 'string' ? detailPayload.region : null,
  employment_kind: typeof detailPayload.employment_kind === 'string' ? detailPayload.employment_kind : null,
  job_type: typeof detailPayload.job_type === 'string' ? detailPayload.job_type : null,
  employment_type: typeof detailPayload.employment_type === 'string' ? detailPayload.employment_type : null,
  employment_category: typeof detailPayload.employment_category === 'string' ? detailPayload.employment_category : null,
});

assert.equal(listCard.employment, detailCard.employment);
assert.equal(formatEmploymentKind(listCard.employment, enTranslator), 'Internship');
assert.equal(listCard.location.label, 'Melbourne');
assert.equal(detailCard.location.label, 'Melbourne');
assert.equal(formatJobLocation(listCard.location.label, 'en'), 'Melbourne');
assert.equal(localizeJobEnum('美国', enTranslator), 'United States');

const jsonLd = buildJobPostingJsonLd({
  id: 102,
  title: 'Data Analyst',
  company: 'Acme',
  region: typeof buildJobDetailPayload({
    id: 102,
    title: 'Data Analyst',
    company: 'Acme',
    region: '未注明',
    location_source: null,
  }).region === 'string' ? '未注明' : null,
});
assert.equal(jsonLd.jobLocation, undefined);
assert.equal(jsonLd.description, 'Data Analyst · Acme');

// 5. Ensure backend & active components no longer fabricate or hardcode "未注明" / Chinese literals.
for (const file of [
  'src/app/api/jobs/route.ts',
  'src/lib/job-detail-payload.ts',
  'src/lib/jobs-feed.ts',
]) {
  const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
  assert.doesNotMatch(source, /'未注明'|"未注明"/, `${file} must not fabricate '未注明'`);
}
const legacyGeoFilter = path.join(process.cwd(), 'src/components/job-geo-filter.tsx');
if (fs.existsSync(legacyGeoFilter)) {
  const geoFilterSource = fs.readFileSync(legacyGeoFilter, 'utf8');
  assert.doesNotMatch(geoFilterSource, /'未注明'|"未注明"/);
  assert.doesNotMatch(geoFilterSource, /搜索国家或地区|没有匹配的国家或地区|未归属地区/);
}

// 6. Q1-3: Workday site/building codes, ISO-2 prefixes, Fab/plant suffixes, and ISO-3 country codes
assert.equal(
  cleanJobLocation('US-CT-EAST HARTFORD-RTRC L ~ 411 Silver Ln ~ RTRC L, United States'),
  'East Hartford, CT, United States',
);
assert.equal(
  cleanJobLocation('US-AZ-TUCSON-9030 CORRIDOR ~ 9030 S Rita Rd ~ BLDG 9030 CORRIDOR, AZ201 Tucson Rita Road M30, United'),
  'Tucson, AZ, United States',
);
assert.equal(
  cleanJobLocation('NZ-CAN-CHRISTCHURCH-115-1 ~ 115 Orchard Rd ~ V2500 WORKSHOP, New Zealand'),
  'Christchurch, New Zealand',
);
assert.equal(cleanJobLocation('US-NY-New York, United States'), 'New York, NY, United States');
assert.equal(cleanJobLocation('US-CA-Campbell-254, United States'), 'Campbell, CA, United States');
assert.equal(cleanJobLocation('US-MA-REMOTE, United States'), 'Remote, MA, United States');
assert.equal(cleanJobLocation('ZA - Johannesburg, South Africa'), 'Johannesburg, South Africa');
assert.equal(cleanJobLocation('SG - Singapore, Singapore'), 'Singapore');
assert.equal(cleanJobLocation('Manassas, VA - Fab 6, United States'), 'Manassas, VA, United States');
assert.equal(cleanJobLocation('Singapore,SGP'), 'Singapore');
assert.equal(cleanJobLocation('Guangzhou,CHN, China'), 'Guangzhou, China');
assert.equal(cleanJobLocation('Gumi, Korea, South Korea'), 'Gumi, South Korea');
assert.equal(cleanJobLocation('ChunAn,KOR'), 'ChunAn, South Korea');
// Hyphenated real city names without site codes stay intact
assert.equal(cleanJobLocation('US-NC-Winston-Salem, United States'), 'Winston-Salem, NC, United States');

// Card V2 uses clean Workday location and strips campus suffix using verified `city`
const rtxCard = buildJobCardV2({
  id: 763120,
  title: 'AI Engineer - Early Career',
  company: 'RTX (Raytheon)',
  region: 'US-CT-EAST HARTFORD-RTRC L ~ 411 Silver Ln ~ RTRC L, United States',
});
assert.equal(rtxCard.location.label, 'East Hartford, CT, United States');

const micronCard = buildJobCardV2({
  id: 763112,
  title: 'Process Engineer',
  company: 'Micron Technology',
  region: 'Hyderabad - Phoenix Aquila, India',
  city: 'Hyderabad',
});
assert.equal(micronCard.location.label, 'Hyderabad, India');

// Bilingual formatting still works cleanly on cleaned Workday locations
assert.equal(
  formatJobLocation('US-CT-EAST HARTFORD-RTRC L ~ 411 Silver Ln ~ RTRC L, United States', 'zh-CN'),
  'East Hartford, CT, 美国',
);

// Q3.5-2 extractCityFromLocation regressions
assert.equal(extractCityFromLocation('San Francisco, CA, United States'), 'San Francisco');
assert.equal(extractCityFromLocation('US-CT-EAST HARTFORD-RTRC L ~ 411 Silver Ln ~ RTRC L, United States'), 'East Hartford');
assert.equal(extractCityFromLocation('Remote - London, United Kingdom'), 'London');
assert.equal(extractCityFromLocation('Singapore'), 'Singapore');
assert.equal(extractCityFromLocation('New York, NY (Hybrid)'), 'New York');
assert.equal(extractCityFromLocation('Washington, DC, United States'), 'Washington, DC');
assert.equal(extractCityFromLocation('Washington, United States'), null);
assert.equal(extractCityFromLocation('2 Locations'), null);
assert.equal(extractCityFromLocation('Remote'), null);
assert.equal(extractCityFromLocation('United States'), null);
assert.equal(extractCityFromLocation('California, United States'), null);
assert.equal(extractCityFromLocation('Europe'), null);

console.log('job location & display consistency tests passed');
