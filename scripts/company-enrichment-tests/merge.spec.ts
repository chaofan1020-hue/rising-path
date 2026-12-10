/**
 * 合并层：优先级、只补空、证据形状、profile_status 规则（离线）。
 */
import { mergeCompanyProfile } from '../../src/lib/company-enrichment';
import {
  FIXED_NOW,
  assert,
  baseCompany,
  check,
  secProfile,
  siteProfile,
  wikidataProfile,
  wikipediaProfile,
} from './harness';

check('merge: existing description is never overwritten', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ description: 'Curated description of Acme Robotics.' }),
    wikidata: wikidataProfile(),
    wikipedia: wikipediaProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.fields.description, 'Curated description of Acme Robotics.');
  assert.equal(result.patch.description, undefined);
  assert.equal(result.evidence.description, undefined);
});

check('merge: empty description prefers official site', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    wikipedia: wikipediaProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.description, siteProfile().description);
  assert.equal(result.evidence.description?.source_kind, 'official_site');
  assert.equal(result.profileSourceUrl, 'https://acmerobotics.com/about');
});

check('merge: without site, wikipedia beats wikidata', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    wikipedia: wikipediaProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.description, wikipediaProfile().extract);
  assert.equal(result.evidence.description?.source_kind, 'wikipedia');
});

check('merge: wikidata description is last resort', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.description, 'American robotics company');
  assert.equal(result.evidence.description?.source_url, 'https://www.wikidata.org/wiki/Q37156');
});

check('merge: SEC industry beats site and wikidata', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.industry, 'Retail-Catalog & Mail-Order Houses');
  assert.equal(result.evidence.industry?.source_kind, 'sec_edgar');
});

check('merge: site industry beats wikidata when SEC is absent', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.industry, 'Manufacturing');
  assert.equal(result.evidence.industry?.source_kind, 'official_site');
});

check('merge: existing industry is kept', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ industry: 'Industrial Automation' }),
    sec: secProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.fields.industry, 'Industrial Automation');
  assert.equal(result.patch.industry, undefined);
});

check('merge: SEC employees beat wikidata', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.employees, 1525000);
  assert.equal(result.evidence.employees?.source_kind, 'sec_edgar');
});

check('merge: wikidata employees used without SEC', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.employees, 420);
  assert.equal(result.evidence.employees?.source_kind, 'wikidata');
});

check('merge: size_band is derived from the official employee count', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  // SEC fixture: 1,525,000 employees → 10000+；不采用官网的 201-500
  assert.equal(result.patch.size_band, '10000+');
});

check('merge: site size_band fills only when employees are empty', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.size_band, '201-500');
  assert.equal(result.evidence.size_band?.source_kind, 'official_site');
});

check('merge: hq uses SEC address country, not the incorporation state code', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.hq_country, 'United States');
  assert.equal(result.evidence.hq_country?.source_kind, 'sec_edgar');
});

check('merge: hq stays empty when SEC only knows a foreign address', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile({ hqCountry: null, stateOfIncorporation: 'X0' }),
    now: FIXED_NOW,
  });
  assert.equal(result.fields.hq_country, null);
  assert.equal(result.patch.hq_country, undefined);
});

check('merge: existing hq_country is not overwritten by SEC', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ hq_country: 'Germany' }),
    sec: secProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.fields.hq_country, 'Germany');
  assert.equal(result.patch.hq_country, undefined);
});

check('merge: hq falls back to wikidata P17', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.hq_country, 'United States');
  assert.equal(result.evidence.hq_country?.source_kind, 'wikidata');
});

check('merge: website filled from wikidata P856', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, 'https://www.acme.com/');
  assert.equal(result.evidence.website?.source_kind, 'wikidata');
});

check('merge: derived website is upgraded to P856', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ website: 'https://careers.acmerobotics.com/' }),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, 'https://www.acme.com/');
});

check('merge: manual website is never overwritten', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ website: 'https://hand-written.example.org/company' }),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, undefined);
  assert.equal(result.fields.website, 'https://hand-written.example.org/company');
});

check('merge: website derived from domain when no P856', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, 'https://acmerobotics.com/');
});

check('merge: careers subdomain collapses to the registrable domain', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ name: 'IBM', domain: 'careers.ibm.com' }),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, 'https://ibm.com/');
});

check('merge: ATS domain never becomes a website', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ name: 'Acme Robotics', domain: 'boards.greenhouse.io' }),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, undefined);
  assert.equal(result.fields.website, null);
});

check('merge: enterprise ATS host (avature) never becomes a website', () => {
  // 12-10 生产实测：McKinsey 的 domain 是 mckinsey.avature.net，曾推出 https://avature.net/
  const result = mergeCompanyProfile({
    company: baseCompany({ name: 'McKinsey & Company', domain: 'mckinsey.avature.net' }),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.website, undefined);
  assert.equal(result.fields.website, null);
});

