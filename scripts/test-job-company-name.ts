import assert from 'node:assert/strict';

import { normalizeCompanyName } from '../src/lib/job-company-name';

assert.equal(
  normalizeCompanyName('VaynerMedia Careers - Explore Job Openings & Join Our Dynamic Team'),
  'VaynerMedia',
);
assert.equal(normalizeCompanyName('Explore Careers - TEGNA'), 'TEGNA');
assert.equal(normalizeCompanyName('Careers - AST SpaceMobile'), 'AST SpaceMobile');
assert.equal(normalizeCompanyName('Careers &mdash; PsiQuantum'), 'PsiQuantum');
assert.equal(normalizeCompanyName('Careers &mdash; Squarespace'), 'Squarespace');
assert.equal(normalizeCompanyName('Job Board &#8211; Dexis'), 'Dexis');
assert.equal(normalizeCompanyName('Partner Firms &mdash; Ascend'), 'Ascend');
assert.equal(normalizeCompanyName('Sotheby&#x27;s'), "Sotheby's");
assert.equal(normalizeCompanyName('The Farmer&#x27;s Dog'), "The Farmer's Dog");
assert.equal(normalizeCompanyName('Lumbermen&#x27;s'), "Lumbermen's");
assert.equal(normalizeCompanyName('Jobs - MORSE Corp'), 'MORSE Corp');
assert.equal(normalizeCompanyName('Nextiva Careers & Job Openings - The Leader In Unified CXM'), 'Nextiva');
assert.equal(normalizeCompanyName('ATOMS Careers page'), 'ATOMS');
assert.equal(normalizeCompanyName('PMA Consultants Careers'), 'PMA Consultants');
assert.equal(normalizeCompanyName('Five9 Careers - Technical Account Manager Jobs - Five9'), 'Five9');
assert.equal(normalizeCompanyName('DigitalOcean'), 'DigitalOcean');
assert.equal(normalizeCompanyName('ALTEN Technology USA'), 'ALTEN Technology USA');

// Ambiguous titles without a clean company name must stay intact (never guessed)
assert.equal(normalizeCompanyName('Jobs in Trading, Quant & Tech'), 'Jobs in Trading, Quant & Tech');
assert.equal(normalizeCompanyName('Careers - Join the Two Chairs Team'), 'Careers - Join the Two Chairs Team');
assert.equal(normalizeCompanyName('Careers and Job Opportunities'), 'Careers and Job Opportunities');

console.log('job-company-name: all assertions passed');
