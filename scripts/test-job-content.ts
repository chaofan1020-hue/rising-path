import assert from 'node:assert/strict';
import { cleanPlainJobText, jobHtmlToPlainText, sanitizeJobContent } from '@/lib/job-content';

assert.equal(jobHtmlToPlainText('FranÃ§ais'), 'Français');
assert.equal(jobHtmlToPlainText('æµ‹è¯•'), '测试');
assert.equal(jobHtmlToPlainText('<p>Requirements</p><ul><li>TypeScript</li></ul>'), 'Requirements\n\n• TypeScript');

// Split multi-line HTML tag (Deloitte required_skills leak)
assert.equal(
  jobHtmlToPlainText('Oracle\n<p style="font-family: Verdana\nArial\nHelvetica\nsans-serif\nfont-size: 11px\n"> Cyber Oracle Cloud Security'),
  'Oracle\n\nCyber Oracle Cloud Security',
);

// SmartRecruiters browser-warning header & hex entity &#xa0;
assert.equal(
  jobHtmlToPlainText(
    'H&M Group Global Media Manager | SmartRecruiters\n- Google Chrome\n- Microsoft Edge\n- Apple Safari\n- Mozilla Firefox\nCOS &#xa0;offers a wardrobe',
  ),
  'COS offers a wardrobe',
);

// Orphan stripped-tag href attribute leak (Lockheed Martin)
assert.equal(
  jobHtmlToPlainText('WHO WE ARE\nhref=https://www.youtube.com/watch?v=Mk5h5qU9tkI>Lockheed Martin: An Award-Winning Place to Work'),
  'WHO WE ARE\nLockheed Martin: An Award-Winning Place to Work',
);

// Plain metadata fields (title/company/region)
assert.equal(
  cleanPlainJobText('CB IB Operations &amp; Controls - Operation Expert'),
  'CB IB Operations & Controls - Operation Expert',
);
assert.equal(cleanPlainJobText('Stage&nbsp;Assistant(e)'), 'Stage Assistant(e)');
// Keep intentional angle-bracket placeholders in titles
assert.equal(cleanPlainJobText('<insert your dream job here>'), '<insert your dream job here>');

// Defense-in-depth sanitizeJobContent cleans title, company, region, and structured sections
const sanitized = sanitizeJobContent({
  title: 'DCM &amp; Syndicate Analyst',
  company: 'Sotheby&#x27;s',
  region: 'Zürich&nbsp;Switzerland',
  description: '<p>Hello &amp; welcome</p>',
  requirements_structured: {
    sections: {
      requirements: ['<p style="font-family: Verdana">Experience with SQL &amp; Python</p>'],
    },
  },
});
assert.equal(sanitized.title, 'DCM & Syndicate Analyst');
assert.equal(sanitized.company, "Sotheby's");
assert.equal(sanitized.region, 'Zürich Switzerland');
assert.equal(sanitized.description, 'Hello & welcome');
assert.deepEqual(sanitized.requirements_structured.sections.requirements, ['Experience with SQL & Python']);

console.log('job content tests passed');
