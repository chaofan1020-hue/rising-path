import assert from 'node:assert/strict';
import { extractOfficialJobRequirements, looksLikeBlockedPage, usableOfficialContent } from '@/lib/job-maintenance';
import { deutscheBankDetailsFromApi, extractOfficialJobDetails, isJobContentShell, officialEvercoreDetailUrl } from '@/lib/job-official-detail';
import { extractPageMetadata } from '@/lib/safe-external-fetch';
import { parseExperience } from '@/lib/job-connectors/utils';

const page = `
  About the role\n
  Build reliable distributed systems for our customers.\n
  Basic Qualifications:\n
  - 3+ years of professional software development experience\n
  - Experience with TypeScript and SQL\n
  Preferred Qualifications:\n
  - Experience with cloud infrastructure\n
  Benefits: Medical coverage and paid leave.
`;

const content = usableOfficialContent(page);
assert.ok(content);
assert.equal(usableOfficialContent('Career search'), null);
assert.equal(usableOfficialContent('Job title | Company {&#34;themeOptions&#34;: {&#34;customTheme&#34;: {&#34;varTheme&#34;: {}}}} ' + 'x'.repeat(200)), null);
assert.equal(
  usableOfficialContent([
    'Accounting Manager | DigitalOcean',
    '- Blog',
    '- Docs',
    '- Careers',
    '- Get Support',
    '- Contact Sales',
    '- Products',
    'Build, deploy, and scale cloud compute resources with Managed Databases and Kubernetes '.repeat(3),
  ].join('\n')),
  null,
);
assert.equal(
  usableOfficialContent('Careers at Amperity | Skip to content | Menu | - Platform | ' + 'x'.repeat(200)),
  null,
);
assert.equal(
  extractOfficialJobDetails({
    title: 'Accounting Manager | DigitalOcean',
    content: '<html><body><nav><ul><li>Blog</li><li>Docs</li><li>Careers</li><li>Get Support</li><li>Contact Sales</li></ul></nav><p>' + 'Cloud infrastructure products '.repeat(12) + '</p></body></html>',
    url: 'https://www.digitalocean.com/careers/position/apply/?gh_jid=8470977',
    httpStatus: 200,
  }),
  null,
);
const requirements = extractOfficialJobRequirements(content!);
assert.ok(requirements?.includes('3+ years'));
assert.ok(requirements?.includes('TypeScript'));
assert.equal(requirements?.includes('Benefits'), false);
const experience = parseExperience([content!]);
assert.equal(experience.min, 3);
assert.equal(experience.max, null);

const structured = extractOfficialJobDetails({
  title: 'Intern | Example',
  content: 'Checking your browser',
  url: 'https://example.com/job/1',
  httpStatus: 200,
  metadata: {
    structured_data: [{
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: 'Intern',
      description: 'Responsibilities: Work with the team on customer research and reporting. Qualifications: Current student with strong communication skills and analytical ability.',
      validThrough: '2027-02-21T00:00:00Z',
      jobLocation: { address: { addressLocality: 'Seattle', addressRegion: 'WA', addressCountry: 'US' } },
    }],
  },
});
assert.equal(structured?.source, 'official_structured_data');
assert.ok(structured?.description?.includes('Responsibilities'));
assert.equal(structured?.validThrough, '2027-02-21T00:00:00Z');
assert.equal(structured?.location, 'Seattle, WA, US');
assert.equal(looksLikeBlockedPage('Intern | Example', 'This page includes a recaptcha script'), false);
assert.equal(looksLikeBlockedPage('Access denied', 'Verify you are human'), true);
assert.equal(isJobContentShell('{"widget":"redirect","externalSpa":true}'), true);
assert.equal(isJobContentShell('A real job description'), false);
assert.equal(isJobContentShell('Applying to Associate - McKinsey & Company Choose how you\'d like to proceed I am a new applicant Login Username Password'), true);

const deloitteDetails = extractOfficialJobDetails({
  title: 'Lead Data Engineer II',
  content: '<html><body><div class="article__header--locations "><div class="fluid-cols fluid-cols--cols2"><p class="paragraph">Philadelphia, Pennsylvania, United States</p></div></div><p>Qualifications Required: Bachelor\'s degree in Computer Science.</p></body></html>',
  url: 'https://apply.deloitte.com/en_US/careers/JobDetail/Lead-Data-Engineer-II/365629',
  httpStatus: 200,
  metadata: {
    structured_data: [{
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: 'Lead Data Engineer II',
      description: 'Qualifications Required: Bachelor\'s degree in Computer Science, Engineering, Information Systems, or a technical field, or equivalent experience. 6+ years of experience designing, building, and maintaining data pipelines and cloud-based data platforms.',
      jobLocation: { address: { streetAddress: '', addressLocality: '', addressRegion: null, addressCountry: null } },
    }],
  },
});
assert.equal(deloitteDetails?.location, 'Philadelphia, Pennsylvania, United States');


// Deutsche Bank official beesite API detail payload (real sample shape).
const deutscheBankDetails = deutscheBankDetailsFromApi({
  html: '<div id="db-jobad"><h1>Senior Alternative Specialist (Private Real Assets), APAC</h1>' +
    '<div id="headerbox"><table><tr><td><strong>Job ID:</strong>R0250048</td><td><strong>Full/Part-Time: </strong>Full-time</td></tr>' +
    '<tr><td><strong>Regular/Temporary: </strong>Regular</td><td><strong>Listed: </strong>2026-08-26</td></tr>' +
    '<tr><td colspan="2"><strong>Location: </strong>Tokyo</td></tr></table></div>' +
    '<h2>Position Overview</h2><p>As our Senior Alternative Specialist you will work with generalist sales professionals ' +
    'to raise capital from institutional investors and expand distribution. This professional will focus on private real ' +
    'asset strategies, both equity and debt. You bring deep experience and a proven track record in the industry.</p></div>',
  apply_uri: 'https://db.wd3.myworkdayjobs.com/DBWebsite/job/Tokyo/Senior-Alternative-Specialists--APAC_R0250048/apply',
});
assert.equal(deutscheBankDetails?.source, 'official_structured_data');
assert.equal(deutscheBankDetails?.location, 'Tokyo');
assert.equal(deutscheBankDetails?.employmentType, 'Full-time');
assert.equal(deutscheBankDetails?.validThrough, null);
assert.ok(deutscheBankDetails?.description?.includes('institutional investors'));
assert.equal(deutscheBankDetailsFromApi({ html: '<p>tiny</p>' }), null);
assert.equal(deutscheBankDetailsFromApi(null), null);

// Bain & Company official detail page (server-rendered text form).
const bainDetails = extractOfficialJobDetails({
  title: 'Strategic Designer - 109256',
  content: 'Strategic Designer - 109256 Skip to content Bain & Company, Inc. Menu Search jobs Register Login Strategic Designer General Information Job Title Strategic Designer Job ID 109256 Work Areas Design Employment Type Permanent Full-Time Location(s) New York, San Francisco Description & Requirements Strategic Designer Locations: New York, NY | San Francisco, CA WHAT MAKES US A GREAT PLACE TO WORK We are proud to be consistently recognized as one of the world’s best places to work. Extraordinary teams are at the heart of our business strategy. We hire people with exceptional talent and create an environment in which every individual can thrive professionally and personally.',
  url: 'https://careers.bain.com/jobs/FolderDetail/Designer/109256',
  httpStatus: 200,
  metadata: { structured_data: [{ '@context': 'https://schema.org/', '@type': 'JobPosting', title: 'Designer', datePosted: '2026-08-24' }] },
});
assert.equal(bainDetails?.source, 'official_page_text');
assert.equal(bainDetails?.location, 'New York, San Francisco');
assert.equal(bainDetails?.employmentType, 'Permanent Full-Time');
assert.ok(bainDetails?.description?.includes('Strategic Designer'));

// Two Sigma official detail page.
const twoSigmaDetails = extractOfficialJobDetails({
  title: 'Technical Program Manager - New York - Two Sigma Careers',
  content: 'Technical Program Manager Location NY New York United States Business Investment Management Function Engineering Experience Level Experienced Apply Share this job Position Summary Two Sigma is a leading quantitative investment management and trading firm. The company applies a scientific approach to investing, combining cutting-edge technology, artificial intelligence, data science, and quantitative research with rigorous human inquiry to capitalize on market opportunities and deliver alpha for investors. Our team of engineers, quantitative researchers and data scientists looks beyond the traditional to test hypotheses and develop creative solutions.',
  url: 'https://careers.twosigma.com/careers/JobDetail/New-York-United-States-Technical-Program-Manager/13854',
  httpStatus: 200,
});
assert.equal(twoSigmaDetails?.source, 'official_page_text');
assert.equal(twoSigmaDetails?.location, 'NY New York United States');
assert.ok(twoSigmaDetails?.description?.includes('quantitative investment management'));

// Evercore Taleo official detail page (text form).
const evercoreDetails = extractOfficialJobDetails({
  title: 'Senior Analyst / Junior Associate - Strategic Defense & Shareholder Advisory - New York - Evercore',
  content: 'Senior Analyst / Junior Associate - Strategic Defense & Shareholder Advisory - New York - Evercore Skip to content Login | Register Senior Analyst / Junior Associate - Strategic Defense & Shareholder Advisory - New York Region Americas Location New York Group Investment Banking Job description Primary Responsibilities: The Analyst will provide value add analysis and research as part of the Strategic, Defense, and Shareholder Advisory team within the Advisory business. In this role, the Analyst will create client presentations regarding hostile activity, proxy fights, shareholder activism, and corporate governance. The Analyst will work in a team environment within Evercore’s Strategic, Defense, and Shareholder Advisory practice. Specific Qualifications: Third-year Analyst or junior Associate with investment banking experience preferred; MBA Class of 2026 candidates will also be considered.',
  url: 'https://evercore.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/so/pm/1/pl/3/opp/3267/en-GB',
  httpStatus: 200,
});
assert.equal(evercoreDetails?.source, 'official_page_text');
assert.equal(evercoreDetails?.location, 'New York');
assert.ok(evercoreDetails?.description?.includes('Primary Responsibilities'));
assert.equal(officialEvercoreDetailUrl('https://evercore.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/so/pm/1/pl/3/opp/3298-Experienced-Associate-Industrials-Advisory-Chicago-Illinois/en-GB?instant=apply'), 'https://evercore.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/so/pm/1/pl/3/opp/3298/en-GB');
const evercoreHtmlLocation = extractOfficialJobDetails({
  title: 'Experienced Associate - Industrials Advisory – Chicago, Illinois',
  content: '<h1>Experienced Associate</h1><div id="location">Chicago</div><div class="job-description">Job description Primary Responsibilities: The Analyst will provide value add analysis and research as part of the Industrials Advisory team. This paragraph is long enough to count as a public Evercore detail page instead of a login shell or a short teaser.</div>',
  url: 'https://evercore.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/so/pm/1/pl/3/opp/3298/en-GB',
  httpStatus: 200,
});
assert.equal(evercoreHtmlLocation?.location, 'Chicago');

// Accenture official jobdetails page JSON-LD: structured jobLocation,
// OccupationalExperienceRequirements months range, and "unavailable"
// placeholders for salary must be ignored.
const accentureDetails = extractOfficialJobDetails({
  title: '^NET Postgres SQL Delivery - 6452016',
  content: '<div>Job Description Accenture Flex offers you the flexibility of local fixed-duration project-based work powered by Accenture.</div>',
  url: 'https://www.accenture.com/us-en/careers/jobdetails?id=14660238_en',
  httpStatus: 200,
  metadata: {
    structured_data: [{
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      title: '^NET Postgres SQL Delivery - 6452016',
      jobLocation: [{
        '@type': 'Place',
        address: { addressLocality: 'Irving', addressRegion: 'TX', addressCountry: 'USA', postalCode: 'unavailable', streetAddress: 'unavailable' },
      }],
      experienceRequirements: { '@type': 'OccupationalExperienceRequirements', monthsOfExperience: '24-60' },
      baseSalary: { '@type': 'MonetaryAmount', currency: 'unavailable', value: { '@type': 'QuantitativeValue', value: 'unavailable', unitText: 'unavailable' } },
      employmentType: 'Full-time',
      validThrough: '2027-08-26T13:46:32.648-07:00',
      qualifications: '<p><u>Basic Qualifications:</u></p><ul><li><p>Minimum 3+ years of experience working with data management.</p></li></ul>',
    }],
  },
});
assert.equal(accentureDetails?.source, 'official_structured_data');
assert.equal(accentureDetails?.location, 'Irving, TX, USA');
assert.equal(accentureDetails?.salaryRange, null);
assert.equal(accentureDetails?.experience, '2-5 years');
assert.equal(accentureDetails?.validThrough, '2027-08-26T13:46:32.648-07:00');
assert.equal(accentureDetails?.employmentType, 'Full-time');

// Jefferies Taleo official detail page: "Location New York" label before
// Business unit(s), Program type etc.
const jefferiesDetails = extractOfficialJobDetails({
  title: '2027 Investment Banking Summer Associate Program - Evercore Careers',
  content: '2027 Investment Banking Summer Associate Program Location New York Business unit(s) Investment Banking Program type Summer Associate Graduation Requirement December 2027 - June 2028 Job description The Summer Associate Program is a 10-week summer program for MBA students. As a Summer Associate, you will be responsible for day-to-day execution of a broad array of transactions, as well as originating new business opportunities. Requirements: MBA students graduating between December 2027 and June 2028 are eligible.',
  url: 'https://jefferies.tal.net/vx/mobile-0/appcentre-ext/brand-4/candidate/so/pm/1/pl/2/opp/1909-2027-Investment-Banking-Summer-Internship',
  httpStatus: 200,
});
assert.equal(jefferiesDetails?.source, 'official_page_text');
assert.equal(jefferiesDetails?.location, 'New York');
assert.ok(jefferiesDetails?.description?.includes('Summer Associate Program'));

// Amazon.jobs official detail page: the official location is a list item
// below the "Job details" heading (plain-text form: "IND, KA, Bengaluru").
const amazonDetails = extractOfficialJobDetails({
  title: 'Biz Tech Leader',
  content: 'Biz Tech Leader, Amazon DSP - India | Amazon.jobs'
    + '\n Description'
    + '\n Amazon Advertising is one of the fastest-growing business units at Amazon. We believe advertising done well enhances the customer experience.'
    + '\n Job details'
    + '\n -'
    + '\n - IND, KA, Bengaluru'
    + '\n -'
    + '\n - Sales, Advertising, & Account Management'
    + '\n Basic Qualifications'
    + '\n 10+ years of experience in the development of mission-critical system software, including work on distributed systems.'
    + '\n Preferred Qualifications'
    + '\n Experience developing and deploying cloud-based analytics technology. Amazon is committed to a diverse and inclusive workplace.',
  url: 'https://www.amazon.jobs/en/jobs/10499430/biz-tech-leader-amazon-dsp-india-amazon-dsp-india-advertising',
  httpStatus: 200,
});
assert.equal(amazonDetails?.source, 'official_page_text');
assert.equal(amazonDetails?.location, 'IND, KA, Bengaluru');
assert.ok(amazonDetails?.description?.includes('Basic Qualifications'));

// UBS BrassRing payload regression fixtures: keep a representative set of
// real field shapes so the embedded JobDetailQuestions parser cannot regress.
for (let index = 0; index < 20; index += 1) {
  const ubsDetails = extractOfficialJobDetails({
    title: `UBS sample ${index}`,
    content: '',
    url: 'https://jobs.ubs.com/TGnewUI/Search/home/HomeWithPreLoad?PageType=JobDetails&jobid=350866',
    httpStatus: 200,
    metadata: {
      brassring_questions: [
        { VerityZone: 'jobtitle', AnswerValue: `UBS sample ${index}` },
        { VerityZone: 'jobdescription', AnswerValue: '<p>Serve clients and manage daily operations for the advisory team while coordinating high quality support and reporting.</p>' },
        { VerityZone: 'formtext2', AnswerValue: index % 2 ? 'New York' : 'Omaha' },
        { VerityZone: 'formtext23', AnswerValue: 'United States - New York' },
        { VerityZone: 'formtext22', AnswerValue: index % 3 ? 'Full Time' : 'Part Time' },
        { VerityZone: 'formtext59', AnswerValue: index % 2 ? 'At least 3 years of experience in financial services.' : 'Bachelor degree preferred.' },
      ],
    },
  });
  assert.equal(ubsDetails?.source, 'official_structured_data');
  assert.ok(ubsDetails?.location);
  assert.ok(ubsDetails?.description?.includes('Serve clients'));
  assert.ok(ubsDetails?.employmentType);
}

// Stage U6-5: SAP SuccessFactors RMK microdata + nested jobdescription extraction
// must extract the complete JD + location without leaking cookie/nav chrome.
const sfRawHtml = `
<html><head><title>模具DMG车铣操机员（太仓） 职位详细信息 | Schaeffler</title></head><body>
<div class="cookie-banner">我们使用 cookie 为您提供最佳的网站体验。修改 Cookie 首选项 拒绝所有 Cookie 接受所有 Cookie</div>
<a href="#main">跳至主要内容</a>
<ul><li>Deutsch (Deutschland)</li><li>English (United States)</li><li>Tiếng Việt (Việt Nam)</li><li>简体中文 (中国大陆)</li></ul>
<div>查看个人资料 员工登录 按关键字搜索 按地点搜索</div>
<div class="jobDisplayShell" itemscope itemtype="http://schema.org/JobPosting">
  <span itemprop="jobLocation" itemscope itemtype="http://schema.org/Place">
    <span itemprop="address" itemscope itemtype="http://schema.org/PostalAddress">
      <meta itemprop="streetAddress" content="Taicang, CN, 215400">
    </span>
  </span>
  <meta itemprop="datePosted" content="Fri Dec 25 00:00:00 UTC 2026">
  <span data-careersite-propertyid="title">模具DMG车铣操机员（太仓）</span>
  <span data-careersite-propertyid="location"><p class="jobLocation"><span class="jobGeoLocation">Taicang, CN, 215400</span></p><style>#job-location{display:inline;}</style></span>
  <span itemprop="description" data-careersite-propertyid="description">
    <span class="jobdescription">
      <p><span><span>Schaeffler 是一家充满活力的全球性科技公司，作为所有主要汽车制造商的重要合作伙伴。</span></span></p>
      <div><div><h2><b>您的主要职责</b></h2></div><div><p>负责精密车床设备操作与程序编写。</p></div></div>
      <div><div><h2><b>您的任职资格</b></h2></div><div><p>3-5年以上模具加工经验，配合三班运行。</p></div></div>
    </span>
  </span>
</div></body></html>`;
const sfMeta = extractPageMetadata(sfRawHtml);
const sfDetails = extractOfficialJobDetails({
  title: '模具DMG车铣操机员（太仓） 职位详细信息 | Schaeffler',
  content: '我们使用 cookie 为您提供最佳的网站体验。跳至主要内容 查看个人资料 员工登录',
  url: 'https://jobs.schaeffler.com/job/Taicang-role/1469308833/',
  httpStatus: 200,
  metadata: sfMeta,
});
assert.equal(sfDetails?.source, 'official_structured_data');
assert.equal(sfDetails?.location, 'Taicang, CN, 215400');
assert.ok(sfDetails?.description?.includes('您的主要职责'));
assert.ok(sfDetails?.description?.includes('您的任职资格'), 'must not truncate nested spans/divs');
assert.equal(sfDetails?.description?.includes('cookie'), false, 'must not leak cookie banner');

// SuccessFactors tenant with itemprop="description" and "Job Location:" label (Danfoss/Grundfos style)
const sfItempropHtml = `
<html><body>
<div><span>We use cookies to offer you the best possible website experience. Skip to main content</span></div>
<div><span aria-level="2">Job Location: </span> <span xml:lang="en-GB" lang="en-GB">Brookshire, Texas, United States </span></div>
<span xml:lang="en-GB" itemprop="description" class="rtltextaligneligible">
  <div><div><h2><b>The Role</b></h2></div><div><p>Ensure every precision industrial pump meets strict ISO quality standards across manufacturing cells in Texas.</p></div></div>
  <div><div><h2><b>Qualifications</b></h2></div><div><p>Minimum 2 years quality inspection experience and familiarity with CMM metrology tools.</p></div></div>
</span>
</body></html>`;
const sfItempropDetails = extractOfficialJobDetails({
  title: 'Quality Technician | Grundfos',
  content: 'We use cookies Skip to main content',
  url: 'https://jobs.grundfos.com/job/Brookshire-Quality-Technician-TX-77423/1463152633/',
  httpStatus: 200,
  metadata: extractPageMetadata(sfItempropHtml),
});
assert.equal(sfItempropDetails?.source, 'official_structured_data');
assert.equal(sfItempropDetails?.location, 'Brookshire, Texas, United States');
assert.ok(sfItempropDetails?.description?.includes('ISO quality standards'));
assert.ok(sfItempropDetails?.description?.includes('CMM metrology tools'));
assert.equal(sfItempropDetails?.description?.includes('We use cookies'), false);

console.log('job maintenance content tests passed');

