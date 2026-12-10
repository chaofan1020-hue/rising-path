/**
 * 官网页描述质量门槛（离线）。
 *
 * 背景：Bosch 的 about 页 meta 抽到的是 "Fact and figures about the Bosch group
 * at a glance"——页面标题，不是简介。这类值一旦写库，profile_status 会被抬成 ok，
 * 前端就展示一句废话。门槛只加在 site adapter，不动共享抽取器。
 */
import { isUsableSiteDescription, toSiteProfile } from '../../src/lib/company-enrichment';
import type { ExtractedProfile } from '../../src/lib/company-profile';
import { assert, check } from './harness';

const COMPANY = 'Acme Robotics';

function extracted(overrides: Partial<ExtractedProfile> = {}): ExtractedProfile {
  return {
    description: 'Acme Robotics designs autonomous mobile robots for warehouses and factories.',
    hq: 'San Jose, California',
    sizeBand: '201-500',
    industries: ['Manufacturing'],
    sourceUrl: 'https://acmerobotics.com/about',
    confidence: 'ok',
    reasons: [],
    ...overrides,
  };
}

check('site: navigation title with "at a glance" is rejected', () => {
  // 12-10 生产实测的 Bosch 原文
  assert.equal(isUsableSiteDescription('Fact and figures about the Bosch group at a glance', 'Bosch'), false);
});

check('site: "About us" lead-in is rejected', () => {
  assert.equal(isUsableSiteDescription('About us: we build robots for warehouses worldwide.', COMPANY), false);
});

check('site: "Company overview" lead-in is rejected', () => {
  assert.equal(
    isUsableSiteDescription('Company overview of Acme Robotics and its subsidiaries.', COMPANY),
    false,
  );
});

check('site: "Welcome to …" lead-in is rejected', () => {
  assert.equal(isUsableSiteDescription('Welcome to Acme Robotics — we build warehouse robots.', COMPANY), false);
});

check('site: company name echoed back is rejected', () => {
  assert.equal(isUsableSiteDescription('Acme Robotics', COMPANY), false);
});

check('site: too-short text is rejected', () => {
  assert.equal(isUsableSiteDescription('Short text.', COMPANY), false);
});

check('site: a real one-line summary passes', () => {
  assert.equal(
    isUsableSiteDescription('Autonomous mobile robots for warehouses and factories worldwide.', COMPANY),
    true,
  );
});

check('site: "Factory …" is not mistaken for a "Fact" title', () => {
  assert.equal(
    isUsableSiteDescription('Factory is an agent-native software development platform for teams.', 'Factory'),
    true,
  );
});

check('site: rejected description is dropped but other fields survive', () => {
  const profile = toSiteProfile(
    extracted({ description: 'Fact and figures about the Acme group at a glance' }),
    COMPANY,
  );
  assert.equal(profile.description, null);
  assert.equal(profile.hq, 'San Jose, California');
  assert.deepEqual(profile.industries, ['Manufacturing']);
  assert.equal(profile.sizeBand, '201-500');
});

check('site: accepted description is kept as-is', () => {
  const profile = toSiteProfile(extracted(), COMPANY);
  assert.equal(profile.description, extracted().description);
  assert.equal(profile.sourceUrl, 'https://acmerobotics.com/about');
});

check('site: missing description stays null', () => {
  const profile = toSiteProfile(extracted({ description: null }), COMPANY);
  assert.equal(profile.description, null);
});

check('site: parked-domain sales copy is rejected', () => {
  // 12-10 生产实测（Pulse Healthcare 的域名页）
  assert.equal(
    isUsableSiteDescription('PulseHealthCare.com - a great premium domain available for sale. Make an offer today.', 'Pulse Healthcare'),
    false,
  );
});

check('site: "domain is for sale" is rejected', () => {
  assert.equal(isUsableSiteDescription('This domain is for sale. Contact the owner to buy this domain.', COMPANY), false);
});

check('site: "Search open positions" careers copy is rejected', () => {
  // 12-10 生产实测（Qualcomm 的 careers 页 meta）
  assert.equal(
    isUsableSiteDescription('Search open positions at Acme Robotics. Learn more about how our teams build robots.', COMPANY),
    false,
  );
});

check('site: "Browse available job openings" is rejected', () => {
  assert.equal(
    isUsableSiteDescription('Browse available job openings at Acme Robotics and apply online today.', COMPANY),
    false,
  );
});

check('site: "Join the … team" is rejected', () => {
  assert.equal(isUsableSiteDescription('Join the Acme Robotics team and help us build warehouse robots.', COMPANY), false);
});

check('site: a normal sentence mentioning careers is still accepted', () => {
  assert.equal(
    isUsableSiteDescription('Acme Robotics builds warehouse robots and offers strong engineering careers.', COMPANY),
    true,
  );
});

check('site: "brand | slogan" heading is rejected', () => {
  // 12-10 生产实测（GRVTY 官网 hero）
  assert.equal(isUsableSiteDescription('GRVTY | Answer the Challenge', 'GRVTY'), false);
});

check('site: imperative CTA copy is rejected', () => {
  // 12-10 生产实测（Deloitte 的 careers 站 / MetroStar 首页）
  assert.equal(isUsableSiteDescription('Find Jobs US External Careers', 'Deloitte'), false);
  assert.equal(isUsableSiteDescription('Learn how we can accelerate your mission.', 'MetroStar'), false);
  assert.equal(isUsableSiteDescription('Discover Fidelity Investments', 'Fidelity Investments'), false);
});

check('site: short heading without a predicate is rejected', () => {
  // 12-10 生产实测："World leader in head technologies" / "Advanced IT Consulting Solutions"
  assert.equal(isUsableSiteDescription('World leader in head technologies', 'Headway'), false);
  assert.equal(isUsableSiteDescription('Advanced IT Consulting Solutions', 'Arsiem'), false);
});

check('site: short sentence with a predicate is kept', () => {
  assert.equal(isUsableSiteDescription('Cursor is the best AI coding agent.', 'Cursor'), true);
});

check('site: "discover careers" copy is rejected', () => {
  // 12-10 生产实测（Deutsche Bank 的 careers 页）
  assert.equal(
    isUsableSiteDescription('A global bank with global opportunities – discover careers with Deutsche Bank.', 'Deutsche Bank'),
    false,
  );
});

check('site: full postal address is not used as hq', () => {
  // 12-10 生产实测（Samsung Electronics America 抽到的完整地址）
  const profile = toSiteProfile(
    extracted({ hq: '30 Pasir Panjang Rd, #16-31/32, Singapore 117440' }),
    'Samsung Electronics America',
  );
  assert.equal(profile.hq, null);
});

check('site: city-level hq is kept', () => {
  const profile = toSiteProfile(extracted({ hq: 'San Jose, California' }), COMPANY);
  assert.equal(profile.hq, 'San Jose, California');
});
