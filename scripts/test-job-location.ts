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

// 5. Ensure backend & geo filter components no longer fabricate or hardcode "未注明" / Chinese literals.
for (const file of [
  'src/app/api/jobs/route.ts',
  'src/lib/job-detail-payload.ts',
  'src/lib/jobs-feed.ts',
  'src/components/job-geo-filter.tsx',
]) {
  const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
  assert.doesNotMatch(source, /'未注明'|"未注明"/, `${file} must not fabricate '未注明'`);
}
const geoFilterSource = fs.readFileSync(path.join(process.cwd(), 'src/components/job-geo-filter.tsx'), 'utf8');
assert.doesNotMatch(geoFilterSource, /搜索国家或地区|没有匹配的国家或地区|未归属地区/);

console.log('job location & display consistency tests passed');
