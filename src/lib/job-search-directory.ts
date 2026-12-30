import { getSupabaseClient } from '@/storage/database/supabase-client';
import { isBlockedAggregatorSource } from '@/lib/job-aggregator-filter';
import { jobReadTable } from '@/lib/job-read-source';

export interface ActiveCompanyEntry {
  name: string;
  normalizedName: string;
  tokens: string[];
  jobCount: number;
  logoUrl: string | null;
  ticker: string | null;
}

export interface CityEntry {
  canonical: string;
  label: string;
  cities: string[];
  regionTerms: string[];
  aliases: string[];
  countryCode?: string;
}

export interface JobSearchDirectory {
  companies: ActiveCompanyEntry[];
  byExactName: Map<string, ActiveCompanyEntry[]>;
  byAlias: Map<string, ActiveCompanyEntry[]>;
  citiesByAlias: Map<string, CityEntry>;
  cities: CityEntry[];
  loadedAt: number;
}

export interface JobSearchSuggestionCompany {
  name: string;
  jobCount: number;
  logoUrl: string | null;
  ticker: string | null;
  matchType: 'exact' | 'alias' | 'prefix' | 'word';
}

export interface JobSearchSuggestionCity {
  label: string;
  query: string;
  countryCode?: string;
}

export interface JobSearchSuggestionRole {
  label: string;
  query: string;
}

export interface JobSearchSuggestions {
  query: string;
  companies: JobSearchSuggestionCompany[];
  cities: JobSearchSuggestionCity[];
  roles: JobSearchSuggestionRole[];
}

// Common English words / role acronyms that happen to collide with stock tickers
// or short company names. Never auto-bind these as pure ticker aliases.
const UNSAFE_TICKER_SET = new Set([
  'A', 'AI', 'ALL', 'AM', 'AN', 'AR', 'AS', 'AT', 'BE', 'BI', 'BIG', 'BOX',
  'BY', 'C', 'CA', 'CAR', 'CO', 'CS', 'CV', 'DE', 'DO', 'DS', 'E', 'EE', 'EN',
  'F', 'FE', 'FOR', 'G', 'GO', 'H', 'HD', 'HE', 'HI', 'HR', 'I', 'ID', 'IN',
  'IO', 'IP', 'IS', 'IT', 'J', 'JOB', 'K', 'KEY', 'L', 'LA', 'LOW', 'M', 'MA',
  'ME', 'ML', 'N', 'NET', 'NEW', 'NO', 'NOW', 'O', 'OF', 'ON', 'ONE', 'OP',
  'OR', 'OUT', 'P', 'PAY', 'PM', 'PRO', 'PR', 'QA', 'R', 'RUN', 'S', 'SE',
  'SEE', 'SO', 'SQL', 'T', 'TECH', 'THE', 'TO', 'TOP', 'TV', 'U', 'UI', 'UK',
  'UP', 'US', 'UX', 'V', 'W', 'WE', 'WEB', 'WORK', 'X', 'Y', 'Z',
]);

// High-confidence company alias -> canonical employer name(s). Only activated
// when the target employer actually exists in the live active company directory.
const CURATED_COMPANY_ALIASES: Record<string, string[]> = {
  amd: ['AMD'],
  'advanced micro devices': ['AMD'],
  meta: ['Meta'],
  facebook: ['Meta'],
  fb: ['Meta'],
  google: ['Google'],
  goog: ['Google'],
  googl: ['Google'],
  alphabet: ['Google'],
  '谷歌': ['Google'],
  microsoft: ['Microsoft'],
  msft: ['Microsoft'],
  '微软': ['Microsoft'],
  apple: ['Apple'],
  aapl: ['Apple'],
  '苹果': ['Apple'],
  amazon: ['Amazon'],
  amzn: ['Amazon'],
  aws: ['Amazon'],
  '亚马逊': ['Amazon'],
  nvidia: ['NVIDIA'],
  nvda: ['NVIDIA'],
  '英伟达': ['NVIDIA'],
  tsmc: ['TSMC'],
  '台积电': ['TSMC'],
  jpm: ['JPMorgan Chase'],
  jpmorgan: ['JPMorgan Chase'],
  'jp morgan': ['JPMorgan Chase'],
  '摩根大通': ['JPMorgan Chase'],
  gs: ['Goldman Sachs'],
  goldman: ['Goldman Sachs'],
  '高盛': ['Goldman Sachs'],
  'morgan stanley': ['Morgan Stanley'],
  '摩根士丹利': ['Morgan Stanley'],
  '大摩': ['Morgan Stanley'],
  bofa: ['Bank of America'],
  boa: ['Bank of America'],
  '美银': ['Bank of America'],
  citi: ['Citigroup'],
  citibank: ['Citigroup'],
  '花旗': ['Citigroup'],
  bcg: ['Boston Consulting Group'],
  '波士顿咨询': ['Boston Consulting Group'],
  mckinsey: ['McKinsey & Company'],
  '麦肯锡': ['McKinsey & Company'],
  bain: ['Bain & Company'],
  '贝恩': ['Bain & Company'],
  pwc: ['PwC'],
  '普华永道': ['PwC'],
  deloitte: ['Deloitte'],
  '德勤': ['Deloitte'],
  ey: ['EY'],
  '安永': ['EY'],
  kpmg: ['KPMG'],
  '毕马威': ['KPMG'],
  bytedance: ['ByteDance'],
  '字节': ['ByteDance'],
  '字节跳动': ['ByteDance'],
  tiktok: ['TikTok'],
  openai: ['OpenAI'],
  anthropic: ['Anthropic'],
  stripe: ['Stripe'],
  databricks: ['Databricks'],
  snowflake: ['Snowflake'],
  palantir: ['Palantir', 'Palantir Technologies'],
  pltr: ['Palantir', 'Palantir Technologies'],
  qualcomm: ['Qualcomm'],
  qcom: ['Qualcomm'],
  '高通': ['Qualcomm'],
  intel: ['Intel'],
  intc: ['Intel'],
  '英特尔': ['Intel'],
  tesla: ['Tesla'],
  tsla: ['Tesla'],
  '特斯拉': ['Tesla'],
  netflix: ['Netflix'],
  nflx: ['Netflix'],
  uber: ['Uber'],
  '优步': ['Uber'],
  airbnb: ['Airbnb'],
  abnb: ['Airbnb'],
  oracle: ['Oracle'],
  orcl: ['Oracle'],
  '甲骨文': ['Oracle'],
  salesforce: ['Salesforce'],
  adobe: ['Adobe'],
  'adobe systems': ['Adobe'],
  adbe: ['Adobe'],
  cisco: ['Cisco'],
  'cisco systems': ['Cisco'],
  csco: ['Cisco'],
  veeva: ['Veeva'],
  'veeva systems': ['Veeva'],
  'meta platforms': ['Meta'],
  'amazon.com': ['Amazon'],
  'amazon web services': ['Amazon'],
  'nvidia corporation': ['NVIDIA'],
  'salesforce.com': ['Salesforce'],
  'epic systems': ['Epic'],
  'bentley systems': ['Bentley Systems', 'Bentley'],
  'cadence design systems': ['Cadence', 'Cadence Design Systems'],
  'dell technologies': ['Dell Technologies', 'Dell'],
  dell: ['Dell Technologies', 'Dell'],
  built: ['Built Technologies'],
  'jane street capital': ['Jane Street'],
  'goldman sachs group': ['Goldman Sachs'],
  'citadel securities': ['Citadel Securities', 'Citadel'],
  'palantir technologies': ['Palantir', 'Palantir Technologies'],
  'qualcomm incorporated': ['Qualcomm'],
  ibm: ['IBM'],
  rtx: ['RTX (Raytheon)', 'RTX'],
  raytheon: ['RTX (Raytheon)', 'RTX'],
  spacex: ['SpaceX'],
  spotify: ['Spotify'],
  coinbase: ['Coinbase'],
  robinhood: ['Robinhood'],
  doordash: ['DoorDash'],
  citadel: ['Citadel', 'Citadel Securities'],
  'jane street': ['Jane Street'],
  'two sigma': ['Two Sigma'],
  bloomberg: ['Bloomberg'],
  blackrock: ['BlackRock'],
  blk: ['BlackRock'],
  ubs: ['UBS'],
  hsbc: ['HSBC'],
  '汇丰': ['HSBC'],
  barclays: ['Barclays'],
  '巴克莱': ['Barclays'],
  wells: ['Wells Fargo'],
  wfc: ['Wells Fargo'],
  '富国银行': ['Wells Fargo'],
  micron: ['Micron Technology'],
  '美光': ['Micron Technology'],
  bosch: ['Bosch'],
  '博世': ['Bosch'],
  siemens: ['Siemens'],
  '西门子': ['Siemens'],
  sony: ['Sony'],
  '索尼': ['Sony'],
  samsung: ['Samsung Electronics America', 'Samsung'],
  '三星': ['Samsung Electronics America', 'Samsung'],
  shopee: ['Shopee'],
  '虾皮': ['Shopee'],
  grab: ['Grab'],
  loreal: ["L'Oréal", "L'Oreal"],
  '欧莱雅': ["L'Oréal", "L'Oreal"],
  '诺和诺德': ['Novo Nordisk'],
  dbs: ['DBS Bank', 'DBS'],
  '星展': ['DBS Bank', 'DBS'],
  gic: ['GIC'],
  nintendo: ['Nintendo'],
  '任天堂': ['Nintendo'],
  rakuten: ['Rakuten Medical Japan', 'Rakuten'],
  '乐天': ['Rakuten Medical Japan', 'Rakuten'],
  mizuho: ['Mizuho'],
  '瑞穗': ['Mizuho'],
  smbc: ['SMBC'],
  airbus: ['Airbus'],
  '空客': ['Airbus'],
  boeing: ['Boeing'],
  '波音': ['Boeing'],
  roche: ['Roche'],
  '罗氏': ['Roche'],
  novartis: ['Novartis'],
  '诺华': ['Novartis'],
  bayer: ['Bayer'],
  '拜耳': ['Bayer'],
  allianz: ['Allianz'],
  '安联': ['Allianz'],
  disney: ['Disney', 'The Walt Disney Company'],
  '迪士尼': ['Disney', 'The Walt Disney Company'],
  adidas: ['Adidas'],
  '阿迪达斯': ['Adidas'],
  abb: ['ABB'],
  dhl: ['DHL Group', 'DHL'],
  bytedance_cn: ['ByteDance'],
};

// Global student-popular job hub cities (mapped to canonical `jobs_v3.city` values).
export const GLOBAL_CITY_DIRECTORY: readonly CityEntry[] = [
  { canonical: 'new york', label: 'New York', cities: ['New York', 'New York City', 'Manhattan', 'Brooklyn'], regionTerms: ['New York'], aliases: ['new york', 'new york city', 'nyc', '纽约'], countryCode: 'US' },
  { canonical: 'san francisco', label: 'San Francisco', cities: ['San Francisco'], regionTerms: ['San Francisco'], aliases: ['san francisco', 'sf', '旧金山', '三藩'], countryCode: 'US' },
  { canonical: 'bay area', label: 'San Francisco Bay Area', cities: ['San Francisco', 'Mountain View', 'Sunnyvale', 'San Jose', 'Palo Alto', 'Menlo Park', 'Santa Clara', 'Cupertino', 'Redwood City', 'San Mateo'], regionTerms: ['Bay Area', 'San Francisco'], aliases: ['bay area', 'silicon valley', '湾区', '硅谷'], countryCode: 'US' },
  { canonical: 'seattle', label: 'Seattle', cities: ['Seattle', 'Bellevue', 'Redmond'], regionTerms: ['Seattle'], aliases: ['seattle', '西雅图'], countryCode: 'US' },
  { canonical: 'austin', label: 'Austin', cities: ['Austin'], regionTerms: ['Austin'], aliases: ['austin', '奥斯汀'], countryCode: 'US' },
  { canonical: 'boston', label: 'Boston', cities: ['Boston', 'Cambridge'], regionTerms: ['Boston'], aliases: ['boston', '波士顿'], countryCode: 'US' },
  { canonical: 'los angeles', label: 'Los Angeles', cities: ['Los Angeles', 'Santa Monica', 'Culver City'], regionTerms: ['Los Angeles'], aliases: ['los angeles', '洛杉矶'], countryCode: 'US' },
  { canonical: 'chicago', label: 'Chicago', cities: ['Chicago'], regionTerms: ['Chicago'], aliases: ['chicago', '芝加哥'], countryCode: 'US' },
  { canonical: 'dallas', label: 'Dallas', cities: ['Dallas', 'Plano', 'Irving'], regionTerms: ['Dallas'], aliases: ['dallas', '达拉斯'], countryCode: 'US' },
  { canonical: 'houston', label: 'Houston', cities: ['Houston'], regionTerms: ['Houston'], aliases: ['houston', '休斯顿'], countryCode: 'US' },
  { canonical: 'atlanta', label: 'Atlanta', cities: ['Atlanta'], regionTerms: ['Atlanta'], aliases: ['atlanta', '亚特兰大'], countryCode: 'US' },
  { canonical: 'denver', label: 'Denver', cities: ['Denver'], regionTerms: ['Denver'], aliases: ['denver', '丹佛'], countryCode: 'US' },
  { canonical: 'washington dc', label: 'Washington, D.C.', cities: ['Washington', 'Washington, DC', 'Washington D.C.', 'Arlington'], regionTerms: ['Washington'], aliases: ['washington dc', 'washington d.c.', '华盛顿'], countryCode: 'US' },
  { canonical: 'san jose', label: 'San Jose', cities: ['San Jose'], regionTerms: ['San Jose'], aliases: ['san jose', '圣何塞'], countryCode: 'US' },
  { canonical: 'sunnyvale', label: 'Sunnyvale', cities: ['Sunnyvale'], regionTerms: ['Sunnyvale'], aliases: ['sunnyvale'], countryCode: 'US' },
  { canonical: 'santa clara', label: 'Santa Clara', cities: ['Santa Clara'], regionTerms: ['Santa Clara'], aliases: ['santa clara'], countryCode: 'US' },
  { canonical: 'san diego', label: 'San Diego', cities: ['San Diego'], regionTerms: ['San Diego'], aliases: ['san diego', '圣地亚哥'], countryCode: 'US' },
  { canonical: 'miami', label: 'Miami', cities: ['Miami'], regionTerms: ['Miami'], aliases: ['miami', '迈阿密'], countryCode: 'US' },
  { canonical: 'london', label: 'London', cities: ['London'], regionTerms: ['London'], aliases: ['london', '伦敦'], countryCode: 'GB' },
  { canonical: 'manchester', label: 'Manchester', cities: ['Manchester'], regionTerms: ['Manchester'], aliases: ['manchester', '曼彻斯特'], countryCode: 'GB' },
  { canonical: 'singapore', label: 'Singapore', cities: ['Singapore'], regionTerms: ['Singapore'], aliases: ['singapore', '新加坡'], countryCode: 'SG' },
  { canonical: 'toronto', label: 'Toronto', cities: ['Toronto'], regionTerms: ['Toronto'], aliases: ['toronto', '多伦多'], countryCode: 'CA' },
  { canonical: 'vancouver', label: 'Vancouver', cities: ['Vancouver'], regionTerms: ['Vancouver'], aliases: ['vancouver', '温哥华'], countryCode: 'CA' },
  { canonical: 'montreal', label: 'Montreal', cities: ['Montreal', 'Montréal'], regionTerms: ['Montreal'], aliases: ['montreal', 'montréal', '蒙特利尔'], countryCode: 'CA' },
  { canonical: 'sydney', label: 'Sydney', cities: ['Sydney'], regionTerms: ['Sydney'], aliases: ['sydney', '悉尼'], countryCode: 'AU' },
  { canonical: 'melbourne', label: 'Melbourne', cities: ['Melbourne'], regionTerms: ['Melbourne'], aliases: ['melbourne', '墨尔本'], countryCode: 'AU' },
  { canonical: 'tokyo', label: 'Tokyo', cities: ['Tokyo'], regionTerms: ['Tokyo'], aliases: ['tokyo', '东京'], countryCode: 'JP' },
  { canonical: 'seoul', label: 'Seoul', cities: ['Seoul'], regionTerms: ['Seoul'], aliases: ['seoul', '首尔'], countryCode: 'KR' },
  { canonical: 'hong kong', label: 'Hong Kong', cities: ['Hong Kong'], regionTerms: ['Hong Kong'], aliases: ['hong kong', '香港'], countryCode: 'HK' },
  { canonical: 'dublin', label: 'Dublin', cities: ['Dublin'], regionTerms: ['Dublin'], aliases: ['dublin', '都柏林'], countryCode: 'IE' },
  { canonical: 'amsterdam', label: 'Amsterdam', cities: ['Amsterdam'], regionTerms: ['Amsterdam'], aliases: ['amsterdam', '阿姆斯特丹'], countryCode: 'NL' },
  { canonical: 'berlin', label: 'Berlin', cities: ['Berlin'], regionTerms: ['Berlin'], aliases: ['berlin', '柏林'], countryCode: 'DE' },
  { canonical: 'munich', label: 'Munich', cities: ['Munich', 'München'], regionTerms: ['Munich'], aliases: ['munich', 'münchen', '慕尼黑'], countryCode: 'DE' },
  { canonical: 'paris', label: 'Paris', cities: ['Paris'], regionTerms: ['Paris'], aliases: ['paris', '巴黎'], countryCode: 'FR' },
  { canonical: 'zurich', label: 'Zurich', cities: ['Zurich', 'Zürich'], regionTerms: ['Zurich'], aliases: ['zurich', 'zürich', '苏黎世'], countryCode: 'CH' },
  { canonical: 'stockholm', label: 'Stockholm', cities: ['Stockholm'], regionTerms: ['Stockholm'], aliases: ['stockholm', '斯德哥尔摩'], countryCode: 'SE' },
  { canonical: 'taipei', label: 'Taipei', cities: ['Taipei', 'Taipei City'], regionTerms: ['Taipei'], aliases: ['taipei', '台北', '臺北'], countryCode: 'TW' },
  { canonical: 'warsaw', label: 'Warsaw', cities: ['Warsaw', 'Warszawa'], regionTerms: ['Warsaw'], aliases: ['warsaw', 'warszawa', '华沙'], countryCode: 'PL' },
  { canonical: 'frankfurt', label: 'Frankfurt', cities: ['Frankfurt', 'Frankfurt am Main'], regionTerms: ['Frankfurt'], aliases: ['frankfurt', '法兰克福'], countryCode: 'DE' },
  { canonical: 'milan', label: 'Milan', cities: ['Milan', 'Milano'], regionTerms: ['Milan', 'Milano'], aliases: ['milan', 'milano', '米兰'], countryCode: 'IT' },
  { canonical: 'madrid', label: 'Madrid', cities: ['Madrid'], regionTerms: ['Madrid'], aliases: ['madrid', '马德里'], countryCode: 'ES' },
  { canonical: 'barcelona', label: 'Barcelona', cities: ['Barcelona'], regionTerms: ['Barcelona'], aliases: ['barcelona', '巴塞罗那'], countryCode: 'ES' },
  { canonical: 'copenhagen', label: 'Copenhagen', cities: ['Copenhagen', 'København'], regionTerms: ['Copenhagen'], aliases: ['copenhagen', '哥本哈根'], countryCode: 'DK' },
  { canonical: 'oslo', label: 'Oslo', cities: ['Oslo'], regionTerms: ['Oslo'], aliases: ['oslo', '奥斯陆'], countryCode: 'NO' },
  { canonical: 'vienna', label: 'Vienna', cities: ['Vienna', 'Wien'], regionTerms: ['Vienna'], aliases: ['vienna', 'wien', '维也纳'], countryCode: 'AT' },
  { canonical: 'brussels', label: 'Brussels', cities: ['Brussels', 'Bruxelles'], regionTerms: ['Brussels'], aliases: ['brussels', '布鲁塞尔'], countryCode: 'BE' },
  { canonical: 'brisbane', label: 'Brisbane', cities: ['Brisbane'], regionTerms: ['Brisbane'], aliases: ['brisbane', '布里斯班'], countryCode: 'AU' },
  { canonical: 'auckland', label: 'Auckland', cities: ['Auckland'], regionTerms: ['Auckland'], aliases: ['auckland', '奥克兰'], countryCode: 'NZ' },
  { canonical: 'osaka', label: 'Osaka', cities: ['Osaka'], regionTerms: ['Osaka'], aliases: ['osaka', '大阪'], countryCode: 'JP' },
  // S12-2 expanded student job hubs (prevents unlisted-city 0-hit searches & binds country_code)
  { canonical: 'edinburgh', label: 'Edinburgh', cities: ['Edinburgh'], regionTerms: ['Edinburgh'], aliases: ['edinburgh', '爱丁堡'], countryCode: 'GB' },
  { canonical: 'bristol', label: 'Bristol', cities: ['Bristol'], regionTerms: ['Bristol'], aliases: ['bristol', '布里斯托'], countryCode: 'GB' },
  { canonical: 'birmingham', label: 'Birmingham', cities: ['Birmingham'], regionTerms: ['Birmingham'], aliases: ['birmingham', '伯明翰'], countryCode: 'GB' },
  { canonical: 'oxford', label: 'Oxford', cities: ['Oxford'], regionTerms: ['Oxford'], aliases: ['oxford', '牛津'], countryCode: 'GB' },
  { canonical: 'pittsburgh', label: 'Pittsburgh', cities: ['Pittsburgh'], regionTerms: ['Pittsburgh'], aliases: ['pittsburgh', '匹兹堡'], countryCode: 'US' },
  { canonical: 'philadelphia', label: 'Philadelphia', cities: ['Philadelphia'], regionTerms: ['Philadelphia'], aliases: ['philadelphia', 'philly', '费城'], countryCode: 'US' },
  { canonical: 'charlotte', label: 'Charlotte', cities: ['Charlotte'], regionTerms: ['Charlotte'], aliases: ['charlotte', '夏洛特'], countryCode: 'US' },
  { canonical: 'raleigh', label: 'Raleigh', cities: ['Raleigh', 'Durham'], regionTerms: ['Raleigh'], aliases: ['raleigh', '罗利'], countryCode: 'US' },
  { canonical: 'phoenix', label: 'Phoenix', cities: ['Phoenix', 'Tempe', 'Scottsdale'], regionTerms: ['Phoenix'], aliases: ['phoenix', '凤凰城'], countryCode: 'US' },
  { canonical: 'portland', label: 'Portland', cities: ['Portland'], regionTerms: ['Portland'], aliases: ['portland', '波特兰'], countryCode: 'US' },
  { canonical: 'minneapolis', label: 'Minneapolis', cities: ['Minneapolis', 'Saint Paul', 'St. Paul'], regionTerms: ['Minneapolis'], aliases: ['minneapolis', '明尼阿波利斯'], countryCode: 'US' },
  { canonical: 'detroit', label: 'Detroit', cities: ['Detroit'], regionTerms: ['Detroit'], aliases: ['detroit', '底特律'], countryCode: 'US' },
  { canonical: 'salt lake city', label: 'Salt Lake City', cities: ['Salt Lake City'], regionTerms: ['Salt Lake City'], aliases: ['salt lake city', '盐湖城'], countryCode: 'US' },
  { canonical: 'irvine', label: 'Irvine', cities: ['Irvine'], regionTerms: ['Irvine'], aliases: ['irvine', '尔湾'], countryCode: 'US' },
  { canonical: 'waterloo', label: 'Waterloo', cities: ['Waterloo', 'Kitchener'], regionTerms: ['Waterloo'], aliases: ['waterloo', '滑铁卢'], countryCode: 'CA' },
  { canonical: 'ottawa', label: 'Ottawa', cities: ['Ottawa'], regionTerms: ['Ottawa'], aliases: ['ottawa', '渥太华'], countryCode: 'CA' },
  { canonical: 'calgary', label: 'Calgary', cities: ['Calgary'], regionTerms: ['Calgary'], aliases: ['calgary', '卡尔加里'], countryCode: 'CA' },
  { canonical: 'perth', label: 'Perth', cities: ['Perth'], regionTerms: ['Perth'], aliases: ['perth', '珀斯'], countryCode: 'AU' },
  { canonical: 'hamburg', label: 'Hamburg', cities: ['Hamburg'], regionTerms: ['Hamburg'], aliases: ['hamburg', '汉堡'], countryCode: 'DE' },
  { canonical: 'stuttgart', label: 'Stuttgart', cities: ['Stuttgart'], regionTerms: ['Stuttgart'], aliases: ['stuttgart', '斯图加特'], countryCode: 'DE' },
  { canonical: 'geneva', label: 'Geneva', cities: ['Geneva', 'Genève'], regionTerms: ['Geneva', 'Genève'], aliases: ['geneva', 'genève', '日内瓦'], countryCode: 'CH' },
  { canonical: 'basel', label: 'Basel', cities: ['Basel'], regionTerms: ['Basel'], aliases: ['basel', '巴塞尔'], countryCode: 'CH' },
  { canonical: 'rotterdam', label: 'Rotterdam', cities: ['Rotterdam'], regionTerms: ['Rotterdam'], aliases: ['rotterdam', '鹿特丹'], countryCode: 'NL' },
  { canonical: 'utrecht', label: 'Utrecht', cities: ['Utrecht'], regionTerms: ['Utrecht'], aliases: ['utrecht', '乌得勒支'], countryCode: 'NL' },
  { canonical: 'eindhoven', label: 'Eindhoven', cities: ['Eindhoven'], regionTerms: ['Eindhoven'], aliases: ['eindhoven', '埃因霍温'], countryCode: 'NL' },
  { canonical: 'helsinki', label: 'Helsinki', cities: ['Helsinki', 'Espoo'], regionTerms: ['Helsinki'], aliases: ['helsinki', '赫尔辛基'], countryCode: 'FI' },
  { canonical: 'lisbon', label: 'Lisbon', cities: ['Lisbon', 'Lisboa'], regionTerms: ['Lisbon', 'Lisboa'], aliases: ['lisbon', 'lisboa', '里斯本'], countryCode: 'PT' },
  { canonical: 'prague', label: 'Prague', cities: ['Prague', 'Praha'], regionTerms: ['Prague', 'Praha'], aliases: ['prague', 'praha', '布拉格'], countryCode: 'CZ' },
  { canonical: 'budapest', label: 'Budapest', cities: ['Budapest'], regionTerms: ['Budapest'], aliases: ['budapest', '布达佩斯'], countryCode: 'HU' },
  { canonical: 'bucharest', label: 'Bucharest', cities: ['Bucharest'], regionTerms: ['Bucharest'], aliases: ['bucharest', '布加勒斯特'], countryCode: 'RO' },
];

const POPULAR_ROLE_SUGGESTIONS: readonly { label: string; query: string; keywords: string[] }[] = [
  { label: 'Software Engineer', query: 'Software Engineer', keywords: ['software', 'swe', 'sde', 'engineer', '开发', '软件', '软件工程师', '码农'] },
  { label: 'Backend Engineer', query: 'Backend Engineer', keywords: ['backend', 'back-end', 'be', '后端', '后端开发'] },
  { label: 'Frontend Engineer', query: 'Frontend Engineer', keywords: ['frontend', 'front-end', 'fe', '前端', '前端开发'] },
  { label: 'Full Stack Engineer', query: 'Full Stack Engineer', keywords: ['full stack', 'fullstack', 'fs', '全栈'] },
  { label: 'Machine Learning / LLM Engineer', query: 'Machine Learning', keywords: ['ml', 'mle', 'llm', 'genai', 'machine learning', 'ai', '算法', '机器学习', '大模型', '人工智能'] },
  { label: 'Data Scientist', query: 'Data Scientist', keywords: ['data scientist', 'ds', '数据科学'] },
  { label: 'Data Analyst', query: 'Data Analyst', keywords: ['data analyst', 'da', 'ba', 'bi', '数据分析', '数分', '商分'] },
  { label: 'Data Engineer', query: 'Data Engineer', keywords: ['data engineer', 'de', '数据工程', '数仓'] },
  { label: 'Quantitative Researcher / Trader', query: 'Quant', keywords: ['quant', 'quantitative', '量化', '量化研究', '量化交易'] },
  { label: 'Product Manager', query: 'Product Manager', keywords: ['product manager', 'pm', 'tpm', 'apm', '产品经理', '产品'] },
  { label: 'Investment Banking / M&A', query: 'Investment Banking', keywords: ['investment banking', 'ib', 'ibd', 's&t', 'pe', 'vc', '投行', '行研', '金融', '私募'] },
  { label: 'Risk & Compliance', query: 'Risk', keywords: ['risk', 'compliance', '风控', '合规', '审计', '精算'] },
  { label: 'Management Consultant', query: 'Consultant', keywords: ['consultant', 'consulting', '咨询', '顾问', '战略'] },
  { label: 'Hardware / ASIC / Embedded Engineer', query: 'Hardware Engineer', keywords: ['hardware', 'asic', 'rtl', 'fpga', '芯片', '硬件', '半导体', '嵌入式'] },
  { label: 'DevOps / SRE / Security', query: 'DevOps', keywords: ['devops', 'sre', 'infrastructure', 'infra', 'security', '运维', '网络安全', '安全'] },
  { label: 'UX / Product Designer', query: 'Product Designer', keywords: ['ux', 'ui', 'design', '设计', '交互设计'] },
  { label: 'Summer Intern / New Grad', query: 'Intern', keywords: ['intern', 'internship', 'new grad', 'newgrad', 'ng', '实习', '暑期实习', '校招', '应届', '管培'] },
];

export function normalizeLookupKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenizeCompanyName(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .filter(Boolean);
}

// Generic words that must never be auto-registered as a short company alias
// when stripping suffixes like "Technologies" / "Systems" from a DB employer name.
const UNSAFE_STRIPPED_ALIAS_SET = new Set([
  'ai', 'ml', 'data', 'cloud', 'design', 'product', 'sales', 'finance',
  'marketing', 'digital', 'global', 'core', 'smart', 'open', 'next', 'first',
  'united', 'american', 'national', 'international', 'general', 'advanced',
  'applied', 'precision', 'integrated', 'standard', 'prime', 'apex', 'vertex',
  'matrix', 'quantum', 'cyber', 'health', 'bio', 'med', 'fin', 'tech', 'info',
  'micro', 'macro', 'modern', 'future', 'new', 'one', 'pro', 'net', 'web',
]);

export function buildSearchDirectoryFromEntries(
  rawCompanies: Array<{
    name: string;
    displayName?: string | null;
    jobCount: number;
    logoUrl?: string | null;
    ticker?: string | null;
  }>,
): JobSearchDirectory {
  const companies: ActiveCompanyEntry[] = [];
  const byExactName = new Map<string, ActiveCompanyEntry[]>();
  const byAlias = new Map<string, ActiveCompanyEntry[]>();

  const pushMap = (map: Map<string, ActiveCompanyEntry[]>, key: string, entry: ActiveCompanyEntry) => {
    const k = normalizeLookupKey(key);
    if (!k) return;
    const list = map.get(k);
    if (!list) {
      map.set(k, [entry]);
    } else if (!list.some((item) => item.name === entry.name)) {
      list.push(entry);
    }
  };

  for (const raw of rawCompanies) {
    const name = raw.name.trim();
    if (!name || isBlockedAggregatorSource({ company: name })) continue;
    const normalizedName = normalizeLookupKey(name);
    const ticker = raw.ticker?.trim() ? raw.ticker.trim().toUpperCase() : null;
    const entry: ActiveCompanyEntry = {
      name,
      normalizedName,
      tokens: tokenizeCompanyName(name),
      jobCount: Number.isFinite(raw.jobCount) ? Math.max(0, raw.jobCount) : 0,
      logoUrl: raw.logoUrl?.trim() || null,
      ticker,
    };
    companies.push(entry);
    pushMap(byExactName, normalizedName, entry);

    // Register alternate display_name when present in companies master
    const disp = raw.displayName ? normalizeLookupKey(raw.displayName) : '';
    if (disp && disp !== normalizedName && disp.length >= 2) {
      pushMap(byAlias, disp, entry);
    }

    // Register corporate-suffix-stripped form (e.g. "Databricks Inc." -> "databricks")
    const stripped = normalizedName
      .replace(/,?\s+(?:inc\.?|incorporated|llc\.?|llp\.?|ltd\.?|corp\.?|corporation|co\.?|company|plc|gmbh|s\.a\.|ag|bv|nv|limited|holdings)$/i, '')
      .trim();
    if (stripped && stripped !== normalizedName && stripped.length >= 2) {
      pushMap(byAlias, stripped, entry);
    }

    // Stage S10-1: Also strip business-descriptor suffixes (e.g. "Built Technologies" -> "built",
    // "Palantir Technologies" -> "palantir") when the base brand is unambiguous (>= 3 chars).
    const baseBrand = (stripped || normalizedName)
      .replace(/,?\s+(?:technologies|technology|systems|platforms|pharmaceuticals|therapeutics|biosciences|semiconductors?|enterprises)$/i, '')
      .trim();
    if (
      baseBrand
      && baseBrand !== normalizedName
      && baseBrand !== stripped
      && baseBrand.length >= 3
      && !UNSAFE_STRIPPED_ALIAS_SET.has(baseBrand)
    ) {
      pushMap(byAlias, baseBrand, entry);
    }

    // Register safe stock ticker (skip 1-char & common English/role collisions)
    if (ticker && ticker.length >= 2 && /^[A-Z0-9.-]{2,6}$/.test(ticker) && !UNSAFE_TICKER_SET.has(ticker)) {
      pushMap(byAlias, ticker.toLowerCase(), entry);
    }
  }

  // Sort companies by live job count desc so top employers rank first in ties.
  companies.sort((a, b) => b.jobCount - a.jobCount || a.name.localeCompare(b.name));
  for (const list of byExactName.values()) {
    list.sort((a, b) => b.jobCount - a.jobCount);
  }

  // Wire curated aliases strictly to employers that actually exist in the directory.
  for (const [alias, targetNames] of Object.entries(CURATED_COMPANY_ALIASES)) {
    if (alias === 'bytedance_cn') continue;
    for (const target of targetNames) {
      const matched = byExactName.get(normalizeLookupKey(target));
      if (matched) {
        for (const entry of matched) {
          pushMap(byAlias, alias, entry);
        }
      }
    }
  }
  for (const list of byAlias.values()) {
    list.sort((a, b) => b.jobCount - a.jobCount);
  }

  const citiesByAlias = new Map<string, CityEntry>();
  for (const city of GLOBAL_CITY_DIRECTORY) {
    for (const alias of city.aliases) {
      citiesByAlias.set(normalizeLookupKey(alias), city);
    }
  }

  return {
    companies,
    byExactName,
    byAlias,
    citiesByAlias,
    cities: [...GLOBAL_CITY_DIRECTORY],
    loadedAt: Date.now(),
  };
}

const DIRECTORY_TTL_MS = 10 * 60 * 1000;
let cachedDirectory: { expiresAt: number; value: JobSearchDirectory } | null = null;
let inflightDirectory: Promise<JobSearchDirectory> | null = null;

async function fetchActiveSearchDirectory(): Promise<JobSearchDirectory> {
  const client = getSupabaseClient();
  const [rpcRes, companiesRes] = await Promise.all([
    client.rpc('list_active_company_options'),
    (async () => {
      const tickerMap = new Map<string, { name: string; displayName: string | null; ticker: string | null; logoUrl: string | null }>();
      const pageSize = 1000;
      for (let offset = 0; offset < 12_000; offset += pageSize) {
        const { data, error } = await client
          .from('companies')
          .select('name, display_name, ticker, logo_url')
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (error || !data || data.length === 0) break;
        for (const row of data as Array<{ name?: string | null; display_name?: string | null; ticker?: string | null; logo_url?: string | null }>) {
          if (!row.name) continue;
          const cleanName = row.name.trim();
          if (!cleanName) continue;
          tickerMap.set(normalizeLookupKey(cleanName), {
            name: cleanName,
            displayName: row.display_name?.trim() || null,
            ticker: row.ticker?.trim() || null,
            logoUrl: row.logo_url?.trim() || null,
          });
        }
        if (data.length < pageSize) break;
      }
      return tickerMap;
    })(),
  ]);

  let activeRows: Array<{ name: string; jobCount: number; logoUrl: string | null }> = [];
  if (!rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data.length > 0) {
    activeRows = (rpcRes.data as Array<{ company_name?: unknown; job_count?: unknown; logo_url?: unknown }>)
      .map((row) => ({
        name: typeof row.company_name === 'string' ? row.company_name.trim() : '',
        jobCount: Number(row.job_count) || 0,
        logoUrl: typeof row.logo_url === 'string' ? row.logo_url.trim() || null : null,
      }))
      .filter((row) => row.name && row.jobCount > 0);
  } else {
    // Graceful fallback if the aggregate RPC is unavailable (e.g. test DB)
    const fallback = await client
      .from(jobReadTable())
      .select('company')
      .eq('is_active', true)
      .limit(10_000);
    const counts = new Map<string, number>();
    for (const row of (fallback.data ?? []) as Array<{ company?: unknown }>) {
      const name = typeof row.company === 'string' ? row.company.trim() : '';
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    }
    activeRows = [...counts.entries()].map(([name, jobCount]) => ({ name, jobCount, logoUrl: null }));
  }

  const seenKeys = new Set<string>();
  const merged = activeRows.map((row) => {
    const key = normalizeLookupKey(row.name);
    seenKeys.add(key);
    const meta = companiesRes.get(key);
    return {
      name: row.name,
      displayName: meta?.displayName || null,
      jobCount: row.jobCount,
      logoUrl: row.logoUrl || meta?.logoUrl || null,
      ticker: meta?.ticker || null,
    };
  });

  // Supplement non-target-region employers from `companies` (e.g. EU-only firms)
  // so exact employer lookups still work globally while keeping active target-region
  // employers ranked above them by jobCount.
  for (const [key, meta] of companiesRes.entries()) {
    if (seenKeys.has(key)) continue;
    merged.push({
      name: meta.name,
      displayName: meta.displayName,
      jobCount: 0,
      logoUrl: meta.logoUrl,
      ticker: meta.ticker,
    });
  }

  return buildSearchDirectoryFromEntries(merged);
}

export async function loadJobSearchDirectory(): Promise<JobSearchDirectory> {
  const now = Date.now();
  if (cachedDirectory && cachedDirectory.expiresAt > now) {
    return cachedDirectory.value;
  }
  if (cachedDirectory) {
    // SWR: serve cached directory immediately and refresh asynchronously
    if (!inflightDirectory) {
      inflightDirectory = fetchActiveSearchDirectory()
        .then((dir) => {
          cachedDirectory = { value: dir, expiresAt: Date.now() + DIRECTORY_TTL_MS };
          return dir;
        })
        .catch((error) => {
          console.warn('[JobSearchDirectory] background refresh failed:', error);
          return cachedDirectory!.value;
        })
        .finally(() => {
          inflightDirectory = null;
        });
    }
    return cachedDirectory.value;
  }
  if (!inflightDirectory) {
    inflightDirectory = fetchActiveSearchDirectory()
      .then((dir) => {
        cachedDirectory = { value: dir, expiresAt: Date.now() + DIRECTORY_TTL_MS };
        return dir;
      })
      .catch((error) => {
        console.warn('[JobSearchDirectory] initial load failed, using empty directory:', error);
        return buildSearchDirectoryFromEntries([]);
      })
      .finally(() => {
        inflightDirectory = null;
      });
  }
  return inflightDirectory;
}

export function suggestFromDirectory(
  rawQuery: string,
  directory: JobSearchDirectory,
  limits: { companies?: number; cities?: number; roles?: number } = {},
): JobSearchSuggestions {
  const query = rawQuery.trim();
  const norm = normalizeLookupKey(query);
  const maxCompanies = limits.companies ?? 6;
  const maxCities = limits.cities ?? 3;
  const maxRoles = limits.roles ?? 3;

  if (!norm) {
    return {
      query: '',
      companies: directory.companies.slice(0, maxCompanies).map((c) => ({
        name: c.name,
        jobCount: c.jobCount,
        logoUrl: c.logoUrl,
        ticker: c.ticker,
        matchType: 'prefix',
      })),
      cities: directory.cities.slice(0, maxCities).map((c) => ({
        label: c.label,
        query: c.label,
        countryCode: c.countryCode,
      })),
      roles: POPULAR_ROLE_SUGGESTIONS.slice(0, maxRoles).map((r) => ({
        label: r.label,
        query: r.query,
      })),
    };
  }

  // 1. Company suggestions ranked: exact > alias/ticker > prefix > word-start prefix
  const companyBuckets: JobSearchSuggestionCompany[] = [];
  const seenCompanies = new Set<string>();
  const addCompany = (entry: ActiveCompanyEntry, matchType: JobSearchSuggestionCompany['matchType']) => {
    if (seenCompanies.has(entry.name) || companyBuckets.length >= maxCompanies) return;
    seenCompanies.add(entry.name);
    companyBuckets.push({
      name: entry.name,
      jobCount: entry.jobCount,
      logoUrl: entry.logoUrl,
      ticker: entry.ticker,
      matchType,
    });
  };

  for (const entry of directory.byExactName.get(norm) ?? []) addCompany(entry, 'exact');
  for (const entry of directory.byAlias.get(norm) ?? []) addCompany(entry, 'alias');

  if (companyBuckets.length < maxCompanies) {
    for (const entry of directory.companies) {
      if (entry.normalizedName.startsWith(norm)) {
        addCompany(entry, 'prefix');
        if (companyBuckets.length >= maxCompanies) break;
      }
    }
  }
  if (companyBuckets.length < maxCompanies && norm.length >= 2) {
    for (const entry of directory.companies) {
      if (entry.tokens.some((tok) => tok.startsWith(norm))) {
        addCompany(entry, 'word');
        if (companyBuckets.length >= maxCompanies) break;
      }
    }
  }

  // 2. City suggestions
  const cityBuckets: JobSearchSuggestionCity[] = [];
  const seenCities = new Set<string>();
  const exactCity = directory.citiesByAlias.get(norm);
  if (exactCity) {
    seenCities.add(exactCity.canonical);
    cityBuckets.push({ label: exactCity.label, query: exactCity.label, countryCode: exactCity.countryCode });
  }
  if (cityBuckets.length < maxCities) {
    for (const city of directory.cities) {
      if (seenCities.has(city.canonical)) continue;
      if (city.aliases.some((alias) => alias.startsWith(norm))) {
        seenCities.add(city.canonical);
        cityBuckets.push({ label: city.label, query: city.label, countryCode: city.countryCode });
        if (cityBuckets.length >= maxCities) break;
      }
    }
  }

  // 3. Role suggestions
  const roleBuckets: JobSearchSuggestionRole[] = [];
  for (const role of POPULAR_ROLE_SUGGESTIONS) {
    const labelLower = role.label.toLowerCase();
    if (
      labelLower.startsWith(norm)
      || labelLower.includes(norm)
      || role.keywords.some((kw) => kw.startsWith(norm) || norm.startsWith(kw))
    ) {
      roleBuckets.push({ label: role.label, query: role.query });
      if (roleBuckets.length >= maxRoles) break;
    }
  }

  return {
    query,
    companies: companyBuckets,
    cities: cityBuckets,
    roles: roleBuckets,
  };
}
