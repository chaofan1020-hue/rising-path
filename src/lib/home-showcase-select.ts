/**
 * Pure Tech & Finance Mega-Cap Selection & Interleaving Engine (Stage U8-15).
 *
 * Strictly enforces:
 *   - Curated flagship Technology & Finance mega-cap employers only;
 *   - At most 1 highest-scoring recent role per company (zero clustering);
 *   - Clean English/international titles & core tech/finance specialty domains;
 *   - Strict Tech <-> Finance alternating interleaving.
 */

export type ShowcaseBucket = 'tech' | 'finance';

export const MEGA_TECH_BRANDS: readonly string[] = [
  'Google', 'NVIDIA', 'OpenAI', 'Apple', 'Anthropic', 'Meta', 'Stripe', 'Microsoft',
  'Amazon', 'Databricks', 'ByteDance', 'Cloudflare', 'Snowflake', 'SpaceX', 'Palantir',
  'Netflix', 'Uber', 'Airbnb', 'Salesforce', 'Oracle', 'TikTok', 'AMD', 'Broadcom',
  'Qualcomm', 'Adobe', 'PayPal', 'Robinhood', 'Cisco', 'IBM', 'Intel', 'SAP',
  'Datadog', 'CrowdStrike', 'Coinbase',
];

export const MEGA_FINANCE_BRANDS: readonly string[] = [
  'Goldman Sachs', 'JPMorgan Chase', 'Morgan Stanley', 'Jane Street', 'BlackRock',
  'Citadel', 'Citadel Securities', 'Citigroup', 'Bank of America', 'Point72',
  'Bloomberg', 'Two Sigma', 'Blackstone', 'Visa', 'Barclays', 'UBS', 'Optiver',
  'Mastercard', 'IMC', 'Hudson River Trading', 'Jump Trading', 'HSBC', 'Capital One',
  'Fidelity Investments', 'Wells Fargo', 'Deutsche Bank', 'RBC', 'Scotiabank',
  'TD Bank', 'BMO Financial Group', 'S&P Global', 'D. E. Shaw', 'KKR',
];

const TECH_RANK = new Map(MEGA_TECH_BRANDS.map((name, idx) => [name.toLowerCase(), idx]));
const FINANCE_RANK = new Map(MEGA_FINANCE_BRANDS.map((name, idx) => [name.toLowerCase(), idx]));
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const EXCLUDED_TITLE_RE = /\b(?:warehouse|driver|janitor|custodian|security guard|delivery station|fulfillment center|store associate|branch teller|call center|forklift|mechanic)\b/i;

export interface ShowcaseCandidateRow {
  id: number | string;
  title: string | null;
  company: string | null;
  company_id?: number | null;
  region?: string | null;
  city?: string | null;
  country_code?: string | null;
  direction?: string | null;
  specialty_domain?: string | null;
  employment_kind?: string | null;
  job_type?: string | null;
  employment_type?: string | null;
  employment_category?: string | null;
  workplace_type?: string | null;
  salary_range?: string | null;
  experience_min_years?: number | null;
  experience_max_years?: number | null;
  sponsorship?: string | null;
  field_evidence?: Record<string, unknown> | null;
  posted_at?: string | null;
  first_seen_at?: string | null;
  created_at?: string | null;
  valid_through?: string | null;
  apply_url?: string | null;
  job_url?: string | null;
  source_url?: string | null;
  is_active?: boolean | null;
  logo_url?: string | null;
  industry?: string | null;
  listed_status?: string | null;
  ticker?: string | null;
  exchange?: string | null;
  employee_range?: string | null;
  employees?: number | null;
  headquarters?: string | null;
  website?: string | null;
  short_desc?: string | null;
  domain?: string | null;
}

export interface ShowcaseBrandMatch {
  bucket: ShowcaseBucket;
  rank: number;
}

export function classifyShowcaseBrand(company: string | null | undefined): ShowcaseBrandMatch | null {
  const key = String(company ?? '').trim().toLowerCase();
  if (!key) return null;
  const tRank = TECH_RANK.get(key);
  if (tRank !== undefined) return { bucket: 'tech', rank: tRank };
  const fRank = FINANCE_RANK.get(key);
  if (fRank !== undefined) return { bucket: 'finance', rank: fRank };
  return null;
}

function effectiveTimestampMs(row: ShowcaseCandidateRow): number {
  for (const raw of [row.posted_at, row.first_seen_at, row.created_at]) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function scoreCandidate(
  row: ShowcaseCandidateRow,
  bucket: ShowcaseBucket,
  nowMs: number,
): number {
  const title = String(row.title ?? '').trim();
  if (!title || title.length < 4 || EXCLUDED_TITLE_RE.test(title)) return -1e6;

  let score = 0;
  if (!CJK_RE.test(title)) score += 60;
  else score -= 40;

  if (row.specialty_domain === bucket) score += 28;
  else if (row.specialty_domain === 'tech' || row.specialty_domain === 'finance') score += 14;
  else return -1e6;

  const ts = effectiveTimestampMs(row);
  const ageDays = ts > 0 ? Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000)) : 999;
  if (ageDays <= 3) score += 45;
  else if (ageDays <= 7) score += 36;
  else if (ageDays <= 14) score += 26;
  else if (ageDays <= 30) score += 14;
  else score -= 25;

  if (row.salary_range && String(row.salary_range).trim()) score += 22;
  if (row.workplace_type && String(row.workplace_type).trim()) score += 8;
  if ((row.city && String(row.city).trim()) || (row.region && String(row.region).trim())) score += 8;
  if (row.sponsorship === 'yes' || row.sponsorship === 'explicit') score += 6;
  if (title.length >= 12 && title.length <= 68) score += 6;

  return score;
}

export function selectShowcaseJobs<T extends ShowcaseCandidateRow>(
  candidates: readonly T[],
  limit = 24,
  nowMs = Date.now(),
): Array<{ row: T; bucket: ShowcaseBucket; brandRank: number }> {
  const bestByCompany = new Map<
    string,
    { row: T; bucket: ShowcaseBucket; brandRank: number; score: number; ageDays: number }
  >();

  for (const row of candidates) {
    const match = classifyShowcaseBrand(row.company);
    if (!match) continue;
    const score = scoreCandidate(row, match.bucket, nowMs);
    if (score < 0) continue;

    const companyKey = String(row.company ?? '').trim().toLowerCase();
    const ts = effectiveTimestampMs(row);
    const ageDays = ts > 0 ? Math.max(0, (nowMs - ts) / (24 * 60 * 60 * 1000)) : 999;
    const prev = bestByCompany.get(companyKey);
    if (!prev || score > prev.score || (score === prev.score && ageDays < prev.ageDays)) {
      bestByCompany.set(companyKey, {
        row,
        bucket: match.bucket,
        brandRank: match.rank,
        score,
        ageDays,
      });
    }
  }

  const sortSector = (
    a: { brandRank: number; ageDays: number; score: number },
    b: { brandRank: number; ageDays: number; score: number },
  ) => {
    const aFresh = a.ageDays <= 21 ? 0 : 1;
    const bFresh = b.ageDays <= 21 ? 0 : 1;
    if (aFresh !== bFresh) return aFresh - bFresh;
    if (a.brandRank !== b.brandRank) return a.brandRank - b.brandRank;
    return b.score - a.score;
  };

  const tech = Array.from(bestByCompany.values())
    .filter((item) => item.bucket === 'tech')
    .sort(sortSector);
  const finance = Array.from(bestByCompany.values())
    .filter((item) => item.bucket === 'finance')
    .sort(sortSector);

  const out: Array<{ row: T; bucket: ShowcaseBucket; brandRank: number }> = [];
  const cap = Math.max(1, Math.min(36, Math.floor(limit)));
  let ti = 0;
  let fi = 0;
  let wantTech = true;

  while (out.length < cap && (ti < tech.length || fi < finance.length)) {
    if (wantTech && ti < tech.length) {
      const pick = tech[ti++];
      out.push({ row: pick.row, bucket: pick.bucket, brandRank: pick.brandRank });
    } else if (!wantTech && fi < finance.length) {
      const pick = finance[fi++];
      out.push({ row: pick.row, bucket: pick.bucket, brandRank: pick.brandRank });
    } else if (ti < tech.length) {
      const pick = tech[ti++];
      out.push({ row: pick.row, bucket: pick.bucket, brandRank: pick.brandRank });
    } else if (fi < finance.length) {
      const pick = finance[fi++];
      out.push({ row: pick.row, bucket: pick.bucket, brandRank: pick.brandRank });
    }
    wantTech = !wantTech;
  }

  return out;
}
