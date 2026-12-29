import {
  normalizeReferrerHost,
  normalizeUtmValue,
  normalizeVisitPath,
  type SiteGeoInfo,
  type TrafficDeviceType,
} from '@/lib/site-traffic';
import {
  classifyChannelGroup,
  normalizeClientTimezone,
  normalizeSessionId,
  persistentVisitorHash,
} from '@/lib/site-traffic-session';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export const ALLOWED_SITE_EVENT_NAMES = new Set([
  'job_search',
  'job_view',
  'apply_click',
  'company_view',
  'auth_prompt',
  'auth_success',
  'mobile_desktop_copy',
  'web_vitals',
] as const);

export type SiteBehaviorEventName =
  | 'job_search'
  | 'job_view'
  | 'apply_click'
  | 'company_view'
  | 'auth_prompt'
  | 'auth_success'
  | 'mobile_desktop_copy'
  | 'web_vitals';

export interface NormalizedSiteBehaviorEvent {
  eventName: SiteBehaviorEventName;
  path: string;
  searchQuery: string | null;
  resultCount: number | null;
  jobId: number | null;
  companyName: string | null;
  jobCountry: string | null;
  employmentKind: string | null;
  ttfbMs: number | null;
  fcpMs: number | null;
  lcpMs: number | null;
  domReadyMs: number | null;
  meta: Record<string, string | number | boolean>;
}

export function normalizeSiteEventName(raw: unknown): SiteBehaviorEventName | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  return ALLOWED_SITE_EVENT_NAMES.has(v as SiteBehaviorEventName) ? (v as SiteBehaviorEventName) : null;
}

export function normalizeSearchQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 120).toLowerCase();
  return cleaned || null;
}

export function normalizeSafeText(raw: unknown, maxLen = 80): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLen);
  return cleaned || null;
}

export function normalizePositiveInt(raw: unknown, maxVal = 600_000): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 0 || rounded > maxVal) return null;
  return rounded;
}

export function normalizePositiveJobId(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n <= 0 || n > 9_000_000_000) return null;
  return n;
}

export function normalizeEventMeta(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 12) break;
    const key = k.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 32);
    if (!key) continue;
    if (typeof v === 'string') {
      const cleaned = v.trim().slice(0, 120);
      if (cleaned) { out[key] = cleaned; count += 1; }
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = Math.round(v * 100) / 100;
      count += 1;
    } else if (typeof v === 'boolean') {
      out[key] = v;
      count += 1;
    }
  }
  return out;
}

export function normalizeBehaviorEventItem(raw: unknown): NormalizedSiteBehaviorEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const eventName = normalizeSiteEventName(obj.eventName ?? obj.event);
  if (!eventName) return null;

  const path = normalizeVisitPath(obj.path);
  if (path === '/admin' || path.startsWith('/admin/')) return null;

  return {
    eventName,
    path,
    searchQuery: eventName === 'job_search' ? normalizeSearchQuery(obj.searchQuery ?? obj.query) : null,
    resultCount: eventName === 'job_search' ? normalizePositiveInt(obj.resultCount, 2_000_000) : null,
    jobId: eventName === 'job_view' || eventName === 'apply_click' ? normalizePositiveJobId(obj.jobId) : null,
    companyName:
      eventName === 'job_view' || eventName === 'apply_click' || eventName === 'company_view'
        ? normalizeSafeText(obj.companyName ?? obj.company, 96)
        : null,
    jobCountry:
      eventName === 'job_view' || eventName === 'apply_click'
        ? normalizeSafeText(obj.jobCountry ?? obj.country, 16)?.toUpperCase() || null
        : null,
    employmentKind:
      eventName === 'job_view' || eventName === 'apply_click'
        ? normalizeSafeText(obj.employmentKind ?? obj.kind, 32)
        : null,
    ttfbMs: eventName === 'web_vitals' ? normalizePositiveInt(obj.ttfbMs, 60_000) : null,
    fcpMs: eventName === 'web_vitals' ? normalizePositiveInt(obj.fcpMs, 60_000) : null,
    lcpMs: eventName === 'web_vitals' ? normalizePositiveInt(obj.lcpMs, 120_000) : null,
    domReadyMs: eventName === 'web_vitals' ? normalizePositiveInt(obj.domReadyMs, 120_000) : null,
    meta: normalizeEventMeta(obj.meta),
  };
}

export async function recordStudentFirstTouchAttribution(input: {
  userId: string;
  rawVisitorId: string;
  firstTouch?: Record<string, unknown> | null;
  signupPath?: string | null;
  selfHost?: string | null;
  geo?: SiteGeoInfo | null;
  clientTz?: string | null;
  deviceType?: TrafficDeviceType | null;
}): Promise<boolean> {
  if (!input.userId) return false;
  const ft = input.firstTouch && typeof input.firstTouch === 'object' ? input.firstTouch : {};
  const referrerHost = normalizeReferrerHost(ft.referrer, input.selfHost);
  const utmSource = normalizeUtmValue(ft.utmSource);
  const utmMedium = normalizeUtmValue(ft.utmMedium);
  const utmCampaign = normalizeUtmValue(ft.utmCampaign);
  const utmContent = normalizeUtmValue(ft.utmContent);
  const utmTerm = normalizeUtmValue(ft.utmTerm);
  const channelGroup = classifyChannelGroup({ utmSource, utmMedium, referrerHost });
  const landingPath = typeof ft.landingPath === 'string' ? normalizeVisitPath(ft.landingPath) : null;
  const tsNum = typeof ft.ts === 'number' && Number.isFinite(ft.ts) && ft.ts > 1_600_000_000_000 ? ft.ts : null;

  try {
    const { error } = await getSupabaseClient().rpc('record_student_attribution', {
      p_user_id: input.userId,
      p_visitor_key: persistentVisitorHash(input.rawVisitorId),
      p_first_seen_at: tsNum ? new Date(tsNum).toISOString() : null,
      p_channel_group: channelGroup,
      p_referrer_host: referrerHost,
      p_utm_source: utmSource,
      p_utm_medium: utmMedium,
      p_utm_campaign: utmCampaign,
      p_utm_content: utmContent,
      p_utm_term: utmTerm,
      p_landing_path: landingPath,
      p_signup_path: input.signupPath ? normalizeVisitPath(input.signupPath) : null,
      p_country_code: input.geo?.countryCode ?? null,
      p_country_name: input.geo?.countryName ?? null,
      p_client_tz: normalizeClientTimezone(input.clientTz),
      p_device_type: input.deviceType ?? null,
    });
    if (error && !error.message.includes('Could not find the function') && !error.message.includes('does not exist')) {
      console.warn('[SiteEvents] attribution rpc failed:', error.message);
      return false;
    }
    return !error;
  } catch (err) {
    console.warn('[SiteEvents] attribution error:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function buildBehaviorInsertRows(input: {
  events: NormalizedSiteBehaviorEvent[];
  eventDate: string;
  rawVisitorId: string;
  rawSessionId: unknown;
  userId: string | null;
  geo: SiteGeoInfo | null;
  deviceType: TrafficDeviceType;
}) {
  const visitorKey = persistentVisitorHash(input.rawVisitorId);
  const sessionId = normalizeSessionId(input.rawSessionId, `${visitorKey}:${input.eventDate}`);
  return input.events.map((ev) => ({
    event_date: input.eventDate,
    event_name: ev.eventName,
    visitor_key: visitorKey,
    session_id: sessionId,
    user_id: input.userId,
    is_authenticated: Boolean(input.userId),
    path: ev.path,
    country_code: input.geo?.countryCode ?? null,
    country_name: input.geo?.countryName ?? null,
    device_type: input.deviceType,
    search_query: ev.searchQuery,
    result_count: ev.resultCount,
    job_id: ev.jobId,
    company_name: ev.companyName,
    job_country: ev.jobCountry,
    employment_kind: ev.employmentKind,
    ttfb_ms: ev.ttfbMs,
    fcp_ms: ev.fcpMs,
    lcp_ms: ev.lcpMs,
    dom_ready_ms: ev.domReadyMs,
    meta: ev.meta,
  }));
}
