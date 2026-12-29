import { createHash } from 'node:crypto';
import type { SiteGeoInfo, TrafficDeviceType } from '@/lib/site-traffic';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export type TrafficChannelGroup =
  | 'direct'
  | 'organic_search'
  | 'social'
  | 'paid_campaign'
  | 'email_community'
  | 'referral';

const SEARCH_HOST_RE =
  /(^|\.)(google\.|bing\.com|baidu\.com|yahoo\.com|duckduckgo\.com|yandex\.|sogou\.com|so\.com|ecosia\.org|search\.brave\.com)/i;

const SOCIAL_HOST_RE =
  /(^|\.)(xiaohongshu\.com|xhslink\.com|weixin\.qq\.com|mp\.weixin\.qq\.com|zhihu\.com|weibo\.com|douyin\.com|bilibili\.com|linkedin\.com|lnkd\.in|reddit\.com|twitter\.com|x\.com|t\.co|youtube\.com|youtu\.be|instagram\.com|facebook\.com|fb\.com|tiktok\.com|discord\.com|discord\.gg|t\.me|1point3acres\.com|v2ex\.com)/i;

const SOCIAL_UTM_RE =
  /^(xhs|xiaohongshu|red|wechat|weixin|wx|zhihu|weibo|douyin|bilibili|bili|linkedin|reddit|twitter|x|youtube|yt|instagram|ig|facebook|fb|tiktok|discord|telegram|tg|1point3acres|ym3fd)$/i;

const SEARCH_UTM_RE = /^(google|bing|baidu|yahoo|duckduckgo|yandex|seo)$/i;
const PAID_MEDIUM_RE = /^(cpc|ppc|paid|paid_social|paid_search|sem|ad|ads|display|feed|sponsored)$/i;
const EMAIL_COMMUNITY_RE = /^(email|newsletter|edm|mail|group|community|campus|alumni|wechat_group|qq_group)$/i;

const VALID_TZ_RE = /^[A-Za-z0-9_+\-/]{2,64}$/;
const VALID_LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;

let warnedMissingSessionRpc = false;

/**
 * Permanent salted visitor key (NOT rotated daily) so returning visitors,
 * visit frequency, and D1/D7/D30 retention can be measured accurately while
 * never storing raw browser identifiers in Postgres.
 */
export function persistentVisitorHash(rawVisitorId: string): string {
  const salt =
    process.env.SITE_TRAFFIC_HASH_SALT ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.slice(0, 16) ||
    'liorvix-traffic-v1';
  return createHash('sha256')
    .update(`${salt}:perm-vid:${rawVisitorId}`)
    .digest('hex')
    .slice(0, 32);
}

export function normalizeSessionId(raw: unknown, fallbackSeed?: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[A-Za-z0-9_-]{8,64}$/.test(trimmed)) return trimmed;
  }
  const seed = fallbackSeed || `${Date.now()}-${Math.random()}`;
  return `s_${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function normalizeReferrerPath(rawReferrer: unknown, selfHost?: string | null): string | null {
  if (typeof rawReferrer !== 'string') return null;
  const trimmed = rawReferrer.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    const own = (selfHost || '').toLowerCase().split(':')[0].replace(/^www\./, '');
    if (!host || host === own || host === 'liorvix.com' || host === 'localhost' || host === '127.0.0.1') {
      return null;
    }
    const cleanPath = (url.pathname || '/').replace(/\/+$/, '') || '/';
    return `${host}${cleanPath}`.slice(0, 180);
  } catch {
    return null;
  }
}

export function classifyChannelGroup(input: {
  utmSource?: string | null;
  utmMedium?: string | null;
  referrerHost?: string | null;
}): TrafficChannelGroup {
  const src = (input.utmSource || '').trim().toLowerCase();
  const med = (input.utmMedium || '').trim().toLowerCase();
  const ref = (input.referrerHost || '').trim().toLowerCase();

  if (med && PAID_MEDIUM_RE.test(med)) return 'paid_campaign';
  if ((med && EMAIL_COMMUNITY_RE.test(med)) || (src && EMAIL_COMMUNITY_RE.test(src))) {
    return 'email_community';
  }
  if ((src && SOCIAL_UTM_RE.test(src)) || med === 'social') return 'social';
  if ((src && SEARCH_UTM_RE.test(src)) || med === 'organic') return 'organic_search';
  if (src) return 'referral';

  if (!ref) return 'direct';
  if (SEARCH_HOST_RE.test(ref)) return 'organic_search';
  if (SOCIAL_HOST_RE.test(ref)) return 'social';
  return 'referral';
}

export function normalizeClientTimezone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !VALID_TZ_RE.test(trimmed)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return null;
  }
}

export function normalizeTzOffsetMin(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < -720 || rounded > 840) return null;
  return rounded;
}

/**
 * Computes the student's OWN local hour (0..23) and ISO weekday (1=Mon..7=Sun)
 * at `nowMs`. Prefers exact IANA `clientTz` (DST-accurate), falling back to
 * `tzOffsetMin` (minutes east of UTC, e.g., +480 for UTC+8, -300 for EST).
 */
export function computeLocalTimeParts(
  nowMs: number,
  clientTz: string | null,
  tzOffsetMin: number | null,
): { localHour: number | null; localDow: number | null } {
  if (clientTz) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: clientTz,
        hour: '2-digit',
        weekday: 'short',
        hourCycle: 'h23',
      }).formatToParts(new Date(nowMs));
      const hourPart = parts.find((p) => p.type === 'hour')?.value;
      const dowPart = parts.find((p) => p.type === 'weekday')?.value;
      const parsedHour = hourPart !== undefined ? Number(hourPart) % 24 : NaN;
      const dowMap: Record<string, number> = {
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6,
        Sun: 7,
      };
      const parsedDow = dowPart ? dowMap[dowPart] : undefined;
      if (Number.isInteger(parsedHour) && parsedHour >= 0 && parsedHour <= 23 && parsedDow) {
        return { localHour: parsedHour, localDow: parsedDow };
      }
    } catch {
      // Fall through to offset fallback
    }
  }

  if (tzOffsetMin !== null) {
    const shifted = new Date(nowMs + tzOffsetMin * 60_000);
    const utcDay = shifted.getUTCDay();
    return {
      localHour: shifted.getUTCHours(),
      localDow: utcDay === 0 ? 7 : utcDay,
    };
  }

  return { localHour: null, localDow: null };
}

export function normalizeUiLang(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (v === 'zh' || v === 'zh-cn' || v === 'zh-hans') return 'zh';
  if (v === 'zh-tw' || v === 'zh-hk' || v === 'zh-hant' || v === 'tw') return 'zh-TW';
  if (v === 'en' || v.startsWith('en-')) return 'en';
  return null;
}

export function normalizeBrowserLang(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().slice(0, 32);
  if (!v || !VALID_LANG_RE.test(v)) return null;
  return v;
}

export function normalizeUiTheme(raw: unknown): 'light' | 'dark' | null {
  if (raw === 'dark' || raw === 'light') return raw;
  return null;
}

export function normalizeViewportDimension(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 200 || rounded > 10000) return null;
  return rounded;
}

export interface RecordSiteSessionInput {
  sessionId: string;
  visitorKey: string;
  eventType: 'pageview' | 'heartbeat';
  activeSeconds: number;
  path: string;
  userId?: string | null;
  channelGroup: TrafficChannelGroup;
  referrerHost?: string | null;
  referrerPath?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  ip?: string | null;
  ipMasked?: string | null;
  geo?: SiteGeoInfo | null;
  deviceType: TrafficDeviceType;
  userAgentFamily?: string | null;
  clientTz?: string | null;
  clientTzOffsetMin?: number | null;
  localHour?: number | null;
  localDow?: number | null;
  uiLang?: string | null;
  browserLang?: string | null;
  uiTheme?: 'light' | 'dark' | null;
  viewportWidth?: number | null;
  viewportHeight?: number | null;
}

export async function recordSiteSessionActivity(input: RecordSiteSessionInput): Promise<boolean> {
  try {
    const { error } = await getSupabaseClient().rpc('record_site_session_activity', {
      p_session_id: input.sessionId,
      p_visitor_key: input.visitorKey,
      p_event_type: input.eventType,
      p_active_seconds: input.activeSeconds,
      p_path: input.path,
      p_user_id: input.userId ?? null,
      p_channel_group: input.channelGroup,
      p_referrer_host: input.referrerHost ?? null,
      p_referrer_path: input.referrerPath ?? null,
      p_utm_source: input.utmSource ?? null,
      p_utm_medium: input.utmMedium ?? null,
      p_utm_campaign: input.utmCampaign ?? null,
      p_utm_content: input.utmContent ?? null,
      p_utm_term: input.utmTerm ?? null,
      p_ip: input.ip && input.ip !== 'unknown' ? input.ip : null,
      p_ip_masked: input.ipMasked && input.ipMasked !== 'unknown' ? input.ipMasked : null,
      p_country_code: input.geo?.countryCode ?? null,
      p_country_name: input.geo?.countryName ?? null,
      p_region_name: input.geo?.regionName ?? null,
      p_city_name: input.geo?.cityName ?? null,
      p_device_type: input.deviceType,
      p_user_agent_family: input.userAgentFamily ?? null,
      p_client_tz: input.clientTz ?? null,
      p_client_tz_offset_min: input.clientTzOffsetMin ?? null,
      p_local_hour: input.localHour ?? null,
      p_local_dow: input.localDow ?? null,
      p_ui_lang: input.uiLang ?? null,
      p_browser_lang: input.browserLang ?? null,
      p_ui_theme: input.uiTheme ?? null,
      p_viewport_width: input.viewportWidth ?? null,
      p_viewport_height: input.viewportHeight ?? null,
    });

    if (error) {
      if (
        error.message.includes('Could not find the function') ||
        error.message.includes('does not exist') ||
        error.message.includes('42883')
      ) {
        if (!warnedMissingSessionRpc) {
          warnedMissingSessionRpc = true;
          console.warn('[SiteSession] record_site_session_activity RPC unavailable (migration 0216 pending)');
        }
        return false;
      }
      console.warn('[SiteSession] record failed:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[SiteSession] unexpected error:', err instanceof Error ? err.message : String(err));
    return false;
  }
}
