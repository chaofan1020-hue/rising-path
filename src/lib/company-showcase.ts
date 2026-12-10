/**
 * 公司权威展示档案拼装（详情页 Company Showcase Card 数据层）。
 *
 * 原则：
 *   1. 纯函数，零外部请求，方便单元测试；
 *   2. 严格反编造：listed_status 只有 'public' / 'private'，其余一律保持 'unknown'；
 *   3. 来源 URL 必须通过 http(s) 白名单校验，拒绝 javascript:/data:/相对路径。
 */

export type ShowcaseSourceKind =
  | 'sec_edgar'
  | 'wikidata'
  | 'wikipedia'
  | 'official_site'
  | 'curated';

export interface CompanyShowcaseSource {
  kind: ShowcaseSourceKind;
  label: string;
  url: string | null;
}

export interface CompanyShowcaseProfile {
  name: string | null;
  domain: string | null;
  logo_url: string | null;
  description: string | null;
  industry: string | null;
  size_band: string | null;
  hq_country: string | null;
  website: string | null;
  listed_status: 'public' | 'private' | 'unknown';
  ticker: string | null;
  exchange: string | null;
  employees: number | null;
  profile_status: string | null;
  profile_source_url: string | null;
  enrichment_source: string | null;
  enriched_at: string | null;
  wikidata_qid: string | null;
  sec_cik: string | null;
  active_jobs: number | null;
  sources: CompanyShowcaseSource[];
}

export interface BuildCompanyShowcaseInput {
  companyRow: Record<string, unknown> | null | undefined;
  companyInfo?: Record<string, unknown> | null | undefined;
  activeJobs?: number | null | undefined;
  jdAbout?: string | null | undefined;
}

const SOURCE_META: Record<ShowcaseSourceKind, { label: string; rank: number }> = {
  sec_edgar: { label: 'SEC EDGAR', rank: 5 },
  wikidata: { label: 'Wikidata', rank: 4 },
  wikipedia: { label: 'Wikipedia', rank: 3 },
  official_site: { label: '企业官网', rank: 2 },
  curated: { label: '人工核验', rank: 1 },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed : null;
}

function positiveIntOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.trunc(value);
}

export function toSafeHttpUrl(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function normalizeSourceKind(value: unknown): ShowcaseSourceKind | null {
  if (typeof value !== 'string') return null;
  const k = value.trim().toLowerCase();
  if (k === 'sec_edgar' || k === 'wikidata' || k === 'wikipedia' || k === 'official_site' || k === 'curated') {
    return k;
  }
  return null;
}

function inferKindFromUrl(url: string): ShowcaseSourceKind {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('sec.gov')) return 'sec_edgar';
    if (host.includes('wikidata.org')) return 'wikidata';
    if (host.includes('wikipedia.org')) return 'wikipedia';
  } catch {
    // 保留默认归类
  }
  return 'official_site';
}

function cleanJdAbout(jdAbout: string | null | undefined): string | null {
  const clean = textOrNull(jdAbout);
  if (!clean) return null;
  if (clean.length < 60 || clean.length > 900) return null;
  return clean;
}

function buildSources(row: Record<string, unknown> | null): CompanyShowcaseSource[] {
  if (!row) return [];
  const byKind = new Map<ShowcaseSourceKind, CompanyShowcaseSource>();

  const register = (kind: ShowcaseSourceKind, rawUrl: unknown): void => {
    const safeUrl = toSafeHttpUrl(rawUrl);
    const existing = byKind.get(kind);
    if (!existing) {
      byKind.set(kind, { kind, label: SOURCE_META[kind].label, url: safeUrl });
    } else if (!existing.url && safeUrl) {
      byKind.set(kind, { kind, label: existing.label, url: safeUrl });
    }
  };

  if (isRecord(row.profile_fields)) {
    for (const entry of Object.values(row.profile_fields)) {
      if (!isRecord(entry)) continue;
      const kind = normalizeSourceKind(entry.source_kind);
      if (!kind) continue;
      register(kind, entry.source_url);
    }
  }

  const profileSourceUrl = toSafeHttpUrl(row.profile_source_url);
  const enrichmentKind = normalizeSourceKind(row.enrichment_source);
  if (enrichmentKind) {
    register(enrichmentKind, profileSourceUrl);
  } else if (profileSourceUrl) {
    register(inferKindFromUrl(profileSourceUrl), profileSourceUrl);
  }

  return Array.from(byKind.values()).sort(
    (a, b) => SOURCE_META[b.kind].rank - SOURCE_META[a.kind].rank,
  );
}

/**
 * 从 `jobRow.requirements_structured?.sections?.about` 里提取一段干净的团队/公司简介，
 * 仅在公司表与 company_config 都没有 description 时作兜底。
 */
export function extractJdAboutFallback(structured: unknown): string | null {
  if (!isRecord(structured)) return null;
  const sections = isRecord(structured.sections) ? structured.sections : null;
  if (!sections || !Array.isArray(sections.about)) return null;
  for (const item of sections.about) {
    const candidate = cleanJdAbout(typeof item === 'string' ? item : null);
    if (candidate) return candidate;
  }
  return null;
}

export function buildCompanyShowcaseProfile(
  input: BuildCompanyShowcaseInput,
): CompanyShowcaseProfile | null {
  const row = isRecord(input.companyRow) ? input.companyRow : null;
  const info = isRecord(input.companyInfo) ? input.companyInfo : null;

  const listedRaw = typeof row?.listed_status === 'string' ? row.listed_status.trim().toLowerCase() : '';
  const listedStatus: 'public' | 'private' | 'unknown' =
    listedRaw === 'public' || listedRaw === 'private' ? listedRaw : 'unknown';

  const description =
    textOrNull(row?.description)
    ?? textOrNull(info?.full_desc)
    ?? textOrNull(info?.short_desc)
    ?? cleanJdAbout(input.jdAbout);

  const industry = textOrNull(row?.industry) ?? textOrNull(info?.industry);
  const sizeBand = textOrNull(row?.size_band);
  const hqCountry = textOrNull(row?.hq_country) ?? textOrNull(info?.headquarters);
  const website = toSafeHttpUrl(row?.website) ?? toSafeHttpUrl(info?.careers_page);
  const employees = positiveIntOrNull(row?.employees);
  const activeJobs = positiveIntOrNull(input.activeJobs);

  const hasDisplayable = Boolean(
    description
    || industry
    || sizeBand
    || hqCountry
    || website
    || employees !== null
    || activeJobs !== null
    || listedStatus !== 'unknown',
  );
  if (!hasDisplayable) return null;

  return {
    name: textOrNull(row?.name) ?? textOrNull(info?.company_name),
    domain: textOrNull(row?.domain),
    logo_url: toSafeHttpUrl(row?.logo_url) ?? toSafeHttpUrl(info?.logo_url),
    description,
    industry,
    size_band: sizeBand,
    hq_country: hqCountry,
    website,
    listed_status: listedStatus,
    ticker: textOrNull(row?.ticker),
    exchange: textOrNull(row?.exchange),
    employees,
    profile_status: textOrNull(row?.profile_status),
    profile_source_url: toSafeHttpUrl(row?.profile_source_url),
    enrichment_source: textOrNull(row?.enrichment_source),
    enriched_at: textOrNull(row?.enriched_at),
    wikidata_qid: textOrNull(row?.wikidata_qid),
    sec_cik: textOrNull(row?.sec_cik),
    active_jobs: activeJobs,
    sources: buildSources(row),
  };
}
