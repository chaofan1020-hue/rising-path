import assert from 'node:assert/strict';

import {
  atsSlug,
  companyNameVariants,
  isAtsHost,
  isParkedTitle,
  nameSlugs,
  registrableDomain,
} from '../src/lib/company-domain';

// 企业招聘站 SaaS 域名不是公司官网（12-10：McKinsey 的 domain 曾写成
// mckinsey.avature.net，进而推出 https://avature.net/ 当官网）
assert.equal(isAtsHost('mckinsey.avature.net'), true);
assert.equal(isAtsHost('avature.net'), true);
assert.equal(isAtsHost('careers.jobs2web.com'), true);
assert.equal(isAtsHost('acme.com'), false);
assert.equal(isAtsHost('mckinsey.com'), false);

// 公司名 → 候选 slug
assert.deepEqual(nameSlugs('Northrop Grumman'), ['northropgrumman', 'northrop']);
assert.ok(nameSlugs('Hewlett Packard Enterprise').includes('hpe'));
assert.ok(nameSlugs('Micron Technology').includes('micron'));
assert.ok(nameSlugs('BoxLunch & Hot Topic').includes('boxlunch'));
assert.ok(nameSlugs('BMO Financial Group').includes('bmo'));
assert.equal(nameSlugs('Veterinary Emergency Group')[0], 'veterinaryemergencygroup');
assert.equal(nameSlugs('Samsung Electronics America')[0], 'samsungelectronicsamerica');
assert.deepEqual(nameSlugs('RTX (Raytheon)'), ['rtx']);
assert.ok(nameSlugs('Johnson & Johnson').includes('johnsonjohnson'));
assert.deepEqual(nameSlugs('Jobgether'), ['jobgether']);
assert.deepEqual(nameSlugs('Working at Toast'), ['toast']);
assert.ok(!nameSlugs('Explore Careers - TEGNA').includes('careers'));

// 可注册域
assert.equal(registrableDomain('careers.blackrock.com'), 'blackrock.com');
assert.equal(registrableDomain('higher.gs.com'), 'gs.com');
assert.equal(registrableDomain('jobs.example.co.uk'), 'example.co.uk');
assert.equal(registrableDomain('www.foo.com'), 'foo.com');
assert.equal(registrableDomain('foo.io'), 'foo.io');
assert.equal(registrableDomain('apply.careers.microsoft.com'), 'microsoft.com');

// ATS slug：Workday / Oracle 的路径段是系统词，不能当公司 slug
assert.equal(atsSlug('https://analogdevices.wd1.myworkdayjobs.com/external/job/x'), null);
assert.equal(atsSlug('https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/jobsearch/job/1'), null);
assert.equal(atsSlug('https://boards.greenhouse.io/spacex/jobs/1'), 'spacex');
assert.equal(atsSlug('https://job-boards.eu.greenhouse.io/prolificacademicltd/jobs/1'), 'prolificacademicltd');
assert.equal(atsSlug('https://jobs.lever.co/boxlunch/abc'), 'boxlunch');

// 停放识别：标题是公司名本身不算停放（spacex.com 曾被误杀），带 TLD 才算
assert.equal(isParkedTitle('SpaceX', 'spacex.com'), false);
assert.equal(isParkedTitle('spacex.com', 'spacex.com'), true);
assert.equal(isParkedTitle('northropgrumman.io', 'northropgrumman.io'), true);
assert.equal(isParkedTitle('Example — This domain is for sale', 'example.com'), true);
assert.equal(isParkedTitle('Coming soon', 'example.com'), true);
assert.equal(isParkedTitle('Acme Robotics | Industrial Automation', 'acme.com'), false);

// 名称变体：多品牌、括号别名
assert.deepEqual(companyNameVariants('BoxLunch & Hot Topic'), ['BoxLunch & Hot Topic', 'BoxLunch', 'Hot Topic']);
assert.deepEqual(companyNameVariants('RTX (Raytheon)'), ['RTX (Raytheon)', 'Raytheon', 'RTX']);
assert.deepEqual(companyNameVariants('Johnson & Johnson'), ['Johnson & Johnson', 'Johnson']);

console.log('company domain tests passed');
