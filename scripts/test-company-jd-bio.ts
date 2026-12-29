import assert from 'node:assert/strict';
import { extractCompanyBioFromJd } from '@/lib/company-enrichment/jd-bio';

let passed = 0;
function check(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed++;
}
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed++;
}

// 1. Explicit "About <Company>" heading
const bio1 = extractCompanyBioFromJd(
  `<section><h3>About Luminis Health</h3>
  <p>Luminis Health is an integrated non-profit health system serving communities across Maryland with acute care hospitals and outpatient clinics.</p>
  <h3>Responsibilities</h3><p>You will manage clinical workflows.</p></section>`,
  'Luminis Health',
);
check(bio1 && bio1.startsWith('Luminis Health is an integrated non-profit health system'), 'About <Company> heading extracts prose block');

// 2. "Who We Are" heading
const bio2 = extractCompanyBioFromJd(
  '<p>Who We Are</p><p>Skilled Wound Care operates a nationwide mobile physician practice specializing in chronic wound treatment across skilled nursing facilities.</p>',
  'Skilled Wound Care',
);
check(bio2 && bio2.includes('mobile physician practice'), 'Who We Are heading works');

// 3. "Company Overview" heading
const bio3 = extractCompanyBioFromJd(
  '<h2>Company Overview</h2><p>House Buyers of America is a residential real estate investment company that purchases and renovates homes across the Mid-Atlantic region.</p>',
  'House Buyers of America',
);
check(bio3 && bio3.includes('residential real estate'), 'Company Overview heading works');

// 4. Direct opening paragraph "<Company> is ..." without heading
const bio4 = extractCompanyBioFromJd(
  '<p>At BoxLunch, we combine pop culture merchandise with philanthropic food-bank donations across more than 200 retail stores.</p><p>You will oversee store inventory and team schedules.</p>',
  'BoxLunch',
);
check(bio4 && bio4.startsWith('At BoxLunch, we combine'), 'Opening brand paragraph works without heading');

// 5. Inline "About Acme: ..." prefix stripped cleanly
const bio5 = extractCompanyBioFromJd(
  '<p>About Acme Analytics: Acme Analytics builds real-time telemetry observability software for manufacturing plants in Europe and North America.</p>',
  'Acme Analytics',
);
check(bio5 && bio5.startsWith('Acme Analytics builds real-time telemetry'), 'Inline About prefix stripped cleanly');

// 6. Reject role responsibilities disguised under heading
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>In this role, you will be responsible for building React frontends and mentoring junior developers.</p>',
    'Acme',
  ),
  null,
  'Rejects role responsibility prose under About Us',
);

// 7. Reject EEO boilerplate
eq(
  extractCompanyBioFromJd(
    '<p>Our Company</p><p>Acme is an Equal Opportunity Employer. All qualified applicants will receive consideration for employment without regard to race or gender.</p>',
    'Acme',
  ),
  null,
  'Rejects EEO boilerplate',
);

// 8. Reject compensation / apply CTA prose
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>Base salary range is $120,000 - $150,000 plus comprehensive benefits include 401(k) and health insurance.</p>',
    'Acme',
  ),
  null,
  'Rejects salary/benefits block',
);
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>Discover how our world-leading platform transforms enterprise productivity across teams worldwide!</p>',
    'Acme',
  ),
  null,
  'Rejects marketing CTA via isUsableSiteDescription',
);

// 9. Reject short / generic descriptions
eq(
  extractCompanyBioFromJd('<p>About Us</p><p>US company</p>', 'Acme'),
  null,
  'Rejects short generic description',
);

// 10. Clean sentence-boundary truncation > 480 chars
const longBio = extractCompanyBioFromJd(
  `<p>About Aurora Biotech</p><p>Aurora Biotech develops next-generation RNA therapeutics for rare neurological disorders across clinical sites in Boston and Zurich. The company partners with academic medical centers to accelerate translational biomarker discovery and scalable manufacturing. ${'Additional corporate research details explain multi-year oncology and immunology programs across North America. '.repeat(4)}</p>`,
  'Aurora Biotech',
);
check(longBio && longBio.length <= 485 && longBio.endsWith('.'), 'Truncates cleanly on sentence boundary <= 480 chars');

// 11. Reject bullet-heavy blocks & recruiting pitches
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>• Fast growth • Remote first • Great culture across global engineering teams working together.</p>',
    'Acme',
  ),
  null,
  'Rejects bullet-heavy block',
);
eq(
  extractCompanyBioFromJd(
    '<p>GRVTY is seeking a Cyber Security Project Engineer with a TS/SCI clearance to join our team.</p>',
    'GRVTY',
  ),
  null,
  'Rejects company-is-seeking job pitch',
);
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>Are you an experienced Supply Chain leader passionate about driving operational excellence at Takeda?</p>',
    'Takeda',
  ),
  null,
  'Rejects Are-you-an-experienced JD pitch (U8-9)',
);
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>We’re looking for a Staff Data Engineer who can own problems end to end and work across the full data stack.</p>',
    'DriveWealth',
  ),
  null,
  'Rejects We-are-looking-for JD pitch with curly apostrophe (U8-9)',
);
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>Reporting to the Director of Contracts, this position supports day-to-day government contract operations.</p>',
    'Raft',
  ),
  null,
  'Rejects Reporting-to-the JD role description (U8-9)',
);
eq(
  extractCompanyBioFromJd(
    '<p>About Us</p><p>What would you build if you had the freedom to set your own schedule without a ceiling?</p>',
    'The N2 Company',
  ),
  null,
  'Rejects recruiting question pitch',
);

console.log(`test-company-jd-bio: ${passed} checks passed`);
