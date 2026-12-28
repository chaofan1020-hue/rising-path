import {
  classifyDeviceType,
  extractAuthoritativeVisitorIp,
  isBotUserAgent,
  maskIpAddress,
  normalizeActiveSeconds,
  normalizeVisitPath,
  parseUserAgentFamily,
  peekCachedGeo,
  scheduleGeoEnrichment,
  type SiteGeoInfo,
  type TrafficDeviceType,
} from '@/lib/site-traffic';
import { getSupabaseClient } from '@/storage/database/supabase-client';

export type StudentActivityEventType = 'pageview' | 'heartbeat' | 'login' | 'session_check';

export interface RecordStudentActivityInput {
  userId: string;
  eventType: StudentActivityEventType;
  activeSeconds?: number;
  path?: string | null;
  ip?: string | null;
  ipMasked?: string | null;
  geo?: SiteGeoInfo | null;
  deviceType?: TrafficDeviceType | null;
  userAgentFamily?: string | null;
  loginMethod?: string | null;
  skipGeoEnrich?: boolean;
}

const SESSION_CHECK_COOLDOWN_MS = 3 * 60_000;
const SESSION_CHECK_CACHE_MAX = 2_000;
const lastSessionCheckByUser = new Map<string, number>();

let warnedMissingRpc = false;

function isMissingMigrationError(message: string | undefined): boolean {
  if (!message) return false;
  return (
    message.includes('Could not find the function') ||
    message.includes('does not exist') ||
    message.includes('42883') ||
    message.includes('42P01')
  );
}

/**
 * Atomically records authenticated student presence, login, and foreground
 * usage duration into `student_presence` + `student_activity_daily` via RPC
 * `record_student_activity`. Never throws so user-facing requests cannot fail.
 */
export async function recordStudentActivity(input: RecordStudentActivityInput): Promise<boolean> {
  if (!input.userId) return false;

  const ip = input.ip && input.ip !== 'unknown' ? input.ip : null;
  const ipMasked = input.ipMasked && input.ipMasked !== 'unknown'
    ? input.ipMasked
    : ip
      ? maskIpAddress(ip)
      : null;
  const geo = input.geo !== undefined ? input.geo : ip ? peekCachedGeo(ip) : null;
  const activeSeconds = normalizeActiveSeconds(input.activeSeconds ?? 0);

  try {
    const { error } = await getSupabaseClient().rpc('record_student_activity', {
      p_user_id: input.userId,
      p_event_type: input.eventType,
      p_active_seconds: activeSeconds,
      p_path: input.path ? normalizeVisitPath(input.path) : null,
      p_ip: ip,
      p_ip_masked: ipMasked,
      p_country_code: geo?.countryCode ?? null,
      p_country_name: geo?.countryName ?? null,
      p_region_name: geo?.regionName ?? null,
      p_city_name: geo?.cityName ?? null,
      p_device_type: input.deviceType ?? null,
      p_user_agent_family: input.userAgentFamily ?? null,
      p_login_method: input.loginMethod ?? null,
    });

    if (error) {
      if (isMissingMigrationError(error.message)) {
        if (!warnedMissingRpc) {
          warnedMissingRpc = true;
          console.warn('[StudentActivity] record_student_activity RPC unavailable (migration 0211 pending)');
        }
        return false;
      }
      console.warn('[StudentActivity] record failed:', error.message);
      return false;
    }

    if (!input.skipGeoEnrich && !geo && ip) {
      scheduleGeoEnrichment(ip, null, input.userId);
    }
    return true;
  } catch (err) {
    console.warn(
      '[StudentActivity] unexpected error:',
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

export async function recordStudentActivityFromRequest(
  request: Request,
  userId: string | null | undefined,
  options: {
    eventType: StudentActivityEventType;
    activeSeconds?: number;
    path?: string | null;
    loginMethod?: string | null;
    screenWidth?: number;
  },
): Promise<boolean> {
  if (!userId) return false;
  const userAgent = request.headers.get('user-agent') || '';
  if (options.eventType !== 'login' && isBotUserAgent(userAgent)) {
    return false;
  }

  const ip = extractAuthoritativeVisitorIp(request);
  const deviceType = classifyDeviceType(userAgent, options.screenWidth);
  const userAgentFamily = userAgent ? parseUserAgentFamily(userAgent) : null;

  return recordStudentActivity({
    userId,
    eventType: options.eventType,
    activeSeconds: options.activeSeconds,
    path: options.path ?? null,
    ip,
    ipMasked: maskIpAddress(ip),
    geo: peekCachedGeo(ip),
    deviceType,
    userAgentFamily,
    loginMethod: options.loginMethod ?? null,
  });
}

/**
 * Throttled presence ping for `GET /api/auth/me`: guarantees returning
 * `refresh_token` and OAuth sessions always refresh `student_presence` even
 * when a browser skips or delays `visit.js`.
 */
export function shouldRecordSessionCheck(userId: string, nowMs = Date.now()): boolean {
  if (!userId) return false;
  const prev = lastSessionCheckByUser.get(userId);
  if (prev !== undefined && nowMs - prev < SESSION_CHECK_COOLDOWN_MS) {
    return false;
  }
  if (lastSessionCheckByUser.size >= SESSION_CHECK_CACHE_MAX) {
    const oldest = lastSessionCheckByUser.keys().next().value;
    if (oldest) lastSessionCheckByUser.delete(oldest);
  }
  lastSessionCheckByUser.set(userId, nowMs);
  return true;
}

export function resetSessionCheckThrottleForTest(): void {
  lastSessionCheckByUser.clear();
}

export async function recordStudentSessionCheckThrottled(
  request: Request,
  userId: string | null | undefined,
): Promise<boolean> {
  if (!userId || !shouldRecordSessionCheck(userId)) return false;
  return recordStudentActivityFromRequest(request, userId, {
    eventType: 'session_check',
    loginMethod: 'session_resume',
  });
}
