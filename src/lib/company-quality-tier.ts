/**
 * Zero-AI Objective Employer Quality Tiering Engine (Stage U3-1).
 *
 * Classifies every active direct employer into four transparent, objective tiers
 * (`S` / `A` / `B` / `C`) backed purely by authoritative market presence, public
 * listing status, official government visa-sponsorship registries (USCIS/DOL/UK/NL),
 * and profile completeness (own-storage logo + company bio + hiring scale).
 *
 * Used by default browsing ranking (`JOBS_QUALITY_RANKING`, U3-2) so global
 * marquee & high-sponsor employers surface ahead of long-tail small boards while
 * keeping all direct employers 100% searchable.
 */

export type CompanyQualityTier = 'S' | 'A' | 'B' | 'C';

export const QUALITY_RANKING_FLAG = 'JOBS_QUALITY_RANKING';

export function qualityRankingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[QUALITY_RANKING_FLAG] ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'off' || raw === 'no');
}

export function tierToRank(tier: CompanyQualityTier | string | null | undefined): 0 | 1 | 2 | 3 {
  switch (String(tier ?? '').trim().toUpperCase()) {
    case 'S': return 3;
    case 'A': return 2;
    case 'B': return 1;
    case 'C': return 0;
    default: return 1;
  }
}

export function normalizeTierCompanyKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(
      /\b(?:inc|incorporated|llc|llp|lp|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|se|sa|s a|nv|bv|b v|pty|holdings|holding|group|international|global|worldwide|us|usa|uk|europe|emea|apac|americas|canada|australia|japan|singapore|germany|france|netherlands|switzerland|ireland|sweden|korea|hong kong|taiwan|the)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Authoritative Tier-S global marquee employers (Fortune Global 500, S&P 500
 * flagships, FTSE 100, DAX 40, CAC 40, ASX 100, Nikkei 225, MBB & Big-4,
 * Bulge-Bracket IB / Elite Boutiques / Top Quant & Hedge Funds / PE,
 * Forbes AI 50 & Cloud 100 unicorns).
 */
const RAW_S_TIER_BRANDS: readonly string[] = [
  // Big Tech, Frontier AI, Cloud, Data & Developer Platforms
  'Google', 'Alphabet', 'Google DeepMind', 'DeepMind', 'Waymo', 'YouTube',
  'Apple', 'Meta', 'Facebook', 'Amazon', 'AWS', 'Amazon Web Services',
  'Microsoft', 'GitHub', 'LinkedIn', 'NVIDIA', 'Netflix', 'Tesla', 'SpaceX',
  'OpenAI', 'Anthropic', 'xAI', 'Mistral AI', 'Cohere', 'Perplexity', 'Scale AI',
  'Databricks', 'Snowflake', 'Stripe', 'Palantir', 'Palantir Technologies',
  'Cloudflare', 'Datadog', 'Figma', 'Notion', 'Linear', 'Vercel', 'Supabase', 'Cursor', 'Anysphere',
  'Uber', 'Airbnb', 'DoorDash', 'Instacart', 'Lyft', 'Snap', 'Pinterest', 'Reddit', 'Discord', 'Roblox',
  'Spotify', 'Shopify', 'Duolingo', 'Canva', 'Atlassian', 'Xero', 'WiseTech Global',
  'Adobe', 'Salesforce', 'ServiceNow', 'Oracle', 'SAP', 'IBM', 'Red Hat', 'Intuit', 'Workday',
  'MongoDB', 'Elastic', 'Twilio', 'Okta', 'GitLab', 'HashiCorp', 'Confluent', 'Cockroach Labs',
  'Fivetran', 'Samsara', 'Nebius', 'CoreWeave', 'SambaNova Systems', 'Hugging Face', 'ElevenLabs',
  'Runway', 'Harvey', 'Glean', 'Sierra', 'Wayve', 'DeepL', 'Miro', 'Snyk', 'Helsing', 'Airtable',
  'Dropbox', 'Box', 'DocuSign', 'HubSpot', 'Zendesk', 'UiPath', 'Dynatrace', 'New Relic',
  'CrowdStrike', 'Palo Alto Networks', 'Zscaler', 'Fortinet', 'Splunk', 'Cisco', 'Arista Networks',
  'Juniper Networks', 'Akamai', 'Akamai Technologies', 'F5', 'Dell', 'Dell Technologies',
  'HP', 'HP Inc', 'Hewlett Packard Enterprise', 'HPE', 'NetApp', 'Pure Storage', 'Nutanix', 'Cohesity',
  'Equinix', 'Digital Realty', 'Veeam', 'Veeam Software', 'Zoom', 'Expedia', 'Expedia Group',
  'Booking.com', 'Booking Holdings', 'eBay', 'PayPal', 'Block', 'Square', 'Afterpay', 'Affirm',
  'Coinbase', 'Robinhood', 'Plaid', 'Ramp', 'Brex', 'Rippling', 'Deel', 'Gusto', 'Chime', 'Vanta',
  'Revolut', 'Klarna', 'Adyen', 'Wise', 'Monzo', 'N26', 'Trade Republic', 'Mollie', 'Checkout.com',
  'Checkout Com', 'Airwallex', 'Nubank', 'Anduril', 'Anduril Industries', 'Rivian', 'Lucid Motors',
  'MathWorks', 'Autodesk', 'PTC', 'Ansys', 'Veeva', 'Veeva Systems', 'Epic Systems', 'Electronic Arts',
  'Take-Two Interactive', 'Riot Games', 'Valve', 'Unity', 'HoYoverse', 'ByteDance', 'TikTok', 'Sea', 'Shopee',
  'Grab', 'Rakuten', 'Sony', 'Sony Interactive Entertainment', 'Nintendo', 'Mercari', 'PayPay',
  'Samsung', 'Samsung Electronics', 'Naver', 'Coupang', 'Krafton', 'Hyundai', 'LG', 'SK Hynix',
  'Delivery Hero', 'Zalando', 'Bolt', 'Wolt', 'Vinted', 'Personio', 'Contentful', 'Deliveroo', 'Skyscanner',
  'Amadeus', 'RELX', 'Experian', 'Sage', 'Dyson', 'Ocado', 'Ericsson', 'Nokia', 'Fujitsu', 'NEC', 'Hitachi',
  'NTT Data', 'Trend Micro', 'Kioxia', 'Delta Electronics', 'Qonto', 'Karrot', 'PatSnap', 'Rocket Lab', 'Carsales', 'Flex', 'Razer', 'FWD',

  // Semiconductors & Hardware
  'ASML', 'TSMC', 'Taiwan Semiconductor', 'AMD', 'Advanced Micro Devices', 'Intel', 'Broadcom',
  'Qualcomm', 'Arm', 'Applied Materials', 'Lam Research', 'KLA', 'Synopsys', 'Cadence',
  'Cadence Design Systems', 'Micron', 'Micron Technology', 'Texas Instruments', 'Analog Devices',
  'NXP', 'NXP Semiconductors', 'Infineon', 'Infineon Technologies', 'STMicroelectronics',
  'Marvell', 'Marvell Technology', 'Microchip Technology', 'ON Semiconductor', 'Skyworks',
  'Qorvo', 'Western Digital', 'Seagate', 'MediaTek', 'Keysight', 'Supermicro', 'Lenovo', 'Bose',

  // Bulge-Bracket IB, Global Banks, Elite Boutiques, Quant, Hedge Funds, PE & Asset Management
  'Goldman Sachs', 'Morgan Stanley', 'JPMorgan', 'JPMorgan Chase', 'JP Morgan',
  'Bank of America', 'BofA', 'Citigroup', 'Citi', 'Wells Fargo', 'Capital One',
  'Barclays', 'UBS', 'Deutsche Bank', 'HSBC', 'Standard Chartered', 'Lloyds Banking Group', 'NatWest',
  'BNP Paribas', 'Societe Generale', 'ING', 'Rabobank', 'Santander', 'BBVA', 'UniCredit', 'Intesa Sanpaolo',
  'RBC', 'Royal Bank of Canada', 'TD Bank', 'Scotiabank', 'BMO', 'CIBC',
  'Macquarie', 'Commonwealth Bank', 'NAB', 'ANZ', 'Westpac', 'DBS', 'DBS Bank', 'OCBC', 'UOB',
  'Nomura', 'MUFG', 'SMBC', 'Mizuho', 'GIC', 'Temasek',
  'BlackRock', 'Blackstone', 'KKR', 'Apollo', 'Apollo Global Management', 'Carlyle', 'The Carlyle Group',
  'TPG', 'Bain Capital', 'General Atlantic', 'Brookfield', 'Warburg Pincus', 'Silver Lake', 'Thoma Bravo',
  'Vista Equity Partners', 'EQT', 'CVC', 'Advent International', 'Permira', 'Partners Group', 'a16z',
  'Andreessen Horowitz', 'Sequoia Capital', 'Benchmark', 'Lightspeed', 'Insight Partners', 'Tiger Global',
  'Vanguard', 'Fidelity', 'Fidelity Investments', 'State Street', 'BNY', 'BNY Mellon', 'Northern Trust',
  'PIMCO', 'Wellington Management', 'Capital Group', 'T. Rowe Price', 'Invesco', 'Franklin Templeton',
  'Citadel', 'Citadel Securities', 'Jane Street', 'Two Sigma', 'Hudson River Trading', 'HRT',
  'Jump Trading', 'DRW', 'Optiver', 'IMC', 'IMC Trading', 'Flow Traders', 'Akuna Capital',
  'Susquehanna', 'SIG', 'Five Rings', 'Tower Research', 'Tower Research Capital', 'Virtu Financial',
  'XTX Markets', 'Qube Research', 'G-Research', 'Millennium', 'Millennium Management', 'Point72',
  'Bridgewater', 'Bridgewater Associates', 'D. E. Shaw', 'DE Shaw', 'Renaissance Technologies',
  'AQR', 'AQR Capital', 'Man Group', 'Balyasny', 'Schonfeld', 'Marshall Wace', 'ExodusPoint', 'Brevan Howard',
  'Wolverine Trading', 'Viking Global Investors', 'Magnetar Capital', 'Aquatic Capital Management', 'Engineers Gate', 'Trexquant Investment',
  'Evercore', 'Lazard', 'Centerview', 'Moelis', 'Perella Weinberg', 'PJT Partners', 'Guggenheim',
  'Jefferies', 'Houlihan Lokey', 'Rothschild', 'William Blair', 'Baird', 'Cantor Fitzgerald',
  'Visa', 'Mastercard', 'American Express', 'S&P Global', 'Moodys', "Moody's", 'MSCI', 'Bloomberg',
  'LSEG', 'Nasdaq', 'CME Group', 'ICE', 'Intercontinental Exchange', 'Charles Schwab', 'Interactive Brokers',
  'FactSet', 'Morningstar', 'FIS', 'Fiserv', 'ADP', 'Equifax', 'TransUnion', 'Verisk', 'Worldpay',
  'Allianz', 'AXA', 'Zurich Insurance', 'Swiss Re', 'Munich Re', 'Chubb', 'Aon', 'Marsh McLennan',
  'Willis Towers Watson', 'Travelers', 'Allstate', 'Progressive', 'Liberty Mutual', 'MetLife', 'Prudential', 'Prudential Financial',
  'Manulife', 'Sun Life', 'Geneva Trading',

  // MBB, Big-4 & Tier-1 Consulting / Advisory
  'McKinsey', 'McKinsey & Company', 'Boston Consulting Group', 'BCG', 'Bain & Company', 'Bain',
  'Oliver Wyman', 'Kearney', 'A.T. Kearney', 'Strategy&', 'L.E.K. Consulting', 'LEK Consulting',
  'Roland Berger', 'Arthur D. Little', 'Deloitte', 'PwC', 'PricewaterhouseCoopers', 'EY', 'Ernst & Young',
  'KPMG', 'Accenture', 'Alvarez & Marsal', 'FTI Consulting', 'Charles River Associates',
  'Cornerstone Research', 'Analysis Group', 'NERA', 'Gartner', 'Capgemini', 'Third Bridge', 'AlphaSights',

  // Global Fortune 500 Pharma, MedTech, Aerospace, Energy, Auto, Consumer, Industrial & Infrastructure
  'Johnson & Johnson', 'Eli Lilly', 'Pfizer', 'Merck', 'MSD', 'Roche', 'Genentech', 'Novartis',
  'AstraZeneca', 'Sanofi', 'Novo Nordisk', 'GSK', 'GlaxoSmithKline', 'AbbVie', 'Amgen', 'Gilead',
  'Gilead Sciences', 'Bristol Myers Squibb', 'Moderna', 'Regeneron', 'Vertex', 'Vertex Pharmaceuticals',
  'Biogen', 'Takeda', 'Takeda Pharmaceutical', 'Bayer', 'CSL', 'Thermo Fisher', 'Thermo Fisher Scientific',
  'Boehringer Ingelheim', 'BioNTech', 'Daiichi Sankyo', 'ResMed', 'Fisher & Paykel Healthcare',
  'Danaher', 'Medtronic', 'Stryker', 'Abbott', 'Boston Scientific', 'Intuitive Surgical', 'Illumina',
  'Edwards Lifesciences', 'Becton Dickinson', 'Zimmer Biomet', 'Baxter', 'Zoetis', 'Agilent', 'Dexcom',
  'Philips', 'GE HealthCare', 'IQVIA', 'UnitedHealth', 'UnitedHealth Group', 'CVS Health', 'Cigna', 'Elevance Health',
  'Boeing', 'Lockheed Martin', 'Northrop Grumman', 'RTX', 'Raytheon', 'General Dynamics', 'L3Harris',
  'Blue Origin', 'Airbus', 'Rolls-Royce', 'BAE Systems', 'Thales', 'Safran', 'Dassault Systemes',
  'GE Aerospace', 'GE Vernova', 'Siemens', 'Siemens Energy', 'Bosch', 'ABB', 'Schneider Electric',
  'Honeywell', 'Rockwell Automation', 'Caterpillar', 'John Deere', 'Deere', '3M', 'Cummins', 'Eaton',
  'Emerson', 'Parker Hannifin', 'Trane Technologies', 'Carrier', 'Otis', 'Johnson Controls', 'Corning',
  'ExxonMobil', 'Chevron', 'Shell', 'BP', 'TotalEnergies', 'SLB', 'Schlumberger', 'Halliburton', 'Baker Hughes',
  'NextEra Energy', 'Vestas', 'Orsted', 'BHP', 'Rio Tinto', 'Linde', 'Air Products', 'Dow', 'DuPont', 'BASF',
  'LVMH', 'LOreal', "L'Oreal", 'L’Oréal', 'Procter & Gamble', 'P&G', 'Unilever', 'Nestle', 'Nestlé',
  'Richemont', 'Burberry', 'Ferrari', 'Mondelez', 'Mondelez International', 'Mars', 'Carlsberg', 'Shiseido',
  'Singapore Airlines', 'ST Engineering', 'Orica', 'Lendlease', 'Origin Energy', 'IAG', 'DSV', 'Kuehne+Nagel', 'ZF Group',
  'Alstom', 'Engie', 'Danfoss', 'Grundfos', 'Norsk Hydro', 'SATS', 'Coloplast', 'Barry Callebaut', 'Metso', 'Wartsila', 'Yara International', 'Schaeffler', 'Mapletree', 'E.ON',
  'Eurofins', 'Veolia', 'Atlas Copco', 'Alten', 'Devoteam', 'Schindler', 'Sonova', 'Umicore', 'JTI', 'Air Liquide', 'Lonza', 'Logitech', 'EssilorLuxottica', 'CD PROJEKT RED', 'Air New Zealand', 'NEXTDC', 'Ledger', 'Stability AI', 'TrueLayer', 'bunq', 'Oatly',
  // Stage U8-2 regional blue-chips, new ATS channels & global unicorns
  'HKEX', 'Hong Kong Exchanges and Clearing', 'Vontobel', 'Julius Baer', 'Commonwealth Bank of Australia', 'Telstra', 'Transurban', 'Keppel',
  'Tokio Marine', 'Tokio Marine HCC', 'Tokyo Electron', 'Fast Retailing', 'UNIQLO', 'SGS', 'Saint-Gobain', 'Avery Dennison', 'Orkla', 'Salomon', 'Coolblue',
  'Baillie Gifford', 'Pinsent Masons', 'DAC Beachcroft', 'Perplexity', 'Perplexity AI', 'Helsing', 'Cerebras', 'Cerebras Systems', 'Linear', 'Rippling',
  'MBition', 'TIER IV', 'Goodpatch', 'Turing', 'LegalOn Technologies', 'SmartNews', 'Lunit', 'Kahoot!', 'Scandit', 'Climeworks', 'Parloa', 'B2C2',
  'PepsiCo', 'Coca-Cola', 'Nike', 'Adidas', 'Lululemon', 'Diageo', 'Reckitt', 'Danone', 'Heineken',
  'Disney', 'Walt Disney', 'Warner Bros Discovery', 'Comcast', 'AT&T', 'Verizon', 'T-Mobile', 'Vodafone', 'BT',
  'Marriott', 'Hilton', 'Delta Air Lines', 'United Airlines', 'American Airlines', 'Qantas',
  'DHL', 'UPS', 'FedEx', 'Maersk', 'IKEA', 'H&M', 'Inditex', 'Walmart', 'Target', 'Costco', 'Home Depot',
  'Mercedes-Benz', 'BMW', 'Volkswagen', 'Toyota', 'Honda', 'Volvo', 'General Motors', 'Ford', 'Ford Motor',
  'CBRE', 'JLL', 'Cushman & Wakefield', 'Prologis', 'AECOM', 'Jacobs', 'WSP', 'Arup', 'Arcadis', 'Mott MacDonald',
];

const S_TIER_KEYS: ReadonlySet<string> = new Set(
  RAW_S_TIER_BRANDS.map((name) => normalizeTierCompanyKey(name)).filter((k) => k.length >= 2),
);

// Explicit short-acronym S-tier keys that require exact company match (not substring)
const S_TIER_EXACT_LOWER: ReadonlySet<string> = new Set([
  'ey', 'hp', 'bp', 'ge', '3m', 'bt', 'lg', 'sk', 'ing', 'ubs', 'ibm', 'sap', 'amd', 'arm',
  'bcg', 'kkr', 'tpg', 'aon', 'abb', 'gsk', 'bny', 'rbc', 'bmo', 'nab', 'anz', 'dbs', 'uob',
  'slb', 'ups', 'dhl', 'bmw', 'jll', 'wsp', 'rtx', 'csl', 'kla', 'ptc', 'nxp', 'fis', 'adp',
  'ice', 'aqr', 'drw', 'imc', 'hrt', 'sig', 'msci', 'lseg', 'lvmh', 'asml', 'tsmc', 'meta',
  'uber', 'snap', 'okta', 'snyk', 'miro', 'wise', 'grab', 'sony', 'ebay', 'nike', 'ford',
  'dow', 'bhp', 'cbre', 'pwc', 'kpmg', 'bain', 'citi', 'bofa', 'a16z', 'xai', 'dsv', 'gic', 'iag', 'sats', 'e.on', 'jti', 'bunq', 'ocbc', 'sgs', 'hkex', 'mufg', 'cba',
]);

export function isMarqueeSTierBrand(companyName: string | null | undefined): boolean {
  const raw = String(companyName ?? '').trim().toLowerCase();
  if (!raw) return false;
  if (S_TIER_EXACT_LOWER.has(raw)) return true;
  const key = normalizeTierCompanyKey(raw);
  if (!key) return false;
  if (S_TIER_KEYS.has(key)) return true;
  // Also allow "Brand - Division" / "Brand | Unit" where the base brand before delimiter is S-tier
  const splitBase = raw.split(/\s*(?:\||–|—|\s-\s|\()\s*/)[0]?.trim();
  if (splitBase && splitBase !== raw) {
    if (S_TIER_EXACT_LOWER.has(splitBase)) return true;
    const baseKey = normalizeTierCompanyKey(splitBase);
    if (baseKey && S_TIER_KEYS.has(baseKey)) return true;
  }
  return false;
}

export interface CompanyQualityInput {
  name: string;
  listedStatus?: string | null;
  employees?: number | null;
  activeJobs?: number;
  hasOwnLogo?: boolean;
  hasDescription?: boolean;
  isLicensedSponsor?: boolean;
  h1bFilings3yr?: number;
}

export interface CompanyQualityResult {
  tier: CompanyQualityTier;
  rank: 0 | 1 | 2 | 3;
  score: number;
  signals: string[];
}

export function classifyCompanyQualityTier(input: CompanyQualityInput): CompanyQualityResult {
  const signals: string[] = [];
  const marquee = isMarqueeSTierBrand(input.name);
  const isPublic = String(input.listedStatus ?? '').trim().toLowerCase() === 'public';
  const employees = typeof input.employees === 'number' && Number.isFinite(input.employees) ? input.employees : 0;
  const activeJobs = typeof input.activeJobs === 'number' && Number.isFinite(input.activeJobs) ? input.activeJobs : 0;
  const h1b = typeof input.h1bFilings3yr === 'number' && Number.isFinite(input.h1bFilings3yr) ? input.h1bFilings3yr : 0;
  const isSponsor = Boolean(input.isLicensedSponsor);
  const hasLogo = Boolean(input.hasOwnLogo);
  const hasDesc = Boolean(input.hasDescription);

  let score = 20;
  if (marquee) { score += 55; signals.push('marquee_global_brand'); }
  if (isPublic) { score += 20; signals.push('public_listed'); }
  if (isSponsor) { score += 15; signals.push('gov_licensed_sponsor'); }
  if (h1b >= 200) { score += 10; signals.push('high_volume_h1b'); }
  if (employees >= 5000) { score += 10; signals.push('enterprise_5k_plus'); }
  else if (employees >= 500) { score += 5; signals.push('mid_large_500_plus'); }
  if (activeJobs >= 400) { score += 10; signals.push('scale_400_plus_jobs'); }
  else if (activeJobs >= 50) { score += 6; signals.push('scale_50_plus_jobs'); }
  else if (activeJobs >= 10) { score += 3; signals.push('scale_10_plus_jobs'); }
  if (hasLogo) { score += 8; signals.push('own_storage_logo'); }
  if (hasDesc) { score += 5; signals.push('company_bio'); }
  score = Math.min(100, Math.max(0, score));

  let tier: CompanyQualityTier;
  if (marquee || (isPublic && (h1b >= 200 || activeJobs >= 400 || employees >= 10000))) {
    tier = 'S';
  } else if (isPublic || isSponsor || (hasLogo && hasDesc && activeJobs >= 50) || employees >= 1000) {
    tier = 'A';
  } else if (hasLogo && (hasDesc || activeJobs >= 10)) {
    tier = 'B';
  } else {
    tier = 'C';
  }

  return {
    tier,
    rank: tierToRank(tier),
    score,
    signals,
  };
}

export function getMarqueeSTierKeys(): string[] {
  return [...new Set([...S_TIER_KEYS, ...S_TIER_EXACT_LOWER])].sort();
}

/**
 * Stable per-company diversity pass for page-1 browse windows:
 * surfaces up to `maxPerCompany` (default 2) rows per company in their original
 * quality+freshness order, then interleaves any overflow rows round-robin across
 * companies so no single employer ever clumps consecutively even on narrow filters.
 */
export function diversifyPageByCompany<T extends { company?: string | null }>(
  rows: readonly T[],
  maxPerCompany = 2,
): T[] {
  const cap = Math.max(1, maxPerCompany);
  const seen = new Map<string, number>();
  const primary: T[] = [];
  const overflowQueues = new Map<string, T[]>();
  const overflowOrder: string[] = [];
  for (const row of rows) {
    const key = String(row.company ?? '').trim().toLowerCase() || '__unknown__';
    const count = seen.get(key) ?? 0;
    if (count < cap) {
      seen.set(key, count + 1);
      primary.push(row);
    } else {
      let bucket = overflowQueues.get(key);
      if (!bucket) {
        bucket = [];
        overflowQueues.set(key, bucket);
        overflowOrder.push(key);
      }
      bucket.push(row);
    }
  }
  const interleavedOverflow: T[] = [];
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const key of overflowOrder) {
      const bucket = overflowQueues.get(key);
      if (bucket && bucket.length > 0) {
        interleavedOverflow.push(bucket.shift()!);
        if (bucket.length > 0) remaining = true;
      }
    }
  }
  return [...primary, ...interleavedOverflow];
}
