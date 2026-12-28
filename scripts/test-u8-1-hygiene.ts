import assert from 'node:assert/strict';
import {
  cleanJobLocation,
  extractDescriptionHeaderLocation,
  extractWorkdayUrlLocation,
  isBulkOrPlaceholderLocation,
  isDeadJobRedirectUrl,
  isTalentPoolPlaceholderTitle,
  stripLocationHtml,
} from '@/lib/job-location';
import { detectMarketDecision, isTargetMarketAllowed } from '@/lib/job-region-scope';
import { isClosedItem, normalizeFeedItem, normalizeSkipReason } from '@/lib/jobs-feed';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Stage U8-1 hygiene & guard tests...');

check('stripLocationHtml rejects MetLife bare dates while preserving real locations', () => {
  assert.equal(stripLocationHtml('31-Oct-2026'), '');
  assert.equal(stripLocationHtml('22-Dec-2025'), '');
  assert.equal(stripLocationHtml('2026-12-22'), '');
  assert.equal(stripLocationHtml('Dec 22, 2025'), '');
  assert.equal(stripLocationHtml('Tokyo, Japan'), 'Tokyo, Japan');
  assert.equal(isBulkOrPlaceholderLocation('31-Oct-2026'), true);
  assert.equal(isBulkOrPlaceholderLocation('job'), true);
});

check('extractWorkdayUrlLocation supports myworkdaysite.com and avoids /Jobs/job collision', () => {
  assert.equal(
    extractWorkdayUrlLocation('https://wd3.myworkdaysite.com/recruiting/mdlz/External/job/Boston-Massachusetts-United-States/Retail-Territory-Manager_R-12345'),
    'Boston, Massachusetts, United States',
  );
  assert.equal(
    extractWorkdayUrlLocation('https://dupont.wd5.myworkdayjobs.com/Jobs/job/Valley-View-Ohio/Application-Dev_123'),
    'Valley View, Ohio',
  );
  assert.equal(
    extractWorkdayUrlLocation('https://carrier.wd5.myworkdayjobs.com/jobs/job/London-United-Kingdom/Area-Sales-Manager_3020841'),
    'London, United Kingdom',
  );
  assert.equal(
    extractWorkdayUrlLocation('https://amadeus.wd502.myworkdayjobs.com/jobs/job/Bangalore/Spec_R1'),
    'Bangalore',
  );
  assert.equal(
    extractWorkdayUrlLocation('https://ghr.wd1.myworkdayjobs.com/en-us/lateral-us/job/Langhorne/Financial-Advisor_1'),
    'Langhorne, United States',
  );
});

check('cleanJobLocation strips Workday _EXC internal suffix', () => {
  assert.equal(cleanJobLocation('Zaventem_EXC'), 'Zaventem');
});

check('extractDescriptionHeaderLocation parses MetLife official Avature banner', () => {
  assert.equal(
    extractDescriptionHeaderLocation('Manager_Distribution Audit Team - Tokyo, Japan - 21873 - MetLife Here at MetLife, we believe...'),
    'Tokyo, Japan',
  );
  assert.equal(
    extractDescriptionHeaderLocation('Medical Module Supervisor - Mexico City, Mexico - 22301 - MetLife Here at MetLife...'),
    'Mexico City, Mexico',
  );
});

check('ISO-3 non-target codes blocked while preserving US Indiana, Rio Rancho, Alexandria-56308', () => {
  assert.equal(detectMarketDecision({ location: 'Zapopan, MEX' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'IND BLR Divyasree Technopolis' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'CHN - Zhejiang - Wenzhou (Lucheng District)' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Tanauan City, PHL, 4232' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Cajamar, BRA' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Client Site - IDN - Nongsa Batam' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Bangsar South' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Pingxiang (Jiangxi)' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Nanchang' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'ILHEUS' }), 'reject');
  assert.equal(detectMarketDecision({ location: 'Dubai, ARE' }), 'reject');

  // Target markets & US disambiguation guards must stay allowed
  assert.equal(isTargetMarketAllowed({ location: 'Indianapolis, IN' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'Rio Rancho' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'Alexandria - 56308' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'Zaventem_EXC' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'Mnchen Area' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'Zamudio' }), true);
  assert.equal(isTargetMarketAllowed({ location: 'AirFreight Terminal 5' }), true);
});

check('isDeadJobRedirectUrl detects Greenhouse ?error=true and ?unavailable=true dead redirects', () => {
  assert.equal(isDeadJobRedirectUrl('https://job-boards.greenhouse.io/anthropic?error=true'), true);
  assert.equal(isDeadJobRedirectUrl('https://job-boards.eu.greenhouse.io/jdsports?error=true'), true);
  assert.equal(isDeadJobRedirectUrl('https://www.equipmentshare.com/careers/current-openings?unavailable=true&gh_jid=123'), true);
  assert.equal(isDeadJobRedirectUrl('https://job-boards.greenhouse.io/anthropic/jobs/5462987008'), false);
  assert.equal(isDeadJobRedirectUrl('https://careers.google.com/jobs/results/12345'), false);
});

check('isTalentPoolPlaceholderTitle catches evergreen talent pools without false positives on real jobs', () => {
  assert.equal(isTalentPoolPlaceholderTitle('General Application'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Open Application'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Join our Talent Community!'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Candidature spontanée'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Spontanbewerbung'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Telstra Retail: Customer Service & Sales Consultant (Expression of Interest)'), true);
  assert.equal(isTalentPoolPlaceholderTitle('Customer Experience Associate - Future Opportunities'), true);
  // Real roles must NOT match
  assert.equal(isTalentPoolPlaceholderTitle('Senior Software Engineer, Application Security'), false);
  assert.equal(isTalentPoolPlaceholderTitle('Talent Acquisition Partner'), false);
  assert.equal(isTalentPoolPlaceholderTitle('General Counsel'), false);
  assert.equal(isTalentPoolPlaceholderTitle('Software Engineer Intern - Summer 2027'), false);
});

check('jobs-feed rejects dead redirects, talent pool placeholders, and rescues MetLife/Mondelez/BofA locations', () => {
  const prevFilter = process.env.JOBS_FEED_REGION_FILTER;
  process.env.JOBS_FEED_REGION_FILTER = 'market';
  try {
    assert.equal(
      normalizeSkipReason({
        title: 'Staff Software Engineer',
        company_name: 'Anthropic',
        source_url: 'https://job-boards.greenhouse.io/anthropic?error=true',
        source_key: 'greenhouse:anthropic',
        location: 'San Francisco, CA',
      }),
      'dead_redirect_url',
    );
    assert.equal(
      isClosedItem({
        title: 'Staff Software Engineer',
        company_name: 'Anthropic',
        source_url: 'https://job-boards.greenhouse.io/anthropic?error=true',
      }),
      true,
    );
    assert.equal(
      normalizeSkipReason({
        title: 'General Application',
        company_name: 'Acme',
        source_url: 'https://boards.greenhouse.io/acme/jobs/1',
        source_key: 'greenhouse:acme',
        location: 'New York, NY',
      }),
      'talent_pool_placeholder',
    );
    // MetLife Mexico City with bare date location -> rescued to Mexico City, Mexico -> rejected by D11!
    assert.equal(
      normalizeFeedItem({
        title: 'Medical Module Supervisor',
        company_name: 'MetLife',
        source_url: 'https://www.metlifecareers.com/en_US/ml/JobDetail/Supervisor/22301',
        source_key: 'avature:metlife',
        location: '24-Dec-2026',
        description: 'Medical Module Supervisor - Mexico City, Mexico - 22301 - MetLife Here at MetLife we value teamwork.',
      }),
      null,
    );
    // MetLife Tokyo with bare date location -> rescued to Tokyo, Japan -> kept!
    const metlifeTokyo = normalizeFeedItem({
      title: 'Distribution Audit Manager',
      company_name: 'MetLife',
      source_url: 'https://www.metlifecareers.com/en_US/ml/JobDetail/Audit/21873',
      source_key: 'avature:metlife',
      location: '18-Dec-2026',
      description: 'Manager_Distribution Audit Team - Tokyo, Japan - 21873 - MetLife Here at MetLife we value teamwork.',
    });
    assert.ok(metlifeTokyo, 'MetLife Tokyo should be rescued and kept');
    assert.equal(metlifeTokyo.region, 'Tokyo, Japan');

    // Bank of America /lateral-us/ city-only -> gets United States appended!
    const bofa = normalizeFeedItem({
      title: 'Financial Solutions Advisor',
      company_name: 'Bank of America',
      source_url: 'https://ghr.wd1.myworkdayjobs.com/en-us/lateral-us/job/Langhorne/Financial-Advisor_1',
      source_key: 'workday:bofa',
      location: 'Langhorne',
    });
    assert.ok(bofa, 'BofA lateral-us should be kept');
    assert.equal(bofa.region, 'Langhorne, United States');
  } finally {
    if (prevFilter === undefined) delete process.env.JOBS_FEED_REGION_FILTER;
    else process.env.JOBS_FEED_REGION_FILTER = prevFilter;
  }
});

console.log(`ALL ${passed}/${passed} Stage U8-1 checks PASSED!`);
