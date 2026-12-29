export type StudentFunnelStage =
  | 'paid'
  | 'mock_interviewed'
  | 'ats_optimized'
  | 'favorited'
  | 'segmented'
  | 'resume_uploaded'
  | 'registered';

export type StudentPresenceStatus =
  | 'online'
  | 'recent_today'
  | 'active_7d'
  | 'inactive'
  | 'never_seen';

export type StudentDurationSource = 'heartbeat' | 'visits' | 'business' | 'none';

export interface StudentRecentVisit {
  visitedAt: string;
  path: string;
  ipAddress: string;
  ipMasked: string;
  location: string | null;
  deviceType: string;
  userAgentFamily: string | null;
}

export interface StudentDailyActivityPoint {
  date: string;
  activeMinutes: number;
  pageviews: number;
  sessions: number;
  logins: number;
}

export interface StudentHourlyPoint {
  hour: number;
  sessions: number;
  activeMinutes: number;
  pageviews: number;
}

export interface StudentRecentSession {
  startedAt: string;
  activeSeconds: number;
  pageviews: number;
  entryPath: string;
  exitPath: string;
  clientTz: string | null;
  localHour: number | null;
  channelGroup: string | null;
  sourceLabel: string | null;
}

export interface StudentTelemetry {
  estimatedMinutes: number;
  trackedMinutes: number;
  businessEstimatedMinutes: number;
  durationSource: StudentDurationSource;
  activeDays: number;
  sessionCount: number;
  voiceMinutes: number;
  peakHour: number | null;
  retentionDays: number;
  favoritesCount: number;
  atsOptCount: number;
  atsAvgLift: number | null;
  completedInterviews: number;
  avgInterviewScore: number | null;
  paidOrders: number;
  paidAmountMinor: number;
  topFeatures: Array<{ feature: string; count: number }>;
  topCompanies: string[];
  funnelStage: StudentFunnelStage;
  funnelSteps: {
    registered: boolean;
    resumeUploaded: boolean;
    segmented: boolean;
    favorited: boolean;
    atsOptimized: boolean;
    mockInterviewed: boolean;
    paid: boolean;
  };
  firstActivityAt: string | null;
  lastActivityAt: string | null;
  isOnlineNow: boolean;
  presenceStatus: StudentPresenceStatus;
  lastSeenAt: string | null;
  lastLoginAt: string | null;
  lastLoginMethod: string | null;
  lastIp: string | null;
  lastIpMasked: string | null;
  lastLocation: string | null;
  lastPath: string | null;
  lastDeviceType: string | null;
  lastUserAgentFamily: string | null;
  visitCount30d: number;
  clientTz?: string | null;
  uiLang?: string | null;
  acquisitionChannel?: string | null;
  acquisitionSource?: string | null;
  hourlyProfile?: StudentHourlyPoint[];
  recentSessions?: StudentRecentSession[];
  recentVisits?: StudentRecentVisit[];
  dailyActivity?: StudentDailyActivityPoint[];
}

export interface StudentDailyTrackedRow {
  stat_date: string;
  active_seconds: number;
  pageviews: number;
  sessions: number;
  logins: number;
  first_seen_at?: string | null;
  last_seen_at?: string | null;
}

export interface StudentPresenceSummaryRow {
  user_id: string;
  first_seen_at: string | null;
  last_seen_at: string | null;
  last_login_at: string | null;
  last_login_method: string | null;
  total_active_seconds: number | null;
  total_sessions: number | null;
  active_days_count: number | null;
}

export interface StudentPresenceRow extends StudentPresenceSummaryRow {
  last_ip: string | null;
  last_ip_masked: string | null;
  last_country_code: string | null;
  last_country_name: string | null;
  last_region_name: string | null;
  last_city_name: string | null;
  last_path: string | null;
  last_device_type: string | null;
  last_user_agent_family: string | null;
  last_client_tz?: string | null;
  last_ui_lang?: string | null;
  total_pageviews: number | null;
  total_logins: number | null;
}
