import assert from 'node:assert/strict';
import {
  cleanJobLocation,
  extractDescriptionHeaderLocation,
  extractWorkdayUrlLocation,
  stripLocationHtml,
} from '@/lib/job-location';
import {
  detectMarketDecision,
  isAllowedTargetCountryCode,
  isTargetMarketAllowed,
  regionFilterMode,
} from '@/lib/job-region-scope';
import { normalizeCompanyName } from '@/lib/job-company-name';
import {
  blockLocalServiceEnabled,
  isBlockedAggregatorSource,
  isNonWhiteCollarLocalServiceCompany,
} from '@/lib/job-aggregator-filter';
import { cleanPlainJobText } from '@/lib/job-content';
import { normalizeFeedItem, normalizeSkipReason, type JobsFeedItem } from '@/lib/jobs-feed';

let passed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  assert.equal(actual, expected, msg);
  passed += 1;
}
function ok(cond: unknown, msg: string) {
  assert.ok(cond, msg);
  passed += 1;
}

// 1. HTML tag & entity stripping in locations + placeholder preservation in titles
eq(
  stripLocationHtml('Resende</span> - <span class="region">RJ, BR, Brazil'),
  'Resende - RJ, BR, Brazil',
  'strips leaked Teamtailor span tags',
);
eq(
  cleanJobLocation('Resende</span> - <span class="region">RJ, BR, Brazil'),
  'Resende - RJ, BR, Brazil',
  'cleanJobLocation strips HTML tags',
);
eq(
  cleanJobLocation('London &amp; Remote&#x27;s Hub'),
  "London & Remote's Hub",
  'cleanJobLocation decodes entities',
);
eq(
  cleanPlainJobText('<insert your dream job here>'),
  '<insert your dream job here>',
  'preserves intentional Ashby angle-bracket placeholder titles',
);
eq(
  cleanPlainJobText('Senior Engineer &amp; Architect&nbsp;II'),
  'Senior Engineer & Architect II',
  'decodes HTML entities in job titles',
);

// 2. Workday "N Locations" URL + JD header location rescue
eq(
  extractWorkdayUrlLocation('https://capitalone.wd12.myworkdayjobs.com/capital_one/job/Baton-Rouge-LA/Full-Time-Branch-Ambassador_R123'),
  'Baton Rouge, LA',
  'rescues US city+state from Workday URL',
);
eq(
  extractWorkdayUrlLocation('https://jj.wd5.myworkdayjobs.com/jj/job/Aachen-North-Rhine-Westphalia-Germany/Commercial-Lead_R1'),
  'Aachen, North Rhine-Westphalia, Germany',
  'rescues Germany location from Workday URL',
);
eq(
  extractWorkdayUrlLocation('https://ngc.wd1.myworkdayjobs.com/Northrop_Grumman_External_Site/job/Australia-Amberley/Engineer_R1'),
  'Amberley, Australia',
  'rescues leading-country Australia from Workday URL',
);
eq(
  extractWorkdayUrlLocation('https://micron.wd1.myworkdayjobs.com/External/job/Bengaluru-India/Engineer_JR1'),
  'Bengaluru, India',
  'rescues India from Workday URL so market gate rejects it',
);
eq(
  extractWorkdayUrlLocation('https://salesforce.wd12.myworkdayjobs.com/External_Career_Site/job/Argentina---Buenos-Aires/AE_JR1'),
  'Argentina, Buenos Aires',
  'rescues Argentina from triple-dash Workday URL',
);
eq(
  extractWorkdayUrlLocation('https://abbott.wd5.myworkdayjobs.com/abbottcareers/job/Belgium---Flemish-Brabant---Zaventem/Engineer_1'),
  'Belgium, Flemish Brabant, Zaventem',
  'rescues Belgium from triple-dash Workday URL',
);
eq(
  extractWorkdayUrlLocation('https://globalhr.wd5.myworkdayjobs.com/rec_rtx_ext_gateway/job/AU-NSW-MACQUARIE-PARK-12--1/Eng_1'),
  'Macquarie Park, NSW, Australia',
  'rescues coded Workday AU site prefix',
);
eq(
  extractDescriptionHeaderLocation('Location: Chennai, Tamil Nadu, India Job ID: R0108077 Date Posted: 2026-01-07'),
  'Chennai, Tamil Nadu, India',
  'extracts explicit Location: header from Hitachi JD',
);
eq(
  extractDescriptionHeaderLocation('Location: Cheonan-si, Chungcheongnam-do, Republic of Korea Job ID: R0153565'),
  'Cheonan-si, Chungcheongnam-do, Republic of Korea',
  'extracts Korea Location: header from JD',
);

// 3. D11 Target Market Whitelist (US/CA, Europe incl. CEE excl. RU/BY, AU/NZ, JP/KR/SG/HK/TW)
eq(regionFilterMode({ JOBS_FEED_REGION_FILTER: 'market' }), 'market', 'parses market mode');
for (const allowCc of ['US', 'CA', 'GB', 'DE', 'FR', 'NL', 'PL', 'RO', 'CZ', 'HU', 'UA', 'EE', 'AU', 'NZ', 'JP', 'KR', 'SG', 'HK', 'TW']) {
  ok(isAllowedTargetCountryCode(allowCc), `allows target country ${allowCc}`);
}
for (const denyCc of ['CN', 'IN', 'BR', 'MX', 'CO', 'AR', 'MY', 'PH', 'VN', 'TH', 'ID', 'AE', 'IL', 'SA', 'ZA', 'NG', 'EG', 'RU', 'BY']) {
  ok(!isAllowedTargetCountryCode(denyCc), `blocks excluded country ${denyCc}`);
}
eq(detectMarketDecision({ location: 'Warsaw, Poland' }), 'allow', 'allows CEE Poland');
eq(detectMarketDecision({ location: 'Taipei, Taiwan, China' }), 'allow', 'allows Taiwan even with China suffix');
eq(detectMarketDecision({ location: 'Hong Kong, China' }), 'allow', 'allows Hong Kong even with China suffix');
eq(detectMarketDecision({ location: 'Shanghai, China' }), 'reject', 'rejects Mainland China');
eq(detectMarketDecision({ location: 'Beijing', country: 'CN' }), 'reject', 'rejects CN Mainland');
eq(detectMarketDecision({ location: 'Bengaluru, Karnataka, India' }), 'reject', 'rejects India');
eq(detectMarketDecision({ location: 'Indianapolis, IN', country: 'US' }), 'allow', 'allows Indianapolis, IN (US state)');
eq(detectMarketDecision({ location: 'São Paulo, Brazil' }), 'reject', 'rejects Brazil');
eq(detectMarketDecision({ location: 'LATAM' }), 'reject', 'rejects LATAM');
eq(detectMarketDecision({ location: 'Melaka' }), 'reject', 'rejects Malaysia Melaka');
eq(detectMarketDecision({ location: 'DLF CYBERCITY 12B' }), 'reject', 'rejects India office DLF Cybercity');
eq(
  detectMarketDecision({
    location: '10 Locations',
    jobUrl: 'https://micron.wd1.myworkdayjobs.com/External/job/Bengaluru-India/Eng_1',
  }),
  'reject',
  'rejects Workday 10 Locations whose URL points to Bengaluru, India',
);
eq(
  detectMarketDecision({
    location: '10 Locations',
    jobUrl: 'https://jj.wd5.myworkdayjobs.com/jj/job/Aachen-North-Rhine-Westphalia-Germany/Role_1',
  }),
  'allow',
  'allows Workday 10 Locations whose URL points to Germany',
);
eq(detectMarketDecision({ location: 'Remote' }), 'unknown', 'pure Remote is unknown');
ok(isTargetMarketAllowed({ location: 'Remote' }), 'pure Remote allowed for direct employers');

// 4. Dirty company name restoration (with and without sourceKey)
eq(normalizeCompanyName('Work at Samsara: Apply to open roles today'), 'Samsara', 'normalizes Work at Samsara');
eq(normalizeCompanyName('Find your role: Open positions at Nebius'), 'Nebius', 'normalizes Nebius tagline');
eq(normalizeCompanyName('Experience ownership, impact, and recognition at Fivetran'), 'Fivetran', 'normalizes Fivetran tagline');
eq(normalizeCompanyName('Open Positions - FanDuel'), 'FanDuel', 'normalizes Open Positions - FanDuel');
eq(normalizeCompanyName('Precisely International Jobs - Want to join our team? See job openings'), 'Precisely', 'normalizes Precisely');
eq(normalizeCompanyName('Cockroach Labs - Open positions.'), 'Cockroach Labs', 'normalizes Cockroach Labs');
eq(normalizeCompanyName('Epirus Open Roles: Direct Your Energy'), 'Epirus', 'normalizes Epirus');
eq(normalizeCompanyName('Jobs in Trading, Quant & Tech', 'greenhouse:optiverus'), 'Optiver', 'resolves Optiver via source_key');
eq(normalizeCompanyName('Current vacancies', 'greenhouse:thirdbridge'), 'Third Bridge', 'resolves Third Bridge via source_key');
eq(normalizeCompanyName('Poland and Central-Eastern Europe', 'greenhouse:xebiacee'), 'Xebia', 'resolves Xebia via source_key');

// 5. D12 Local service / non-white-collar filter (zero false positives)
eq(blockLocalServiceEnabled({}), true, 'local service block enabled by default');
eq(blockLocalServiceEnabled({ JOBS_BLOCK_LOCAL_SERVICE: 'false' }), false, 'rollback flag disables local service block');
for (const localCo of [
  'BAYADA Home Health Care',
  'EoS Fitness',
  'Veterinary Emergency Group',
  'Dental365',
  'Bone Dry Roofing',
  'Hiller Plumbing, Heating, Cooling & Electrical',
  'Lansing School District',
  'Sud Stop Car Wash',
  'Store Space Self Storage',
  'Tierärztliche Klinik Oberhaching Partnerschaftsgesellschaft',
]) {
  ok(isNonWhiteCollarLocalServiceCompany(localCo), `blocks non-white-collar local service: ${localCo}`);
}
for (const keepCo of [
  'LightForce Orthodontics',
  'Stryker',
  'Johnson & Johnson',
  'Medtronic',
  'Pfizer',
  'Google',
  'Apple',
  'Genius Sports',
  'Optiver',
]) {
  ok(!isNonWhiteCollarLocalServiceCompany(keepCo), `preserves white-collar/medtech employer: ${keepCo}`);
}
ok(
  isBlockedAggregatorSource({ company: 'Genius Sports', sourceKey: 'greenhouse:geniussportssn' }),
  'blocks gig Statistician Network board via sourceKey without blocking Genius Sports corporate',
);

// 6. End-to-end feed item normalization under JOBS_FEED_REGION_FILTER=market
const prevRegionFilter = process.env.JOBS_FEED_REGION_FILTER;
try {
  process.env.JOBS_FEED_REGION_FILTER = 'market';

  const optiverItem: JobsFeedItem = {
    id: 'opt-1',
    external_job_id: 'opt-1',
    source_key: 'greenhouse:optiverus',
    title: 'Quantitative Trader &amp; Researcher',
    company_name: 'Jobs in Trading, Quant & Tech',
    source_url: 'https://job-boards.greenhouse.io/optiverus/jobs/1',
    location: 'Chicago, IL, United States',
    country: 'United States',
    description: 'Trade global markets.',
    status: 'open',
  };
  const normOptiver = normalizeFeedItem(optiverItem);
  ok(normOptiver !== null, 'accepts US Optiver job in market mode');
  eq(normOptiver?.company, 'Optiver', 'restores Optiver company name on ingest');
  eq(normOptiver?.title, 'Quantitative Trader & Researcher', 'decodes title HTML entity on ingest');

  const workdayRescueItem: JobsFeedItem = {
    id: 'wd-1',
    external_job_id: 'wd-1',
    source_key: 'workday:jj',
    title: 'Commercial Strategy Lead',
    company_name: 'Johnson & Johnson',
    source_url: 'https://jj.wd5.myworkdayjobs.com/jj/job/Aachen-North-Rhine-Westphalia-Germany/Commercial-Strategy-Lead_R1',
    location: '10 Locations',
    description: 'Lead EU strategy.',
    status: 'open',
  };
  const normWd = normalizeFeedItem(workdayRescueItem);
  ok(normWd !== null, 'rescues and accepts Workday Germany 10 Locations job');
  eq(normWd?.region, 'Aachen, North Rhine-Westphalia, Germany', 'stores rescued Workday location instead of 10 Locations');

  const indiaItem: JobsFeedItem = {
    id: 'in-1',
    external_job_id: 'in-1',
    source_key: 'greenhouse:stripe',
    title: 'Software Engineer',
    company_name: 'Stripe',
    source_url: 'https://stripe.com/jobs/1',
    location: 'Bengaluru, India',
    country: 'India',
    description: 'Build payments.',
    status: 'open',
  };
  eq(normalizeFeedItem(indiaItem), null, 'market mode rejects India job');
  eq(normalizeSkipReason(indiaItem), 'outside_target_region', 'skip reason is outside_target_region');

  const cnItem: JobsFeedItem = { ...indiaItem, id: 'cn-1', location: 'Shanghai, China', country: 'China' };
  eq(normalizeFeedItem(cnItem), null, 'market mode rejects Mainland China job');

  const twItem: JobsFeedItem = { ...indiaItem, id: 'tw-1', location: 'Taipei, Taiwan', country: 'Taiwan' };
  ok(normalizeFeedItem(twItem) !== null, 'market mode accepts Taiwan job');

  // Stage U4-4 regression cases: 2-letter state codes & building names MUST NOT override explicit non-target countries
  for (const [loc, label] of [
    ['Ahmedabad, GJ, IN, 380015, India', 'EY India with , IN,'],
    ['AHMEDABAD, IN, India', 'IBM India with , IN,'],
    ['Jakarta, ID, 12190, Indonesia', 'EY Indonesia with , ID,'],
    ['Lima, PE, 15073, Peru', 'EY Peru with , PE,'],
    ['Bogotá D.C., Bogotá D.C., CO, 110111, Colombia', 'EY Colombia with , CO,'],
    ['Buenos Aires, CABA, AR, 1002, Argentina', 'EY Argentina with , AR,'],
    ['AlKhobar, SA, 31952, Saudi Arabia', 'EY Saudi Arabia with , SA,'],
    ['Blumenau, SC, BR, 89010-204, Brazil', 'EY Brazil with , SC,'],
    ['Hyderabad - Phoenix Aquila, India', 'Micron India with Phoenix building'],
    ['Tecate Baja, California, Mexico', 'Baja California Mexico'],
    ['Cabo San Lucas Baja California Sur Mexico', 'Baja California Sur Mexico'],
    ['North America/MEX/Apodaca- Nidec Mexico', 'Nidec North America/MEX'],
    ['Albania, Colombia', 'Albania town in Colombia'],
    ['Montenegro, Rio Grande do Sul, Brazil', 'Montenegro town in Brazil'],
    ['PERSIARAN IRC 2, IOI RESORT CITY: PUTRAJAYA', 'Putrajaya Malaysia'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'reject', `U4-4 rejects ${label}`);
  }
  for (const [loc, label] of [
    ['Indianapolis, IN', 'US Indianapolis, IN'],
    ['Bloomington, IN, US', 'US Bloomington, IN'],
    ['Boise, ID', 'US Boise, ID'],
    ['Denver, CO', 'US Denver, CO'],
    ['Albuquerque, New Mexico', 'US New Mexico'],
    ['Hsinchu, Taiwan, China', 'Taiwan, China'],
    ['Kowloon-Kowloon-China-Hong Kong (SAR)', 'Hong Kong, China'],
    ['Atlanta-Georgia-United States of America', 'US Georgia'],
    ['GYEONGGI-DO (Seoul), Dominican Republic', 'Korea Gyeonggi-do'],
    ['Singapore, Singapore; Kuala Lumpur, Malaysia', 'multi-country with explicit Singapore'],
    ['Santiago de Compostela, Spain', 'Spain Santiago de Compostela'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'allow', `U4-4 allows ${label}`);
  }
  eq(stripLocationHtml('Posted: Mar 17, 2026'), '', 'U4-4 strips bogus Avature Posted: date location');
  ok(isBlockedAggregatorSource({ company: 'Merge API Integration Sandbox', sourceKey: 'greenhouse:mergeapiintegrationsandbox' }), 'U4-4 blocks sandbox board');
  ok(isBlockedAggregatorSource({ company: 'BoxLunch & Hot Topic', sourceKey: 'lever:boxlunch' }), 'U4-4 blocks retail mall chain');
  ok(isBlockedAggregatorSource({ company: 'Centria Autism', sourceKey: 'greenhouse:centriaautism' }), 'U4-4 blocks ABA clinic');
  ok(!isBlockedAggregatorSource({ company: 'UnitedHealth Group' }), 'U4-4 preserves UnitedHealth Group');

  // Stage U4-5 regression cases: alias normalization + sandbox/local-service blocking + flagship preservation
  eq(normalizeCompanyName('DoorDash Canada', 'greenhouse:doordashcanada'), 'DoorDash', 'U4-5 normalizes DoorDash Canada');
  eq(normalizeCompanyName('AlphaSights Campus Recruiting', 'greenhouse:alphasightsresumedrop'), 'AlphaSights', 'U4-5 normalizes AlphaSights');
  eq(normalizeCompanyName('DRW Montreal', 'greenhouse:drwfr'), 'DRW', 'U4-5 normalizes DRW Montreal');
  eq(normalizeCompanyName('bol.com EN', 'greenhouse:bolcomen'), 'bol.com', 'U4-5 normalizes bol.com EN');
  eq(normalizeCompanyName('Revlon Corporate', 'greenhouse:revloncorporate'), 'Revlon', 'U4-5 normalizes Revlon Corporate');
  eq(normalizeCompanyName('Walleye Capital Full Time', 'greenhouse:walleyecapital-external-fulltime'), 'Walleye Capital', 'U4-5 normalizes Walleye Capital');
  ok(isBlockedAggregatorSource({ company: 'ThoughtWorks_new', sourceKey: 'greenhouse:abc' }), 'U4-5 blocks ThoughtWorks_new test board');
  ok(isBlockedAggregatorSource({ company: 'LinkedIn Partner Sandbox - RSC testing', sourceKey: 'lever:linkedin' }), 'U4-5 blocks LinkedIn sandbox');
  ok(isBlockedAggregatorSource({ company: 'Heart + Paw', sourceKey: 'greenhouse:heartpaw' }), 'U4-5 blocks Heart + Paw pet grooming');
  ok(isBlockedAggregatorSource({ company: 'Absolute International Security', sourceKey: 'greenhouse:absolutesecurityintl' }), 'U4-5 blocks security guards');
  ok(isBlockedAggregatorSource({ company: 'Carelinks ABA', sourceKey: 'lever:carelinks-aba' }), 'U4-5 blocks Carelinks ABA');
  ok(isBlockedAggregatorSource({ company: 'Charles Hurst', sourceKey: 'greenhouse:charleshurst' }), 'U4-5 blocks auto dealership');
  ok(!isBlockedAggregatorSource({ company: 'Skild AI', sourceKey: 'greenhouse:skildai-careers' }), 'U4-5 preserves Skild AI');
  ok(!isBlockedAggregatorSource({ company: 'Huntress Labs', sourceKey: 'greenhouse:huntress' }), 'U4-5 preserves Huntress Labs');
  ok(!isBlockedAggregatorSource({ company: 'Aledade PBC', sourceKey: 'lever:aledade' }), 'U4-5 preserves Aledade PBC');
  ok(!isBlockedAggregatorSource({ company: 'Optiver', sourceKey: 'greenhouse:optiverus' }), 'U4-5 preserves real Optiver');

  // Stage U5-4 regression cases: glued camelCase/underscore non-target leaks, US city guards, & non-white-collar boards
  for (const [loc, label] of [
    ['ShanghaiCHN', 'glued ShanghaiCHN'],
    ['Shenzhen_OLD', 'underscore Shenzhen_OLD'],
    ['Shanghai_Tianshan', 'underscore Shanghai_Tianshan'],
    ['INDPune', 'glued INDPune'],
    ['BangaloreIND', 'glued BangaloreIND'],
    ['IndiaMaharashtraPune411014', 'glued IndiaMaharashtraPune'],
    ['Home, MobileIndia', 'glued MobileIndia'],
    ['VietnamDa Nang', 'glued VietnamDa Nang'],
    ['UAEDubai', 'glued UAEDubai'],
    ['Sao PauloBRA', 'glued Sao PauloBRA'],
    ['MexicoMEX', 'glued MexicoMEX'],
    ['PHL_REMOTE_Pasig', 'underscore PHL_REMOTE_Pasig'],
    ['Abidjan, Côte d’Ivoire', 'Ivory Coast Abidjan'],
    ['Palestine Rawabi', 'Palestine Rawabi'],
    ['BRA Barueri', 'Brazil Barueri'],
    ['GOIANIA', 'Brazil Goiania'],
    ['Bataan, Manulife Chinabank Life Assuance Corporation (MCBL)', 'Philippines Manulife Chinabank'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'reject', `U5-4 rejects ${label}`);
  }
  for (const [loc, label] of [
    ['Client Site - USA - UT - West Jordan - 6835', 'US West Jordan, UT (not Jordan)'],
    ['NA-US-DE-PENCADER, United States', 'DuPont US (not Namibia NA)'],
    ['Rio Rancho, NM', 'US Rio Rancho, NM'],
    ['Alexandria, VA', 'US Alexandria, VA'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'allow', `U5-4 preserves ${label}`);
  }
  ok(isBlockedAggregatorSource({ company: 'Ouihelp', sourceKey: 'greenhouse:ouihelp' }), 'U5-4 blocks Ouihelp home aides');
  ok(isBlockedAggregatorSource({ company: 'Pulse Healthcare', sourceKey: 'greenhouse:pulse' }), 'U5-4 blocks Pulse Healthcare locums');
  ok(isBlockedAggregatorSource({ company: 'Coupang', sourceKey: 'greenhouse:coupanginternal' }), 'U5-4 blocks Coupang internal duplicate board');
  ok(!isBlockedAggregatorSource({ company: 'Coupang', sourceKey: 'greenhouse:coupang' }), 'U5-4 preserves public Coupang board');

  const bayadaItem: JobsFeedItem = {
    id: 'bay-1',
    external_job_id: 'bay-1',
    source_key: 'greenhouse:bayada',
    title: 'Home Health Aide',
    company_name: 'BAYADA Home Health Care',
    source_url: 'https://job-boards.greenhouse.io/bayada/jobs/1',
    location: 'Philadelphia, PA, United States',
    country: 'United States',
    description: 'Caregiver.',
    status: 'open',
  };
  eq(normalizeFeedItem(bayadaItem), null, 'rejects BAYADA Home Health Care');
  eq(normalizeSkipReason(bayadaItem), 'blocked_aggregator', 'skip reason is blocked_aggregator');

  // Stage U6-5 regression cases: SuccessFactors ", CN/TH/BR/MX/..." ISO codes,
  // unknown-location URL/title China detection, and polluted-description ingest stripping.
  for (const [loc, label] of [
    ['Pinghu, CN, 314200', 'SuccessFactors Pinghu, CN'],
    ['Anting, CN, 201805', 'SuccessFactors Anting, CN'],
    ['Taicang, CN, 215400', 'SuccessFactors Taicang, CN'],
    ['Chonburi, TH, 20110', 'SuccessFactors Chonburi, TH'],
    ['Oragadam, IN, 602105', 'SuccessFactors India 6-digit PIN'],
    ['Sorocaba, BR, 18087', 'SuccessFactors Sorocaba, BR'],
    ['Saltillo, MX, 25000', 'SuccessFactors Saltillo, MX'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'reject', `U6-5 rejects ${label}`);
  }
  eq(
    detectMarketDecision({
      location: 'unknown',
      title: '模具DMG车铣操机员（太仓）',
      jobUrl: 'https://jobs.schaeffler.com/job/Taicang-%E6%A8%A1%E5%85%B7-215400/1469308833/',
    }),
    'reject',
    'U6-5 rejects unhydrated Taicang China SuccessFactors job via title/URL',
  );
  eq(
    detectMarketDecision({
      location: 'unknown',
      title: 'Service Commercial Professional',
      jobUrl: 'https://careers.vestas.com/job/Mexico-City-Service-Commercial-Professional/1459984733/',
    }),
    'reject',
    'U6-5 rejects unhydrated Mexico City SuccessFactors job via URL slug',
  );
  eq(
    detectMarketDecision({ location: 'Hong Kong, CN' }),
    'allow',
    'U6-5 preserves Hong Kong, CN',
  );
  eq(
    detectMarketDecision({ location: 'Taipei, CN' }),
    'allow',
    'U6-5 preserves Taipei, CN',
  );
  eq(
    detectMarketDecision({ location: 'Indianapolis, IN, 46204' }),
    'allow',
    'U6-5 preserves 5-digit US ZIP Indianapolis, IN',
  );
  for (const [loc, label] of [
    ['Boston, MA', 'US Massachusetts MA'],
    ['Cambridge, MA, 02139', 'US Cambridge MA'],
    ['Phoenix, AZ', 'US Arizona AZ'],
    ['Munich, BY, DE, 80331', 'Germany Bavaria BY'],
    ['Jena, TH, DE, 07743', 'Germany Thuringia TH'],
    ['Cuneo, CN, IT, 12100', 'Italy Cuneo CN'],
    ['Brindisi, BR, IT, 72100', 'Italy Brindisi BR'],
  ]) {
    eq(detectMarketDecision({ location: loc }), 'allow', `U6-5 preserves ${label}`);
  }
  const pollutedSfItem: JobsFeedItem = {
    id: 'sf-polluted-1',
    external_job_id: 'sf-polluted-1',
    source_key: 'successfactors:engie',
    title: 'Software Engineer',
    company_name: 'Engie',
    source_url: 'https://jobs.engie.com/job/Paris-Software-Engineer/123456/',
    location: 'Paris, France',
    country: 'France',
    description: 'Software Engineer Détails du poste | ENGIE\nPasser au contenu principal\nNous utilisons des cookies pour améliorer votre expérience.',
    status: 'open',
  };
  const normPolluted = normalizeFeedItem(pollutedSfItem);
  ok(normPolluted !== null, 'keeps valid France job even when upstream description is polluted');
  eq(normPolluted?.description, null, 'U6-5 strips polluted cookie/nav shell description at ingest');
} finally {
  if (prevRegionFilter === undefined) delete process.env.JOBS_FEED_REGION_FILTER;
  else process.env.JOBS_FEED_REGION_FILTER = prevRegionFilter;
}

console.log(`test-u1-job-hygiene: ${passed}/${passed} assertions passed`);
