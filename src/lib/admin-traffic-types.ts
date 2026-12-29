export type TrafficRangeKey = '1d' | '7d' | '14d' | '30d' | '90d' | '180d' | '365d' | 'all';

export const TRAFFIC_RANGES: readonly TrafficRangeKey[] = [
  '1d',
  '7d',
  '14d',
  '30d',
  '90d',
  '180d',
  '365d',
  'all',
] as const;

export interface TrafficHourlyPoint {
  hour: number;
  sessionsStarted: number;
  authedSessions: number;
  newSessions: number;
  returningSessions: number;
  activeMinutes: number;
  authedActiveMinutes: number;
  pv: number;
}

export interface TrafficHeatmapCell {
  dow: number; // 1=Mon .. 7=Sun
  hour: number; // 0..23
  sessions: number;
  activeMinutes: number;
  pv: number;
}

export interface TrafficTimeSlotSummary {
  id: 'dawn' | 'morning' | 'afternoon' | 'evening' | 'late_night';
  label: string;
  hoursLabel: string;
  sessions: number;
  sessionPct: number;
  activeMinutes: number;
  activePct: number;
}

export interface TrafficDailyPoint {
  date: string;
  pv: number;
  uv: number;
  uniqueIps: number;
  authedUv: number;
  sessions: number;
  activeMinutes: number;
  newVisitors: number;
  returningVisitors: number;
}

export interface TrafficChannelQualityRow {
  channel: string;
  label: string;
  sessions: number;
  uv: number;
  bounceRate: number;
  avgDurationSec: number;
  pagesPerSession: number;
  attributedStudents: number;
}

export interface TrafficRetentionCohort {
  label: string;
  key: 'd1' | 'd7' | 'd30';
  eligibleVisitors: number;
  retainedVisitors: number;
  ratePct: number | null;
}

export interface TrafficRumCountryRow {
  countryCode: string;
  countryName: string;
  samples: number;
  p50TtfbMs: number | null;
  p75TtfbMs: number | null;
  p50FcpMs: number | null;
  p50LcpMs: number | null;
  p75LcpMs: number | null;
}

export interface TrafficRecentSessionRow {
  sessionId: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  pageviews: number;
  isBounce: boolean;
  isReturning: boolean;
  isAuthenticated: boolean;
  entryPath: string;
  exitPath: string;
  channelGroup: string;
  sourceLabel: string;
  countryName: string | null;
  cityName: string | null;
  clientTz: string | null;
  localHour: number | null;
  deviceType: string;
  uiLang: string | null;
  ipAddress: string | null;
  ipMasked: string | null;
  userId: string | null;
  studentCode: string | null;
  studentName: string | null;
}

export interface AdminTrafficDeepData {
  range: TrafficRangeKey;
  fromDate: string;
  toDate: string;
  days: number;
  retentionDays: number;
  generatedAt: string;
  summary: {
    pv: number;
    uv: number;
    uniqueIps: number;
    authedUv: number;
    sessions: number;
    authedSessions: number;
    newVisitors: number;
    returningVisitors: number;
    returningRatePct: number;
    bounceRatePct: number;
    avgSessionSeconds: number;
    totalActiveMinutes: number;
    pagesPerSession: number;
    prevPeriod: {
      pvDeltaPct: number | null;
      uvDeltaPct: number | null;
      sessionsDeltaPct: number | null;
      activeMinutesDeltaPct: number | null;
    };
  };
  insights: {
    peakEntryHourShanghai: number | null;
    peakUsageHourShanghai: number | null;
    peakEntryHourLocal: number | null;
    quietestWindowShanghai: string | null;
    weekdayAvgSessions: number;
    weekendAvgSessions: number;
    localTimezoneCoveragePct: number;
  };
  dailySeries: TrafficDailyPoint[];
  hourlyShanghai: TrafficHourlyPoint[];
  hourlyLocal: TrafficHourlyPoint[];
  heatmapShanghai: TrafficHeatmapCell[];
  heatmapLocal: TrafficHeatmapCell[];
  slotsShanghai: TrafficTimeSlotSummary[];
  slotsLocal: TrafficTimeSlotSummary[];
  retention: TrafficRetentionCohort[];
  channels: TrafficChannelQualityRow[];
  topReferrers: Array<{ label: string; sessions: number; uv: number }>;
  topLandingPaths: Array<{ label: string; sessions: number; bounceRatePct: number }>;
  topExitPaths: Array<{ label: string; sessions: number }>;
  topPaths: Array<{ label: string; pv: number; uv: number }>;
  topCountries: Array<{ code: string; label: string; uv: number; pv: number }>;
  topCities: Array<{ label: string; uv: number; pv: number }>;
  topTimezones: Array<{ tz: string; sessions: number; pct: number }>;
  devices: { desktop: number; mobile: number; tablet: number };
  languages: Array<{ lang: string; count: number; pct: number }>;
  themes: { light: number; dark: number };
  behavior: {
    jobSearches: number;
    zeroResultSearches: number;
    zeroResultRatePct: number;
    jobViews: number;
    applyClicks: number;
    viewToApplyPct: number;
    companyViews: number;
    authPrompts: number;
    authSuccesses: number;
    authConversionPct: number;
    mobileDesktopCopies: number;
    topSearches: Array<{ query: string; count: number; zeroCount: number }>;
    topZeroSearches: Array<{ query: string; count: number }>;
    topViewedCompanies: Array<{ company: string; count: number }>;
    topAppliedCompanies: Array<{ company: string; count: number }>;
    rumByCountry: TrafficRumCountryRow[];
  };
  recentSessions: TrafficRecentSessionRow[];
}
