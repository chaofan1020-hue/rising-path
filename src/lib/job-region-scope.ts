import {
  extractDescriptionHeaderLocation,
  extractWorkdayUrlLocation,
  isBulkOrPlaceholderLocation,
  stripLocationHtml,
} from './job-location';

export const TARGET_REGION_KEYWORDS: Record<string, string[]> = {
  north_america: [
    'North America', 'North-American', 'NorthAmerican', 'Americas',
    'United States', 'USA', 'U.S.', 'Canada',
    // 常见的仅城市/州缩写地址
    'New York', 'San Francisco', 'Los Angeles', 'Seattle', 'Chicago', 'Boston', 'Austin',
    'Dallas', 'Houston', 'Atlanta', 'Denver', 'Miami', 'Philadelphia', 'Washington',
    'Jersey City', 'Newark', 'Palo Alto', 'Mountain View', 'Arlington', 'Raleigh',
    'Charlotte', 'Tampa', 'Orlando', 'Columbus', 'Wilmington', 'Fort Lauderdale',
    'Milwaukee', 'Colorado Springs', 'Baton Rouge', 'Fresno', 'San Antonio', 'Jacksonville',
    'San Diego', 'Toronto', 'Vancouver', 'Ottawa', 'Montreal', 'Mississauga', 'Quebec',
  ],
  australia: ['Australia', 'ANZ', 'Sydney', 'Melbourne', 'Brisbane', 'Perth', 'Adelaide', 'Canberra', 'Ballarat'],
  hong_kong: ['Hong Kong', 'Kowloon', 'Hong Kong Island'],
  singapore: ['Singapore'],
  united_kingdom: [
    'United Kingdom', 'UK', 'U.K.', 'England', 'Scotland', 'Wales', 'Northern Ireland',
    'London', 'Bournemouth', 'Bristol', 'Manchester', 'Edinburgh', 'Glasgow', 'Birmingham',
    'Leeds', 'Cardiff', 'Belfast', 'Cambridge', 'Oxford', 'Southampton', 'Reading', 'Guildford',
    'Crawley', 'Aberdeen', 'Newcastle', 'Sheffield', 'Liverpool',
  ],
};

// ATS feeds frequently use only a US state or territory abbreviation, for
// example "Albany, NY". Treat those location-only records as US roles without
// expanding database ILIKE filters to ambiguous two-letter abbreviations.
const US_STATE_OR_TERRITORY_CODES = 'al|ak|as|az|ar|ca|co|ct|de|dc|fl|ga|gu|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|mp|oh|ok|or|pa|pr|ri|sc|sd|tn|tx|ut|vt|vi|va|wa|wv|wi|wy';

const TARGET_PATTERNS: Array<[string, RegExp]> = [
  ['north_america', new RegExp(`\\b(north america|north-american|northamerican|americas|united states|usa|u\\.s\\.?|us|canada|ontario|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick|calgary|edmonton|waterloo|new york|san francisco|los angeles|seattle|chicago|boston|austin|dallas|houston|atlanta|denver|miami|philadelphia|washington|jersey city|newark|palo alto|mountain view|arlington|raleigh|charlotte|tampa|orlando|columbus|wilmington|fort lauderdale|milwaukee|colorado springs|baton rouge|fresno|san antonio|jacksonville|san diego|toronto|vancouver|ottawa|montreal|mississauga|quebec|${US_STATE_OR_TERRITORY_CODES})\\b`, 'i')],
  ['australia', /\b(australia|anz|sydney|melbourne|brisbane|perth|adelaide|canberra|ballarat)\b/i],
  ['hong_kong', /\b(hong kong|kowloon|hong kong island)\b/i],
  ['singapore', /\bsingapore\b/i],
  ['united_kingdom', /\b(united kingdom|u\.k\.?|uk|england|scotland|wales|northern ireland|london|bournemouth|bristol|manchester|edinburgh|glasgow|birmingham|leeds|cardiff|belfast|cambridge|oxford|southampton|reading|guildford|crawley|aberdeen|newcastle|sheffield|liverpool)\b/i],
];

/**
 * How the ATS feed treats jobs whose location is outside the target markets.
 *
 * - `target` (default): keep the historical behavior — drop the record at
 *   ingestion. This is the rollback position for `JOBS_FEED_REGION_FILTER`.
 * - `all`: ingest every record. The catalog then decides visibility, which is
 *   why the listing default is `region_scope=all` and the region dimension is
 *   backed by `country_code` (see migration 0161).
 * - `count`: keep dropping, but additionally record a per-country histogram so
 *   a full reconcile pass can measure exactly how many records and which
 *   countries the filter is discarding before the switch is flipped.
 */
export type RegionFilterMode = 'target' | 'all' | 'count' | 'market';

export function regionFilterMode(env: Record<string, string | undefined> = process.env): RegionFilterMode {
  const raw = String(env.JOBS_FEED_REGION_FILTER ?? '').trim().toLowerCase();
  if (raw === 'all' || raw === 'count' || raw === 'market') return raw;
  return 'target';
}

/** True when the ingestion gate must stop discarding non-target regions. */
export function regionFilterDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return regionFilterMode(env) === 'all';
}

/**
 * D11 global target markets whitelist (2026-12-23):
 * - North America: US, CA
 * - Europe (Western + Northern + Southern + Central/Eastern Europe; excludes RU/BY)
 * - Oceania: AU, NZ
 * - Asia target hubs: JP, KR, SG, HK, TW (explicitly excludes Mainland CN, IN, BR, LatAm, Africa, ME/other Asia)
 */
export const TARGET_MARKET_COUNTRY_CODES: ReadonlySet<string> = new Set([
  // North America
  'US', 'CA',
  // Europe (incl. Central & Eastern Europe; excludes RU, BY)
  'GB', 'DE', 'FR', 'NL', 'ES', 'SE', 'PL', 'IE', 'IT', 'CH', 'PT', 'BE', 'NO',
  'RO', 'FI', 'DK', 'AT', 'CZ', 'HU', 'UA', 'BG', 'LT', 'GR', 'LU', 'RS', 'SK',
  'CY', 'HR', 'EE', 'LV', 'MT', 'SI', 'MK', 'AL', 'MD', 'IS', 'BA', 'XK', 'ME',
  'MC', 'AD', 'SM',
  // Oceania
  'AU', 'NZ',
  // Asia target hubs (Hong Kong & Taiwan included; Mainland China CN excluded)
  'JP', 'KR', 'SG', 'HK', 'TW',
]);

export function isAllowedTargetCountryCode(code: string | null | undefined): boolean {
  const clean = String(code ?? '').trim().toUpperCase();
  return clean.length === 2 && TARGET_MARKET_COUNTRY_CODES.has(clean);
}

const EXPLICIT_TARGET_COUNTRY_RE = new RegExp(
  `\\b(`
  + `united states|united states of america|usa|u\\.s\\.a\\.?|u\\.s\\.|canada|`
  + `united kingdom|u\\.k\\.?|uk|england|scotland|wales|northern ireland|`
  + `germany|deutschland|france|netherlands|holland|spain|españa|sweden|sverige|poland|polska|`
  + `ireland|italy|italia|switzerland|schweiz|suisse|portugal|belgium|belgië|belgique|`
  + `norway|norge|romania|românia|finland|suomi|denmark|danmark|austria|österreich|`
  + `czech republic|czechia|hungary|magyarország|ukraine|bulgaria|lithuania|greece|luxembourg|`
  + `serbia|slovakia|cyprus|croatia|estonia|latvia|malta|slovenia|iceland|albania|moldova|`
  + `north macedonia|bosnia|montenegro|monaco|andorra|european union|`
  + `australia|new zealand|japan|south korea|republic of korea|singapore|hong kong|taiwan`
  + `)\\b`,
  'i',
);

const TARGET_MARKET_TEXT_RE = new RegExp(
  `\\b(`
  + `united states|usa|u\\.s\\.a?\\.?|canada|ontario|british columbia|alberta|quebec|québec|manitoba|nova scotia|toronto|vancouver|montreal|montréal|ottawa|calgary|waterloo|fort erie|new york|san francisco|los angeles|seattle|chicago|boston|austin|dallas|houston|atlanta|denver|miami|philadelphia|washington|palo alto|mountain view|san diego|san jose|raleigh|charlotte|minneapolis|detroit|phoenix|portland|salt lake city|pittsburgh|columbus|nashville|indianapolis|arlington|bellevue|cambridge|sunnyvale|cupertino|menlo park|santa clara|redmond|irvine|jersey city|hoboken|stamford|schenectady|niskayuna|waukesha|appleton|rio rancho|langhorne|roseville|palmetto|north america|`
  + `united kingdom|u\\.k\\.?|uk|gbr|england|scotland|wales|northern ireland|london|canary wharf|manchester|edinburgh|bristol|glasgow|birmingham|leeds|oxford|cambridge|belfast|cardiff|reading|ampthill|abingdon|greenock|`
  + `germany|deutschland|deu|berlin|munich|münchen|mnchen|frankfurt|hamburg|stuttgart|cologne|köln|dusseldorf|düsseldorf|aachen|leipzig|dresden|karlsruhe|bonn|friedrichshafen|manching|immenstaad|nordenham|wunstorf|`
  + `france|fra|paris|lyon|marseille|toulouse|nice|nantes|bordeaux|lille|strasbourg|elancourt|élancourt|velizy|vélizy|limours|gennevilliers|la ferté-saint-aubin|neuilly-sur-seine|massy|cannes|palaiseau|belfort|cholet|etrelles|meudon|chatellerault|bois-colombes|bois colombes|thonon|pont-audemer|buc|villeneuve d ascq|balma|`
  + `netherlands|holland|nld|amsterdam|rotterdam|utrecht|eindhoven|the hague|den haag|delft|hengelo|`
  + `spain|españa|esp|madrid|barcelona|valencia|seville|sevilla|malaga|málaga|bilbao|boadilla del monte|getafe|albacete|sant cugat|andoain|zamudio|`
  + `sweden|sverige|stockholm|gothenburg|göteborg|malmo|malmö|uppsala|`
  + `poland|polska|warsaw|warszawa|krakow|kraków|wroclaw|wrocław|gdansk|gdańsk|poznan|poznań|katowice|lodz|łódź|`
  + `ireland|dublin|cork|galway|limerick|`
  + `italy|italia|milan|milano|rome|roma|turin|torino|bologna|florence|firenze|naples|napoli|venice|`
  + `switzerland|schweiz|suisse|che|zurich|zürich|geneva|genève|basel|bern|lausanne|zug|meyrin|`
  + `portugal|lisbon|lisboa|porto|braga|`
  + `belgium|belgië|belgique|brussels|bruxelles|antwerp|ghent|leuven|zaventem|`
  + `norway|norge|oslo|bergen|trondheim|stavanger|`
  + `romania|românia|bucharest|bucurești|cluj|timisoara|iasi|`
  + `finland|suomi|helsinki|espoo|tampere|turku|oulu|`
  + `denmark|danmark|copenhagen|københavn|aarhus|odense|`
  + `austria|österreich|vienna|wien|graz|linz|salzburg|villach|zipf|`
  + `czech republic|czechia|prague|praha|brno|ostrava|`
  + `hungary|magyarország|budapest|debrecen|`
  + `ukraine|kyiv|kiev|lviv|kharkiv|odesa|`
  + `bulgaria|sofia|plovdiv|varna|`
  + `lithuania|vilnius|kaunas|`
  + `greece|athens|thessaloniki|`
  + `luxembourg|serbia|belgrade|novi sad|slovakia|bratislava|cyprus|nicosia|limassol|croatia|zagreb|split|estonia|tallinn|tartu|latvia|riga|malta|slovenia|ljubljana|iceland|reykjavik|albania|tirana|moldova|north macedonia|skopje|bosnia|sarajevo|montenegro|monaco|andorra|europe|european union|eu|eea|emea|`
  + `australia|sydney|melbourne|brisbane|perth|adelaide|canberra|hobart|gold coast|macquarie park|new south wales|victoria|queensland|western australia|new zealand|auckland|wellington|christchurch|anz|`
  + `japan|tokyo|osaka|yokohama|nagoya|fukuoka|kyoto|sapporo|shibuya|minato|shinjuku|`
  + `south korea|republic of korea|seoul|busan|incheon|pangyo|seongnam|suwon|cheonan|daejeon|`
  + `singapore|sgp|woodlands|changi|jurong|inflight catering centre|airfreight terminal 5|`
  + `hong kong|kowloon|one island east|central,? hk|hk-one es|exchange square|`
  + `taiwan|taipei|hsinchu|taichung|kaohsiung|taoyuan|new taipei|`
  + `alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|west virginia|wisconsin|wyoming`
  + `)\\b`,
  'i',
);

const US_STATE_COMMA_RE = /,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)(?:\b|$)/;
const CA_PROVINCE_COMMA_RE = /,\s*(?:ON|QC|BC|AB|MB|SK|NS|NB|NL|PE)(?:\b|$)/;
const AU_STATE_COMMA_RE = /,\s*(?:NSW|VIC|QLD|SA|TAS|ACT|NT)(?:\b|$)/;

const NON_TARGET_MARKET_TEXT_RE = new RegExp(
  `\\b(`
  // India
  + `india|ind-blr|ind-hyd|ind-pun|ind-maa|ind-bom|ind-del|bengaluru|bangalore|hyderabad|pune|chennai|mumbai|bombay|gurugram|gurgaon|noida|kolkata|calcutta|new delhi|delhi|ahmedabad|kochi|cochin|jaipur|chandigarh|coimbatore|indore|thiruvananthapuram|trivandrum|vadodara|mysuru|mysore|nagpur|visakhapatnam|dehradun|lucknow|perungalathur|bhoruka tech park|tamil nadu|karnataka|maharashtra|telangana|uttar pradesh|haryana|west bengal|gujarat|kerala|dlf cybercity|dlf it park|shivaji gardens|`
  // Brazil & Latin America
  + `brazil|brasil|sao paulo|rio de janeiro|belo horizonte|curitiba|porto alegre|florianopolis|campinas|recife|salvador|fortaleza|brasilia|resende|blumenau|goiania|barueri|macae|niteroi|rio branco|rio claro|rio verde|manaus|ilheus|campo grande|cajamar|br-rj-|bra barueri|`
  + `latin america|latam|south america|mexico|mexico city|ciudad de mexico|cdmx|guadalajara|monterrey|tijuana|queretaro|puebla|cancun|boca del rio|tecate|apodaca|cabo san lucas|baja california|sonora|nayarit|ixtlan del rio|chiapas|zapopan|zacualtipan|ciudad del carmen|campeche|tabasco|cunduacan|`
  + `colombia|bogota|medellin|cali|barranquilla|valle del cauca|`
  + `argentina|buenos aires|cordoba|rosario|mendoza|`
  + `chile|santiago|valparaiso|las condes|providencia|concepcion|peru|lima|arequipa|costa rica|san jose,? costa rica|heredia|uruguay|montevideo|ecuador|quito|guayaquil|francisco de orellana|orellana|panama|guatemala|dominican republic|santo domingo|haina,? dom|el salvador|honduras|nicaragua|bolivia|paraguay|asuncion|venezuela|caracas|guyana|trinidad and tobago|port of spain|bahamas|nassau|cuba|guantanamo|`
  // Mainland China & Macau (explicitly excluded per D11; HK & TW are allowed)
  + `mainland china|p\\.r\\.c\\.?|prc|china|beijing|shanghai|shenzhen|guangzhou|hangzhou|chengdu|suzhou|nanjing|wuhan|xi'an|xian|chongqing|tianjin|dalian|qingdao|xiamen|ningbo|hefei|changsha|zhengzhou|fuzhou|zhuhai|dongguan|foshan|wuxi|kunshan|jinan|jining|shenyang|harbin|taicang|pinghu|anting|yinchuan|xiangtan|changchun|nantong|changzhou|jiaxing|shaoxing|wuhu|taizhou|yangzhou|zhenjiang|yantai|weifang|huizhou|zhongshan|jiangmen|langfang|baoding|shijiazhuang|taiyuan|kunming|guiyang|nanning|haikou|urumqi|lanzhou|nanchang|pingxiang|zunyi|quzhou|shaoguan|pingdingshan|yancheng|wenzhou|quanzhou|zhangjiagang|changshu|jiangyin|yiwu|macau|macao|`
  // Other Asia & Middle East
  + `malaysia|bukit jalil|kuala lumpur|kl eco city|penang|pulau pinang|bayan lepas|melaka|malacca|kulim|johor|petaling jaya|cyberjaya|selangor|putrajaya|bangsar south|senai|,\\s*mys\\b|`
  + `philippines|manila|makati|taguig|bgc|cebu|lapu[- ]?lapu|pasig|pasay city|quezon city|davao|manulife chinabank|cagayan|zamboanga|leyte|bulacan|olongapo|pagadian|bataan|tanauan|calamba|laguna|phl remote|phl site|`
  + `vietnam|ho chi minh|hanoi|da nang|`
  + `thailand|bangkok|chonburi|chon buri|rayong|ayutthaya|pathum thani|samut prakan|chiang mai|phuket|laos|vientiane|myanmar|yangon|brunei|papua new guinea|port moresby|diego garcia|`
  + `indonesia|jakarta|bandung|surabaya|bali|pasuruan|kejayan|nongsa|batam|medan|tangerang|south tangerang|`
  + `hosur|savli|maneja|sanand|oragadam|sorocaba|irapuato|saltillo|silao|aguascalientes|chihuahua|hermosillo|reynosa|matamoros|juarez|toluca|san luis potosi|`
  + `pakistan|karachi|lahore|islamabad|bangladesh|dhaka|sri lanka|colombo|nepal|kathmandu|cambodia|phnom penh|mongolia|`
  + `israel|tel aviv|haifa|jerusalem|herzliya|petah tikva|ra'anana|raanana|beer sheva|yokneam|rehovot|palestine|ramallah|rawabi|`
  + `united arab emirates|u\\.a\\.e\\.?|uae|dubai|abu dhabi|sharjah|saudi arabia|riyadh|jeddah|dammam|alkhobar|al khobar|qatar|doha|kuwait|bahrain|manama|oman|muscat|jordan|amman|lebanon|beirut|iraq|egypt|cairo|alexandria,? egypt|`
  + `turkey|turkiye|istanbul|sisli|ankara|izmir|armenia|yerevan|azerbaijan|baku|kazakhstan|almaty|astana|uzbekistan|tashkent|tbilisi|`
  // Africa
  + `africa|south africa|johannesburg|cape town|pretoria|durban|nigeria|lagos|abuja|kenya|nairobi|morocco|casablanca|rabat|tunisia|tunis|ghana|accra|ethiopia|addis ababa|tanzania|uganda|rwanda|kigali|angola|luanda|algeria|senegal|mauritius|libya|tripoli|abidjan|ivory coast|cote d'ivoire|cote d’ivoire|cameroon|djibouti|mozambique|zambia|kabwe|botswana|mauritania|sudan|namibia|walvis bay|port gentil|burkina faso|democratic republic of the congo|congo,? democratic republic|`
  // Sanctioned Europe
  + `russia|russian federation|moscow|saint petersburg|st\\. petersburg|novosibirsk|belarus|minsk`
  + `)\\b`,
  'i',
);

// CJK non-target markers must NOT use ASCII `\b` (which never matches around CJK characters).
const NON_TARGET_CJK_RE = /(?:中国大陆|中国|北京|上海|深圳|广州|杭州|成都|苏州|南京|武汉|西安|重庆|天津|太仓|平湖|安亭|银川|湘潭|长春|南通|常州|嘉兴|无锡|昆山|大连|青岛|厦门|宁波|合肥|长沙|郑州|南昌|萍乡|遵义|温州|衢州|韶关)/;

function stripDiacritics(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Case-sensitive 2-letter non-target ISO country codes embedded in multi-part
// ATS locations such as SuccessFactors "Pinghu, CN, 314200" or "Chonburi, TH, 20110".
// Excludes ALL US state codes (MA, AZ, AR, CO, ID, IN, LA, MO, PA, SC, SD, TN...),
// CA provinces, AU states, and German state codes (BY, TH). Also guarded against
// European province collisions (e.g. Cuneo, CN, IT / Brindisi, BR, IT) by
// requiring no target-country ISO2 token in the same location string.
const UNAMBIGUOUS_NON_TARGET_ISO2_RE = /(?:^|,\s*)(?:CN|BR|MX|MY|PH|VN|AE|ZA|RU|CL|CR|TR|EG|NG|KE|PK|BD|LK|EC|UY|QA|KW|BH|OM|JO|LB|KZ|UZ|AM|KH|MM)(?:\s*(?:,|$|\d{4,6}\b))|^CN\s+[A-Z]/;
const THAILAND_ISO2_RE = /(?:^|,\s*)TH(?:\s*(?:,|$|\d{4,6}\b))/;
const TARGET_COUNTRY_ISO2_GUARD_RE = /(?:^|,\s*)(?:US|CA|GB|UK|DE|FR|IT|ES|NL|CH|AT|BE|SE|NO|DK|FI|PL|CZ|HU|RO|PT|IE|AU|NZ|JP|KR|SG|HK|TW)(?:\s*(?:,|$|\d))/;
// India 6-digit PIN code with ", IN," never collides with 5-digit US ZIP codes.
const INDIA_PIN_ISO2_RE = /,\s*IN,\s*\d{6}\b/;

// Case-sensitive 3-letter non-target ISO-3 country codes (Stage U8-1).
// Catches corporate Workday/SuccessFactors strings such as "Zapopan, MEX",
// "CHN - Zhejiang - Wenzhou", "IND BLR Divyasree", "Tanauan City, PHL, 4232",
// "Cajamar, BRA", "Client Site - IDN - Nongsa" without matching English words.
const UNAMBIGUOUS_NON_TARGET_ISO3_RE = /(?:^|[\s,;/|(-])(?:CHN|MEX|BRA|PHL|IDN|MYS|VNM|THA|SAU|ZAF|RUS|BLR|ARG|CHL|CRI|TUR|EGY|NGA|KEN|PAK|BGD|LKA|ECU|URY|QAT|KWT|BHR|OMN|JOR|LBN|PRY)(?:$|[\s,;/|)-])/;
const INDIA_ISO3_RE = /(?:^|[\s,;/|(-])IND(?:$|[\s,;/|)-])/;
const DELIMITED_NON_TARGET_ISO3_RE = /(?:^|,\s*|\s-\s)(?:ARE|PER|DOM|COL)(?:$|\s*,|\s*-|\s+\d)/;

// Explicit parenthetical Mainland-China city tag in job titles (used ONLY when
// location/country are completely missing or "unknown").
const TITLE_EXPLICIT_CN_CITY_RE = /[（(]\s*(?:太仓|平湖|安亭|上海|北京|深圳|广州|杭州|成都|苏州|南京|武汉|西安|重庆|天津|大连|青岛|厦门|宁波|合肥|长沙|郑州|无锡|昆山|常熟|张家港|南通|常州|嘉兴|烟台|银川|湘潭|长春|中国|中国大陆)\s*[）)]/;

function extractSuccessFactorsUrlCityHint(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    // SuccessFactors RMK URLs: /job/{City-and-Title-Slug}/{numericId}/
    const m = url.pathname.match(/\/job\/([^/]+)\/\d+\/?$/i);
    if (!m) return null;
    const slug = decodeURIComponent(m[1]).replace(/[-_]+/g, ' ').trim();
    // Only inspect the leading 1–3 words (the city prefix RMK prepends to the slug)
    const leading = slug.split(/\s+/).slice(0, 3).join(' ');
    return leading || null;
  } catch {
    return null;
  }
}

export interface MarketDecisionInput {
  location?: string | null;
  country?: string | null;
  countryCode?: string | null;
  jobUrl?: string | null;
  description?: string | null;
  title?: string | null;
}

/**
 * Evaluate D11 global target market policy:
 * - `'allow'`: explicitly inside US/CA, Europe (incl. CEE, excl. RU/BY), AU/NZ, JP/KR/SG/HK/TW.
 * - `'reject'`: explicitly in excluded market (CN Mainland, IN, BR, LatAm, Africa, non-target Asia/ME, RU/BY).
 * - `'unknown'`: genuinely ambiguous / global / remote without country evidence.
 */
export function detectMarketDecision(input: MarketDecisionInput): 'allow' | 'reject' | 'unknown' {
  const cc = String(input.countryCode ?? '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(cc)) {
    return TARGET_MARKET_COUNTRY_CODES.has(cc) ? 'allow' : 'reject';
  }

  let locText = stripLocationHtml(input.location);
  const countryText = stripLocationHtml(input.country);

  if (isBulkOrPlaceholderLocation(locText) && !countryText) {
    const rescued = extractWorkdayUrlLocation(input.jobUrl)
      || extractDescriptionHeaderLocation(input.description);
    if (rescued) locText = rescued;
  }

  const combined = [locText, countryText].filter(Boolean).join(', ').trim();
  if (!combined || /^unknown$/i.test(combined)) {
    // When upstream delivered no location at all (e.g. unhydrated SuccessFactors
    // listing), still reject explicit excluded-market city prefixes in the URL
    // slug (e.g. `/job/Taicang-.../1469308833/`, `/job/Mexico-City-.../123/`) or
    // explicit Chinese parenthetical city tags in the title (e.g. `（太仓）`).
    const titleStr = String(input.title ?? '').trim();
    if (titleStr && TITLE_EXPLICIT_CN_CITY_RE.test(titleStr)) {
      return 'reject';
    }
    const urlCity = extractSuccessFactorsUrlCityHint(input.jobUrl);
    if (urlCity) {
      if (/\b(?:hong kong|taiwan|taipei|kowloon|hsinchu|taichung|kaohsiung|taoyuan)\b/i.test(urlCity)) {
        return 'allow';
      }
      const sanitizedUrlCity = stripDiacritics(urlCity)
        .replace(/\bnew\s+mexico\b/gi, 'US_NEW_MEXICO')
        .replace(/\b(?:west|south)\s+jordan\b/gi, 'US_UTAH_JORDAN');
      if (NON_TARGET_MARKET_TEXT_RE.test(sanitizedUrlCity) || NON_TARGET_CJK_RE.test(urlCity)) {
        return 'reject';
      }
    }
    return 'unknown';
  }

  // Check exact 2-letter ISO code in `country` field (excluding ambiguous US state codes when no non-US cue)
  if (/^[A-Za-z]{2}$/.test(countryText)) {
    const iso = countryText.toUpperCase();
    if (TARGET_MARKET_COUNTRY_CODES.has(iso)) return 'allow';
    if (iso === 'CN' || iso === 'IN' || iso === 'BR' || iso === 'MX' || iso === 'MY' || iso === 'PH' || iso === 'VN' || iso === 'TH' || iso === 'ID' || iso === 'AE' || iso === 'IL' || iso === 'SA' || iso === 'ZA' || iso === 'RU' || iso === 'BY' || iso === 'CO' || iso === 'PE' || iso === 'AR' || iso === 'CL' || iso === 'CR' || iso === 'TR' || iso === 'EG') {
      // Guard `IN` (Indiana) / `ID` (Idaho) / `CO` (Colorado) / `AR` (Arkansas) when location clearly has a US cue
      if ((iso === 'IN' || iso === 'ID' || iso === 'CO' || iso === 'AR')
        && /\b(?:united states|usa|u\.s\.|indianapolis|bloomington|fort wayne|indiana|boise|idaho|denver|colorado|little rock|arkansas)\b/i.test(locText)) {
        return 'allow';
      }
      return 'reject';
    }
  }

  // Guard 1: "Hong Kong, China" / "Taiwan, China" — HK and TW are explicitly ALLOWED per D11.
  if (/\b(?:hong kong|taiwan|taipei|kowloon|hsinchu|taichung|kaohsiung|taoyuan)\b/i.test(combined)) {
    return 'allow';
  }
  // Guard 2: US State of Georgia ("Atlanta-Georgia-United States", "Georgia, Atlanta").
  if (/\bgeorgia\b/i.test(combined) && /\b(?:united states|usa|u\.s\.|atlanta|alpharetta|savannah|marietta|augusta|warner robins|roswell|macon|decatur|kennesaw|norcross|duluth)\b/i.test(combined)) {
    return 'allow';
  }
  // Guard 3: South Korea Gyeonggi-do even if upstream mistakenly appended ", Dominican Republic".
  if (/\b(?:gyeonggi-do|seoul)\b/i.test(combined)) {
    return 'allow';
  }
  // Guard 4: US cities that collide with non-target country/city names
  // ("Rio Rancho" is New Mexico, US; "Alexandria - 56308" is Minnesota, US).
  if (/\brio\s+rancho\b/i.test(combined) || /\balexandria\s*[-,]\s*(?:56308|va|mn|la)\b/i.test(combined)) {
    return 'allow';
  }

  // Strip deceptive substrings and split glued camelCase/underscore tokens
  // (e.g. "ShanghaiCHN", "INDPune", "VietnamDa Nang", "Shanghai_Tianshan",
  // "PHL_REMOTE_Pasig") so word boundaries catch leaked non-target plant codes.
  // - "New Mexico" is a US state (must not trigger "Mexico")
  // - "West Jordan" / "South Jordan" are Utah cities (must not trigger "Jordan")
  // - "Baja California" is Mexican (must not trigger US "California")
  // - "Santiago de Compostela" is Spanish (must not trigger "Santiago", Chile)
  const asciiCombined = stripDiacritics(combined);
  const tokenSplit = asciiCombined
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z]{2,})/g, '$1 $2')
    .replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z])([A-Z][a-z])/g, '$1 $2');
  const sanitizeForNonTarget = (src: string) => src
    .replace(/\bnew\s+mexico\b/gi, 'US_NEW_MEXICO')
    .replace(/\b(?:west|south)\s+jordan\b/gi, 'US_UTAH_JORDAN')
    .replace(/\bsantiago\s+de\s+compostela\b/gi, 'ES_SANTIAGO_DE_COMPOSTELA')
    .replace(/\bcordoba\b(?=[^;]*\b(?:spain|espana)\b)/gi, 'ES_CORDOBA');
  const sanitizedUnsplit = sanitizeForNonTarget(asciiCombined);
  const sanitizedSplit = sanitizeForNonTarget(tokenSplit);
  const sanitizedForTarget = asciiCombined
    .replace(/\bbaja\s+california(?:\s+sur)?\b/gi, 'MX_BAJA_CALIF')
    .replace(/\bnorth\s+america\/mex\b/gi, 'MX_REGION')
    .replace(/\bthink\s+academy\s+canada\b/gi, 'THINK_ACADEMY_OFFICE');

  const hasTargetIso2 = TARGET_COUNTRY_ISO2_GUARD_RE.test(combined);
  const hasIso2NonTarget = !hasTargetIso2 && (
    UNAMBIGUOUS_NON_TARGET_ISO2_RE.test(combined)
    || (THAILAND_ISO2_RE.test(combined) && !/\b(?:germany|deutschland|thuringen|thuringia)\b/i.test(asciiCombined))
    || INDIA_PIN_ISO2_RE.test(combined)
  );
  const hasIso3NonTarget = UNAMBIGUOUS_NON_TARGET_ISO3_RE.test(combined)
    || (INDIA_ISO3_RE.test(combined) && !/\b(?:indiana|indianapolis)\b/i.test(asciiCombined))
    || DELIMITED_NON_TARGET_ISO3_RE.test(combined);
  const hasNonTarget = NON_TARGET_MARKET_TEXT_RE.test(sanitizedUnsplit)
    || NON_TARGET_MARKET_TEXT_RE.test(sanitizedSplit)
    || NON_TARGET_CJK_RE.test(combined)
    || hasIso2NonTarget
    || hasIso3NonTarget;
  const hasExplicitTargetCountry = EXPLICIT_TARGET_COUNTRY_RE.test(sanitizedForTarget);
  const hasWeakTarget = TARGET_MARKET_TEXT_RE.test(sanitizedForTarget)
    || hasTargetIso2
    || US_STATE_COMMA_RE.test(sanitizedForTarget)
    || CA_PROVINCE_COMMA_RE.test(sanitizedForTarget)
    || AU_STATE_COMMA_RE.test(sanitizedForTarget);

  // Stage U4-4 Golden Precedence Rule:
  // When an explicit non-target country/city is present (e.g. "Ahmedabad, GJ, IN, India",
  // "Jakarta, ID, Indonesia", "Lima, PE, Peru", "Bogotá, CO, Colombia",
  // "Hyderabad - Phoenix Aquila, India", "Tecate Baja, California, Mexico"),
  // weak 2-letter state codes (, IN / , ID / , PE / , CO / , AR / , SA / , SC)
  // and US city substrings ("Phoenix", "California") MUST NEVER override it.
  // Only allow mixed rows that explicitly name a genuine target country alongside it
  // (e.g. "Singapore; Kuala Lumpur, Malaysia" or "London, UK; Dubai, UAE"), excluding
  // town names colliding with European countries ("Albania, Colombia" / "Montenegro, Brazil").
  if (hasNonTarget) {
    if (hasExplicitTargetCountry) {
      const onlyCollidingTown = /\b(?:albania,\s*colombia|montenegro,\s*rio grande do sul,\s*brazil|santiago,\s*chile)\b/i.test(combined);
      // Stage S12-4: Reject upstream country-appended corruptions like
      // "Tel Aviv, 05, IL, United States" (IL collided with Illinois) or
      // "Chennai, DLF IT Park, Italy" (IT collided with Italy) when no real
      // second site separated by ';' or '|' exists in the target country.
      const isSingleSiteCorruptedCountry =
        !combined.includes(';')
        && !combined.includes('|')
        && (
          (/\btel\s+aviv\b/i.test(asciiCombined) && /,\s*IL\s*,\s*United\s+States\b/i.test(asciiCombined))
          || (/\bchennai\b/i.test(asciiCombined) && /\b(?:dlf\s+it\s+park|it\s+park)\b[^;]*\bitaly\b/i.test(asciiCombined))
        );
      if (!onlyCollidingTown && !isSingleSiteCorruptedCountry) return 'allow';
    }
    return 'reject';
  }
  if (hasExplicitTargetCountry || hasWeakTarget) return 'allow';
  return 'unknown';
}

export function isTargetMarketAllowed(input: MarketDecisionInput): boolean {
  return detectMarketDecision(input) !== 'reject';
}

export function getTargetRegion(location?: string | null, country?: string | null): string | null {
  const value = `${location || ''} ${country || ''}`.trim();
  if (!value) return null;
  for (const [region, pattern] of TARGET_PATTERNS) {
    if (pattern.test(value)) return region;
  }
  return null;
}

export function isTargetRegion(location?: string | null, country?: string | null): boolean {
  return getTargetRegion(location, country) !== null;
}

export function isExcludedRegion(location?: string | null, country?: string | null): boolean {
  const value = `${location || ''} ${country || ''}`.trim();
  return /\b(germany|france|italy|spain|netherlands|ireland|switzerland|belgium|sweden|denmark|norway|finland|austria|portugal|poland|czech|czechia|luxembourg|greece|romania|hungary|european union|europe|berlin|munich|münchen|dusseldorf|düsseldorf|kronberg|frankfurt|hamburg|amsterdam|brussels|paris|madrid|lisbon|warsaw|bucharest|rome|roma|milan|oslo|stockholm|copenhagen|helsinki|vienna|zurich|geneva|prague|krakow|sevilla|brest)\b/i.test(value);
}

function targetRegionKeywords(): string[] {
  return Object.values(TARGET_REGION_KEYWORDS)
    .flat()
    // PostgREST's `or()` grammar treats commas as clause separators. A raw
    // comma inside an ILIKE value cannot be escaped reliably across client
    // versions, so omit those overly-specific aliases; the surrounding city
    // and country keywords still keep the region covered without breaking the
    // entire query.
    .filter((keyword) => !keyword.includes(','));
}

/**
 * ILIKE patterns shared by the public jobs list and
 * `list_active_company_options`. Keep the SQL twin in
 * `0126_target_region_company_options.sql` in sync.
 */
export function targetRegionIlikePatterns(): string[] {
  return targetRegionKeywords().map((keyword) => `%${keyword.replace(/[\\%_]/g, (character) => `\\${character}`)}%`);
}

export function targetRegionPostgrestClauses(): string[] {
  return targetRegionKeywords().map((keyword) => `region.ilike.%${keyword.replace(/[\\%_,()]/g, (character) => `\\${character}`)}%`);
}

const CONFIGURED_REGION_KEYWORDS: Record<string, string[]> = {
  '北美': ['North America', 'North-American', 'NorthAmerican', ...TARGET_REGION_KEYWORDS.north_america],
  '美国': TARGET_REGION_KEYWORDS.north_america.filter((keyword) => !['Canada', 'Toronto', 'Vancouver', 'Ottawa', 'Montreal', 'Mississauga', 'Quebec'].includes(keyword)),
  '加拿大': ['Canada', 'Toronto', 'Vancouver', 'Ottawa', 'Montreal', 'Mississauga', 'Quebec'],
  '英国': TARGET_REGION_KEYWORDS.united_kingdom,
  '澳大利亚': TARGET_REGION_KEYWORDS.australia,
  '香港': TARGET_REGION_KEYWORDS.hong_kong,
  '新加坡': TARGET_REGION_KEYWORDS.singapore,
};

const CONFIGURED_REGION_SCOPE_KEYS: Record<string, string[]> = {
  '北美': ['us', 'canada'],
  '美国': ['us'],
  '加拿大': ['canada'],
  '英国': ['uk'],
  '澳大利亚': ['australia'],
  '香港': ['hong_kong'],
  '新加坡': ['singapore'],
};

/**
 * Indexed listing filters backed by the `jobs_listing` view (migration 0134).
 * `region_market` classifies a single market; `region_group` additionally
 * lumps the United States and Canada together as `north_america`, so every
 * supported market filter is one equality predicate instead of dozens of
 * `region ILIKE` clauses. A multi-value column would force the planner to
 * sort instead of returning rows in `updated_at` order.
 */
export type RegionListingFilter = {
  column: 'region_market' | 'region_group';
  value: string;
};

const REGION_LISTING_FILTERS: Record<string, RegionListingFilter> = {
  '北美': { column: 'region_group', value: 'north_america' },
  '美国': { column: 'region_market', value: 'us' },
  '加拿大': { column: 'region_market', value: 'canada' },
  '英国': { column: 'region_market', value: 'uk' },
  '澳大利亚': { column: 'region_market', value: 'australia' },
  '香港': { column: 'region_market', value: 'hong_kong' },
  '新加坡': { column: 'region_market', value: 'singapore' },
};

/**
 * Collapses the selected market labels into one indexed predicate. Returns
 * `null` when the selection mixes columns or contains a custom configuration
 * value; callers then keep the legacy ILIKE behavior for full compatibility.
 */
export function configuredRegionListingFilter(regions: string[]): RegionListingFilter | null {
  if (regions.length === 0) return null;
  let filter: RegionListingFilter | null = null;
  for (const region of regions) {
    const candidate = REGION_LISTING_FILTERS[region.trim()];
    if (!candidate) return null;
    if (filter && filter.column !== candidate.column) return null;
    filter = candidate;
  }
  return filter;
}

/** Stable database values used by the AI-match retrieval RPC. */
export function configuredRegionScopeKeys(regions: string[]): string[] {
  return [...new Set(regions.flatMap((region) => CONFIGURED_REGION_SCOPE_KEYS[region.trim()] || []))];
}

export function targetRegionScopeKeys(): string[] {
  return ['us', 'canada', 'uk', 'australia', 'hong_kong', 'singapore'];
}

/**
 * Mainland-China labels the resume/region UI can emit (canonical cn_t1/cn_t2
 * and the raw labels they resolve from). They all collapse to the single AI
 * retrieval scope `china` added by migration 0195.
 */
const CHINA_REGION_LABELS = [
  'cn_t1', 'cn_t2', 'cn',
  '国内一线', '国内二三线', '国内一线（北上深杭）', '国内二三线（新一线/省会）',
  '北上深杭', '北上广深', '一线', '新一线', '二三线', '省会', '中国', '国内',
];

const AI_MATCH_REGION_SCOPE_KEYS: Record<string, string[]> = {
  ...CONFIGURED_REGION_SCOPE_KEYS,
  ...Object.fromEntries(CHINA_REGION_LABELS.map((label) => [label, ['china']])),
};

/**
 * Region scopes for the AI-match v2 retrieval path (migration 0195). Same as
 * the legacy map plus mainland China. `configuredRegionScopeKeys` stays
 * untouched because /api/ai/match still calls v7, whose classification does
 * not know `china`.
 */
export function configuredAiMatchRegionScopeKeys(regions: string[]): string[] {
  return [...new Set(regions.flatMap((region) => AI_MATCH_REGION_SCOPE_KEYS[region.trim()] || []))];
}

/** Scope union for an AI-match search with no explicit region preference. */
export function aiMatchTargetRegionScopeKeys(): string[] {
  return [...targetRegionScopeKeys(), 'china'];
}

/**
 * Market scopes covered by each grouping returned from `getTargetRegion`.
 * `north_america` intentionally spans both countries because feeds frequently
 * only publish city or state names, which cannot be split into `us`/`canada`
 * without a second lookup.
 */
const TARGET_REGION_TO_SCOPES: Record<string, string[]> = {
  north_america: ['us', 'canada'],
  united_kingdom: ['uk'],
  australia: ['australia'],
  hong_kong: ['hong_kong'],
  singapore: ['singapore'],
};

/**
 * JS twin of the SQL helper `public.ai_match_region_scope`, used only by the
 * bounded emergency fallback of the AI-match retrieval so that it can filter a
 * small candidate page in memory instead of scanning the `jobs` table again.
 */
export function regionMatchesScopeKeys(region: string | null | undefined, scopes: string[]): boolean {
  if (scopes.length === 0) return true;
  const key = getTargetRegion(region, null);
  if (!key) return false;
  const keys = TARGET_REGION_TO_SCOPES[key] || [];
  return keys.some((scope) => scopes.includes(scope));
}

function escapePostgrestLike(value: string): string {
  return value.replace(/[\\%_,()]/g, (character) => `\\${character}`);
}

/**
 * Converts the user-facing market labels into the city/country strings stored
 * by job feeds. Keep the raw value too, so custom administrator config values
 * remain usable without a code deployment.
 */
export function configuredRegionPostgrestClauses(regions: string[]): string[] {
  const clauses = new Set<string>();
  for (const region of regions) {
    const value = region.trim();
    if (!value) continue;
    for (const keyword of [value, ...(CONFIGURED_REGION_KEYWORDS[value] || [])]) {
      clauses.add(`region.ilike.%${escapePostgrestLike(keyword)}%`);
    }
  }
  return [...clauses];
}

/** SQL ILIKE patterns for the database-side AI match candidate retrieval. */
export function configuredRegionSearchPatterns(regions: string[]): string[] {
  const patterns = new Set<string>();
  for (const region of regions) {
    const value = region.trim();
    if (!value) continue;
    for (const keyword of [value, ...(CONFIGURED_REGION_KEYWORDS[value] || [])]) {
      patterns.add(`%${keyword.replace(/[\\%_]/g, (character) => `\\${character}`)}%`);
    }
  }
  return [...patterns];
}

export function targetRegionSearchPatterns(): string[] {
  return targetRegionIlikePatterns();
}
