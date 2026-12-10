/**
 * 合并层之二：上市状态、官方实体锚点、证据形状、profile_status、最终 patch。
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

check('merge: listed_status becomes public on SEC hit with same-source ticker', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.listed_status, 'public');
  assert.equal(result.patch.ticker, 'AMZN');
  assert.equal(result.patch.exchange, 'Nasdaq');
  assert.equal(result.evidence.listed_status?.source_kind, 'sec_edgar');
  assert.equal(result.evidence.ticker?.source_kind, 'sec_edgar');
});

check('merge: listed_status public via wikidata P414', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.listed_status, 'public');
  assert.equal(result.patch.ticker, 'ACME');
  assert.equal(result.patch.exchange, 'New York Stock Exchange');
});

check('merge: no evidence never writes private', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.fields.listed_status, 'unknown');
  assert.equal(result.patch.listed_status, undefined);
  assert.notEqual(result.patch.listed_status, 'private');
});

check('merge: existing public status and ticker are kept', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ listed_status: 'public', ticker: 'OLD' }),
    sec: secProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.listed_status, undefined);
  assert.equal(result.fields.ticker, 'OLD');
});

check('merge: official entity anchors are recorded', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.wikidata_qid, 'Q37156');
  assert.equal(result.patch.sec_cik, '001018724');
  assert.equal(result.evidence.sec_cik?.source_kind, 'sec_edgar');
});

check('merge: evidence JSON shape', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  const evidence = result.evidence.description;
  assert.ok(evidence);
  assert.deepEqual(Object.keys(evidence).sort(), ['fetched_at', 'source_kind', 'source_url']);
  assert.equal(evidence.fetched_at, FIXED_NOW);
  assert.ok(evidence.source_url.startsWith('https://'));
});

check('merge: existing evidence keys are preserved', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({
      profile_fields: {
        industry: {
          source_kind: 'curated',
          source_url: 'https://curated.example.com/evidence',
          fetched_at: '2026-01-01T00:00:00.000Z',
        },
      },
    }),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.evidence.industry?.source_kind, 'curated');
  assert.equal(result.evidence.description?.source_kind, 'wikidata');
  assert.equal(result.evidence.industry?.fetched_at, '2026-01-01T00:00:00.000Z');
});

check('merge: logo candidate goes to evidence, never logo_url', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.patch.logo_url, undefined);
  assert.ok(result.evidence.logo_candidate?.source_url.includes('commons.wikimedia.org'));
});

check('merge: profile_status ok when description is known', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    wikidata: wikidataProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.profileStatus, 'ok');
  assert.equal(result.patch.profile_status, 'ok');
});

check('merge: profile_status review when only secondary fields', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile({ sicDescription: 'Electronic Computers' }),
    now: FIXED_NOW,
  });
  assert.equal(result.profileStatus, 'review');
  assert.equal(result.patch.profile_status, 'review');
});

check('merge: profile_status is not downgraded from ok', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({ profile_status: 'ok' }),
    sec: secProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.profileStatus, 'ok');
  assert.equal(result.patch.profile_status, undefined);
});

check('merge: never writes missing when nothing was found', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    now: FIXED_NOW,
  });
  assert.equal(result.profileStatus, null);
  assert.equal(result.patch.profile_status, undefined);
  assert.notEqual(result.patch.profile_status, 'missing');
});

check('merge: enrichment_source is the strongest source used', () => {
  const result = mergeCompanyProfile({
    company: baseCompany(),
    sec: secProfile(),
    wikidata: wikidataProfile(),
    wikipedia: wikipediaProfile(),
    site: siteProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.enrichmentSource, 'sec_edgar');
  assert.equal(result.patch.enrichment_source, 'sec_edgar');
});

check('merge: fully populated company produces no patch', () => {
  const result = mergeCompanyProfile({
    company: baseCompany({
      description: 'Existing description.',
      industry: 'Robotics',
      employees: 1200,
      size_band: '1001-5000',
      hq_country: 'United States',
      website: 'https://hand-written.example.org/company',
      listed_status: 'public',
      ticker: 'ACME',
      exchange: 'NYSE',
      wikidata_qid: 'Q37156',
      sec_cik: '001018724',
      profile_status: 'ok',
      profile_source_url: 'https://acme.example.com/about',
      profile_fields: {
        description: {
          source_kind: 'curated',
          source_url: 'https://acme.example.com/about',
          fetched_at: '2026-01-01T00:00:00.000Z',
        },
      },
      enrichment_source: 'sec_edgar',
      enriched_at: '2026-12-01T00:00:00.000Z',
    }),
    sec: secProfile(),
    wikidata: wikidataProfile({ logoUrls: [] }),
    wikipedia: wikipediaProfile(),
    now: FIXED_NOW,
  });
  assert.equal(result.changed, false);
  assert.deepEqual(result.patch, {});
});

check('merge: enriched_at is only written when something changed', () => {
  const changed = mergeCompanyProfile({ company: baseCompany(), wikidata: wikidataProfile(), now: FIXED_NOW });
  assert.equal(changed.patch.enriched_at, FIXED_NOW);
  const unchanged = mergeCompanyProfile({
    company: baseCompany({ website: 'https://hand-written.example.org/company' }),
    now: FIXED_NOW,
  });
  assert.deepEqual(unchanged.patch, {});
});
