import assert from 'node:assert/strict';

import {
  detectPollutedDescription,
  isCleanJobDescription,
} from '../src/lib/job-description-quality';

// ------------------------------------------------------------ Polluted samples

// 1. DigitalOcean nav bar scraped as JD
const digitalOceanNav = [
  'Accounting Manager | DigitalOcean',
  '',
  '- Blog',
  '- Docs',
  '- Careers',
  '- Get Support',
  '- Contact Sales',
  '',
  'DigitalOcean',
  '- Products',
  'Featured AI Products',
  'Compute',
  'Build, deploy, and scale cloud compute resources',
].join('\n');
assert.deepEqual(detectPollutedDescription(digitalOceanNav), {
  polluted: true,
  reason: 'nav_menu',
});
assert.equal(isCleanJobDescription(digitalOceanNav), false);

// 2. VaynerMedia skip-to-content chrome
const vaynerMediaChrome = [
  'VaynerMedia Careers - Explore Job Openings & Join Our Dynamic Team',
  'Skip to content',
  'Menu',
  'Close',
  '- Connect',
  '- Contact Us',
  '- Leadership',
].join('\n');
assert.equal(detectPollutedDescription(vaynerMediaChrome).polluted, true);
assert.equal(detectPollutedDescription(vaynerMediaChrome).reason, 'page_chrome');

// 3. Stripe short dash-bullet nav with "| Open roles"
const stripeNav = [
  'Stripe Careers | Open Roles',
  '- Opportunity',
  '- Compatibility',
  '- Emerging talent',
  '- Open roles',
  '- Culture',
  '- Benefits',
  '- Locations',
  'Open roles',
  'Help implement the conditions for prosperity.',
].join('\n');
assert.deepEqual(detectPollutedDescription(stripeNav), {
  polluted: true,
  reason: 'nav_menu',
});

// 4. Fastly language switcher + "Sorry, no results"
const fastlyListing = [
  'Jobs at Fastly | Fastly English English | 日本語 | Español | Español (Latinoamérica) | Deutsch | Français | Italiano',
  'Login Customer Support Search',
  'Sorry, no results found for your query.',
].join('\n');
assert.deepEqual(detectPollutedDescription(fastlyListing), {
  polluted: true,
  reason: 'careers_listing_shell',
});

// 5. Monks language selector
const monksLang = [
  'Careers | Monks',
  'Choose your language',
  'English',
  'Spanish',
  'Portuguese, Brazil',
].join('\n');
assert.deepEqual(detectPollutedDescription(monksLang), {
  polluted: true,
  reason: 'page_chrome',
});

// 6. Optiver skip-to-menu
const optiverChrome = 'Career Kickstarter - Tech - Skip to menu - Skip to search - Skip to main content - Skip to footer';
assert.deepEqual(detectPollutedDescription(optiverChrome), {
  polluted: true,
  reason: 'page_chrome',
});

// 7. Coupang bare application form shell
const coupangForm = [
  'Job Application for Senior Affiliate KOL Category Growth Specialist at Coupang Internal',
  '申請這份工作',
  '* 表示必填欄位',
  '名 *',
  '姓 *',
  '電子郵件 *',
].join('\n');
assert.deepEqual(detectPollutedDescription(coupangForm), {
  polluted: true,
  reason: 'application_form_shell',
});

// 8. Isar Aerospace careers listing shell
const isarListing = [
  'Jobs at Isar Aerospace SE',
  'Current openings at Isar Aerospace SE',
  'Create a Job Alert',
  'Level-up your career by having opportunities sent straight to your inbox.',
].join('\n');
assert.deepEqual(detectPollutedDescription(isarListing), {
  polluted: true,
  reason: 'careers_listing_shell',
});

// 9. Content shell & empty
assert.equal(detectPollutedDescription('').polluted, true);
assert.equal(detectPollutedDescription(null).polluted, true);
assert.equal(detectPollutedDescription('{"widget":"redirect","externalSpa":true}').reason, 'content_shell');

// 10. Stage U6-5: Multilingual SuccessFactors RMK cookie/nav/search shells
const schaefflerZhShell = [
  '模具DMG车铣操机员（太仓） 职位详细信息 | Schaeffler',
  '我们使用 cookie 为您提供最佳的网站体验。修改 Cookie 首选项 拒绝所有 Cookie 接受所有 Cookie',
  '跳至主要内容',
  '语言',
  '- Čeština (Česká republika)',
  '- Deutsch (Deutschland)',
  '- English (United States)',
  '- Tiếng Việt (Việt Nam)',
  '- 简体中文 (中国大陆)',
  '查看个人资料',
  '员工登录',
  '按关键字搜索',
  '按地点搜索',
].join('\n');
assert.deepEqual(detectPollutedDescription(schaefflerZhShell), {
  polluted: true,
  reason: 'page_chrome',
});

const engieFrShell = 'B01477N - Ordonnanceur Détails du poste | ENGIE\nPasser au contenu principal\nLangue\nDeutsch (Deutschland)\nEnglish (United States)\nFrançais (France)';
assert.deepEqual(detectPollutedDescription(engieFrShell), {
  polluted: true,
  reason: 'page_chrome',
});

const dsvDeShell = 'Ausbildung: Fachlagerist (m/w/d) 2027 Stellendetails | DSV\nZum Hauptinhalt\nWir verwenden Cookies, um Ihnen die beste Erfahrung zu bieten.';
assert.deepEqual(detectPollutedDescription(dsvDeShell), {
  polluted: true,
  reason: 'page_chrome',
});

const daiichiJaShell = 'DSHQ 生成AI研究開発担当 求人詳細 | DAIICHI SANKYO\n弊社は、cookie を使用して最高の Web サイトのエクスペリエンスを提供しています。';
assert.deepEqual(detectPollutedDescription(daiichiJaShell), {
  polluted: true,
  reason: 'page_chrome',
});

const burberryKoShell = 'Client Advisor 직무 세부사항 | Burberry\n당사의 쿠키 사용 당사는 당사 사이트의 작동을 위해 필수 쿠키를 사용합니다.';
assert.deepEqual(detectPollutedDescription(burberryKoShell), {
  polluted: true,
  reason: 'page_chrome',
});

const localeDropdownOnly = [
  'Job Details | Company',
  '- Deutsch (Deutschland)',
  '- English (United States)',
  '- Español (España)',
  '- Français (France)',
  'Some job text after header.',
].join('\n');
assert.deepEqual(detectPollutedDescription(localeDropdownOnly), {
  polluted: true,
  reason: 'page_chrome',
});

// ------------------------------------------------------------ Legitimate JDs (must NOT false-positive)

const normalEnglishJd = [
  'About the role',
  'We are looking for a Mechanical Design Engineer to design precision subsystems and lead tolerance analysis.',
  '',
  'Basic Qualifications:',
  '- 3+ years of experience with SolidWorks and GD&T',
  '- Experience with thermal management and sheet metal fabrication',
  '- Bachelor of Science in Mechanical Engineering',
  '',
  'About Us',
  'We partner with aerospace and medical device leaders across North America.',
].join('\n');
assert.deepEqual(detectPollutedDescription(normalEnglishJd), { polluted: false, reason: null });
assert.equal(isCleanJobDescription(normalEnglishJd), true);

const normalBulletsJd = [
  'Senior Software Engineer - Distributed Systems',
  'Key Responsibilities:',
  '- Go & Rust services',
  '- Kubernetes',
  '- PostgreSQL',
  '- Kafka',
  '- gRPC',
  '- Observability',
  'Build high-throughput ingestion pipelines and collaborate across product teams.',
].join('\n');
assert.deepEqual(detectPollutedDescription(normalBulletsJd), { polluted: false, reason: null });

const normalChineseJd = [
  '岗位职责：',
  '- 负责后端微服务架构设计与核心接口开发',
  '- 优化高并发场景下的数据库查询与缓存性能',
  '任职要求：',
  '- 3年以上 Go / TypeScript / PostgreSQL 研发经验',
  '- 熟悉分布式系统与云原生部署',
].join('\n');
assert.deepEqual(detectPollutedDescription(normalChineseJd), { polluted: false, reason: null });

console.log('job-description-quality: all assertions passed');
