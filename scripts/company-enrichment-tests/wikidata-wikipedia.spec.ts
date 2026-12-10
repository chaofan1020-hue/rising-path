/**
 * Wikidata 门控/映射 + Wikipedia summary（离线）。
 */
import wikidataFixture from '../../fixtures/company-enrichment/wikidata.json';
import wikipediaFixture from '../../fixtures/company-enrichment/wikipedia.json';

import {
  buildNameVariants,
  claimItemIds,
  claimQuantity,
  claimStrings,
  commonsFileUrl,
  isOrganizationEntity,
  mapSearchResponse,
  mapSummary,
  mapWikidataEntity,
  matchSearchCandidates,
  matchSearchHit,
  pickOrganizationCandidate,
  pickOrganizationByWebsite,
  pickVariantCandidates,
  type WikidataEntity,
  type WikidataSearchHit,
} from '../../src/lib/company-enrichment';
import { assert, check } from './harness';

const labels: Record<string, string> = {};
for (const [qid, value] of Object.entries(wikidataFixture.labels.entities)) {
  labels[qid] = (value as { labels: { en: { value: string } } }).labels.en.value;
}

const ibmEntity = wikidataFixture.entities.Q37156 as unknown as WikidataEntity;
const search = wikidataFixture.search;

check('wikidata: search response mapping', () => {
  const hits = mapSearchResponse(search.ibm);
  assert.equal(hits[0]?.id, 'Q37156');
  assert.deepEqual(hits[0]?.aliases, ['International Business Machines', 'Big Blue']);
});

check('wikidata: exact label match', () => {
  assert.equal(matchSearchHit(mapSearchResponse(search.ibm), 'IBM')?.id, 'Q37156');
});

check('wikidata: alias match', () => {
  assert.equal(matchSearchHit(mapSearchResponse(search.ibm), 'International Business Machines')?.id, 'Q37156');
});

check('wikidata: prefix-only candidate is not accepted', () => {
  const onlyBuilding = mapSearchResponse(search.ibm).filter((hit) => hit.id === 'Q2325382');
  assert.equal(matchSearchHit(onlyBuilding, 'IBM'), null);
});

check('wikidata: ambiguous names are dropped', () => {
  assert.equal(matchSearchHit(mapSearchResponse(search.ambiguous), 'Acme'), null);
});

check('wikidata: non-exact search results are dropped', () => {
  assert.equal(matchSearchHit(mapSearchResponse(search.noExact), 'Acme'), null);
});

check('wikidata: P31 gate rejects human', () => {
  const human = wikidataFixture.entities.Q98765 as unknown as WikidataEntity;
  assert.equal(isOrganizationEntity(human, labels), false);
  assert.equal(mapWikidataEntity(human, labels), null);
});

check('wikidata: P31 gate rejects university', () => {
  const university = wikidataFixture.entities.Q44444 as unknown as WikidataEntity;
  assert.equal(isOrganizationEntity(university, labels), false);
});

check('wikidata: P31 whitelist accepts business', () => {
  assert.equal(isOrganizationEntity(ibmEntity, labels), true);
});

check('wikidata: entity mapping (description/industry/employees/hq)', () => {
  const mapped = mapWikidataEntity(ibmEntity, labels);
  assert.ok(mapped);
  assert.equal(mapped.qid, 'Q37156');
  assert.equal(mapped.description, 'American multinational technology company');
  assert.deepEqual(mapped.industries, ['information technology']);
  assert.equal(mapped.employees, 282200);
  assert.equal(mapped.hqCountry, 'United States');
});

check('wikidata: entity mapping (website/listed/ticker/exchange/sitelink)', () => {
  const mapped = mapWikidataEntity(ibmEntity, labels);
  assert.ok(mapped);
  assert.equal(mapped.sourceUrl, 'https://www.wikidata.org/wiki/Q37156');
  assert.equal(mapped.website, 'https://www.ibm.com/');
  assert.equal(mapped.listedStatus, 'public');
  assert.equal(mapped.ticker, 'IBM');
  assert.equal(mapped.exchange, 'New York Stock Exchange');
  assert.equal(mapped.enwikiTitle, 'IBM');
});

check('wikidata: P154 logo becomes commons URL only', () => {
  const mapped = mapWikidataEntity(ibmEntity, labels);
  assert.ok(mapped);
  assert.equal(mapped.logoUrls.length, 1);
  assert.equal(mapped.logoUrls[0], commonsFileUrl('IBM logo.svg'));
  assert.ok(mapped.logoUrls[0].includes('Special:FilePath'));
});

check('wikidata: raw claim helpers', () => {
  assert.deepEqual(claimItemIds(ibmEntity, 'P31'), ['Q4830453']);
  assert.equal(claimQuantity(ibmEntity, 'P1128'), 282200);
  assert.deepEqual(claimStrings(ibmEntity, 'P856'), ['https://www.ibm.com/']);
});

check('wikidata: no P414 means no listed status evidence', () => {
  const noExchange: WikidataEntity = {
    id: 'Q999',
    claims: ibmEntity.claims?.P31 ? { P31: ibmEntity.claims.P31 } : {},
  };
  assert.equal(mapWikidataEntity(noExchange, labels)?.listedStatus, null);
});

/* ------------------------------- 同名候选 + P31 门控（IBM 类问题的回归） */

function entityWith(id: string, classQids: string[]): WikidataEntity {
  return {
    id,
    claims: {
      P31: classQids.map((qid) => ({
        rank: 'normal',
        mainsnak: {
          snaktype: 'value',
          datavalue: { value: { 'entity-type': 'item', id: qid }, type: 'wikibase-entityid' },
        },
      })),
    },
  };
}

function hitsOf(pairs: Array<{ id: string; label: string }>): WikidataSearchHit[] {
  return pairs.map(({ id, label }) => ({ id, label, description: null, aliases: [] }));
}

const CLASS_LABELS: Record<string, string> = {
  Q4830453: 'business',
  Q167037: 'corporation',
  Q515: 'city',
  Q5: 'human',
  Q3918: 'university',
};

check('wikidata: same normalized label keeps company and locality as candidates', () => {
  // 生产实测：IBM 的搜索结果是 Q37156（公司）与 Q70096636（locality），都归一成 ibm
  const hits = hitsOf([
    { id: 'Q37156', label: 'IBM' },
    { id: 'Q70096636', label: 'Ibm' },
  ]);
  assert.equal(matchSearchCandidates(hits, 'IBM').length, 2);
  const entities = {
    Q37156: entityWith('Q37156', ['Q4830453']),
    Q70096636: entityWith('Q70096636', ['Q515']),
  };
  const picked = pickOrganizationCandidate(['Q37156', 'Q70096636'], entities, CLASS_LABELS);
  assert.equal(picked?.id, 'Q37156');
  assert.equal(mapWikidataEntity(picked, CLASS_LABELS)?.qid, 'Q37156');
});

check('wikidata: three same-name candidates, only one organization', () => {
  const entities = {
    Q201: entityWith('Q201', ['Q5']),
    Q202: entityWith('Q202', ['Q515']),
    Q203: entityWith('Q203', ['Q4830453']),
  };
  assert.equal(pickOrganizationCandidate(['Q201', 'Q202', 'Q203'], entities, CLASS_LABELS)?.id, 'Q203');
});

check('wikidata: two organization candidates stay ambiguous', () => {
  const entities = {
    Q301: entityWith('Q301', ['Q4830453']),
    Q302: entityWith('Q302', ['Q167037']),
  };
  assert.equal(pickOrganizationCandidate(['Q301', 'Q302'], entities, CLASS_LABELS), null);
});

check('wikidata: exact-label parent wins over alias-matched subsidiary', () => {
  // 12-10 生产实测：Goldman Sachs 搜索里混着 Goldman Sachs International /
  // Goldman Sachs & Co. LLC，它们靠 alias 命中且都是组织；标签等于公司名的
  // 母公司 Q301 必须胜出，否则会被判成歧义而整家丢掉。
  const entities = {
    Q301: entityWith('Q301', ['Q4830453', 'Q891723']),
    Q302: entityWith('Q302', ['Q4830453']),
  };
  const picked = pickOrganizationCandidate(['Q301', 'Q302'], entities, CLASS_LABELS, new Set(['Q301']));
  assert.equal(picked?.id, 'Q301');
});

check('wikidata: two exact-label organizations stay ambiguous', () => {
  const entities = {
    Q301: entityWith('Q301', ['Q4830453']),
    Q302: entityWith('Q302', ['Q167037']),
  };
  assert.equal(
    pickOrganizationCandidate(['Q301', 'Q302'], entities, CLASS_LABELS, new Set(['Q301', 'Q302'])),
    null,
  );
});

check('wikidata: all non-organization candidates are rejected', () => {
  const entities = {
    Q401: entityWith('Q401', ['Q5']),
    Q402: entityWith('Q402', ['Q3918']),
  };
  assert.equal(pickOrganizationCandidate(['Q401', 'Q402'], entities, CLASS_LABELS), null);
});

check('wikidata: candidate list is capped at 5 with duplicate ids removed', () => {
  const hits = hitsOf([
    { id: 'Q1', label: 'Acme' },
    { id: 'Q2', label: 'ACME' },
    { id: 'Q3', label: 'Acme' },
    { id: 'Q4', label: 'Acme' },
    { id: 'Q5', label: 'Acme' },
    { id: 'Q6', label: 'Acme' },
    { id: 'Q7', label: 'Acme' },
    { id: 'Q1', label: 'Acme' },
  ]);
  const candidates = matchSearchCandidates(hits, 'Acme');
  assert.equal(candidates.length, 5);
  assert.equal(new Set(candidates.map((candidate) => candidate.id)).size, 5);
});

check('wikidata: legacy unique-qid matcher still refuses that ambiguity', () => {
  // 保留导出、行为不变：这正是为什么要换成候选 + P31 门控
  const hits = hitsOf([
    { id: 'Q37156', label: 'IBM' },
    { id: 'Q70096636', label: 'Ibm' },
  ]);
  assert.equal(matchSearchHit(hits, 'IBM'), null);
});

/* ------------------------------------------------------------- Wikipedia */

check('wikipedia: summary mapping', () => {
  const mapped = mapSummary(wikipediaFixture.ibm);
  assert.ok(mapped);
  assert.equal(mapped.title, 'IBM');
  assert.equal(mapped.url, 'https://en.wikipedia.org/wiki/IBM');
  assert.ok(mapped.extract?.startsWith('International Business Machines Corporation'));
});

check('wikipedia: disambiguation pages are rejected', () => {
  assert.equal(mapSummary(wikipediaFixture.disambiguation), null);
});

check('wikipedia: missing canonical URL is rejected', () => {
  assert.equal(mapSummary(wikipediaFixture.noContentUrls), null);
});

check('wikipedia: long extract is bounded to 900 chars', () => {
  const mapped = mapSummary(wikipediaFixture.longExtract);
  assert.ok(mapped);
  assert.ok((mapped.extract?.length ?? 0) <= 901);

  const twoSentences = `${'A'.repeat(240)} company operates globally. ${'B'.repeat(240)} builds enterprise software.`;
  const multi = mapSummary({
    type: 'standard',
    title: 'MultiSentence',
    extract: twoSentences,
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/MultiSentence' } },
  });
  assert.ok(multi?.extract);
  assert.equal(multi.extract, twoSentences);

  const overLimit = `${twoSentences} ${'C'.repeat(500)}.`;
  const capped = mapSummary({
    type: 'standard',
    title: 'OverLimit',
    extract: overLimit,
    content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/OverLimit' } },
  });
  assert.ok(capped?.extract);
  assert.ok(capped.extract.length <= 901);
  assert.equal(capped.extract, twoSentences);
});

/* ------------------------------------------- 名字变体补召回（12-10 生产缺口） */

check('wikidata variant: builds legal-suffix variants for a short name', () => {
  const variants = buildNameVariants('Snowflake');
  assert.deepEqual(variants.slice(0, 4), [
    'Snowflake Inc',
    'Snowflake Inc.',
    'Snowflake Corporation',
    'Snowflake Systems',
  ]);
});

check('wikidata variant: parenthetical alias is stripped before suffixing', () => {
  assert.ok(buildNameVariants('RTX (Raytheon)').includes('RTX Inc'));
});

check('wikidata variant: variant count is capped', () => {
  assert.equal(buildNameVariants('State Street', 2).length, 2);
});

check('wikidata variant: empty / too-short names produce nothing', () => {
  assert.deepEqual(buildNameVariants('  '), []);
});

check('wikidata variant: label must equal the variant exactly', () => {
  // 12-10 实测：搜索 "Snowflake Inc" 会同时返回雪花的其他义项
  const hits = hitsOf([
    { id: 'Q1012644', label: 'Snowflake' },        // 镇子
    { id: 'Q550147', label: 'snowflake' },         // 冰晶
    { id: 'Q7608797', label: 'Snowflake Inc.' },   // 公司
  ]);
  const picked = pickVariantCandidates(hits, 'Snowflake Inc');
  assert.deepEqual(picked.map((hit) => hit.id), ['Q7608797']);
});

check('wikidata variant: "State Street Corporation" is not matched by the street', () => {
  const hits = hitsOf([
    { id: 'Q13461917', label: 'State Street' },
    { id: 'Q2037125', label: 'State Street Corporation' },
  ]);
  assert.deepEqual(pickVariantCandidates(hits, 'State Street Corporation').map((hit) => hit.id), ['Q2037125']);
});

/* ------------------------------------- 官网域名消歧（P856 ↔ companies.domain） */

function orgEntity(id: string, p856: string | null, p31 = 'Q4830453'): WikidataEntity {
  return {
    id,
    claims: {
      P31: [{ mainsnak: { snaktype: 'value', datavalue: { value: { id: p31 } } } }],
      ...(p856 ? { P856: [{ mainsnak: { snaktype: 'value', datavalue: { value: p856 } } }] } : {}),
    },
  };
}

check('wikidata website: unique P856 host match picks the entity', () => {
  // 12-10 实测：Abbott 的实体标签是 "Abbott Laboratories"，只能靠 abbott.com 认出来
  const entities = {
    Q1: orgEntity('Q1', 'https://www.abbott.com/'),
    Q2: orgEntity('Q2', 'https://example.org/'),
  };
  const picked = pickOrganizationByWebsite(['Q1', 'Q2'], entities, 'abbott.com');
  assert.equal(picked?.id, 'Q1');
});

check('wikidata website: hint with scheme and www is normalized', () => {
  const entities = { Q1: orgEntity('Q1', 'https://astrazeneca.com/') };
  assert.equal(pickOrganizationByWebsite(['Q1'], entities, 'https://www.astrazeneca.com/about')?.id, 'Q1');
});

check('wikidata website: two P856 matches are ambiguous', () => {
  const entities = {
    Q1: orgEntity('Q1', 'https://stryker.com/'),
    Q2: orgEntity('Q2', 'https://stryker.com/'),
  };
  assert.equal(pickOrganizationByWebsite(['Q1', 'Q2'], entities, 'stryker.com'), null);
});

check('wikidata website: no P856 match returns null', () => {
  const entities = { Q1: orgEntity('Q1', 'https://acme.com/') };
  assert.equal(pickOrganizationByWebsite(['Q1'], entities, 'rivian.com'), null);
});

check('wikidata website: non-organization with a matching site is rejected', () => {
  // P31 = Q5（human）虽然也有 P856（个人主页），不能当公司
  const entities = { Q1: orgEntity('Q1', 'https://rivian.com/', 'Q5') };
  assert.equal(pickOrganizationByWebsite(['Q1'], entities, 'rivian.com'), null);
});
