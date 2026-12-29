import {
  aggregateRumRows,
  CHANNEL_LABELS,
  emptyHeatmap7x24,
  emptyHourly24,
} from '@/lib/admin-traffic-helpers';
import type {
  TrafficChannelQualityRow,
  TrafficHeatmapCell,
  TrafficHourlyPoint,
  TrafficRumCountryRow,
} from '@/lib/admin-traffic-types';

export interface HourlyRawRow {
  stat_date: string;
  hour_shanghai: number;
  dow_shanghai: number;
  sessions_started: number;
  authed_sessions_started: number;
  new_visitor_sessions: number;
  returning_visitor_sessions: number;
  active_seconds: number;
  authed_active_seconds: number;
  pv: number;
}

export interface LocalHourlyRawRow {
  stat_date: string;
  local_dow: number;
  local_hour: number;
  sessions_started: number;
  authed_sessions_started: number;
  active_seconds: number;
  authed_active_seconds: number;
  pv: number;
}

export interface SessionRawRow {
  session_id: string;
  visitor_key: string;
  user_id: string | null;
  is_authenticated: boolean;
  is_returning: boolean;
  started_date: string;
  started_at: string;
  ended_at: string;
  local_hour: number | null;
  client_tz: string | null;
  entry_path: string;
  exit_path: string;
  pageviews: number;
  active_seconds: number;
  is_bounce: boolean;
  channel_group: string;
  referrer_host: string | null;
  utm_source: string | null;
  ip_address: string | null;
  ip_masked: string | null;
  country_code: string | null;
  country_name: string | null;
  city_name: string | null;
  device_type: string;
  ui_lang: string | null;
  ui_theme: string | null;
}

export interface VisitPathRawRow {
  visit_date: string;
  path: string;
  visitor_key: string | null;
  visitor_hash: string;
  ip_hash: string;
  is_authenticated: boolean;
  device_type: string;
  country_code: string | null;
  country_name: string | null;
  city_name: string | null;
  region_name: string | null;
}

export interface BehaviorRawRow {
  event_name: string;
  search_query: string | null;
  result_count: number | null;
  company_name: string | null;
  country_code: string | null;
  country_name: string | null;
  ttfb_ms: number | null;
  fcp_ms: number | null;
  lcp_ms: number | null;
}

export function aggregateHourlyAndHeatmaps(
  hourlyRows: HourlyRawRow[],
  localHourlyRows: LocalHourlyRawRow[],
): {
  hourlyShanghai: TrafficHourlyPoint[];
  heatmapShanghai: TrafficHeatmapCell[];
  hourlyLocal: TrafficHourlyPoint[];
  heatmapLocal: TrafficHeatmapCell[];
  weekdayAvgSessions: number;
  weekendAvgSessions: number;
  localSessTotal: number;
} {
  const hourlyShanghai = emptyHourly24();
  const heatmapShanghai = emptyHeatmap7x24();
  const weekdayDates = new Set<string>();
  const weekendDates = new Set<string>();
  let weekdaySessions = 0;
  let weekendSessions = 0;

  for (const h of hourlyRows) {
    const idx = h.hour_shanghai;
    if (idx < 0 || idx > 23) continue;
    const hp = hourlyShanghai[idx];
    hp.sessionsStarted += h.sessions_started;
    hp.authedSessions += h.authed_sessions_started;
    hp.newSessions += h.new_visitor_sessions;
    hp.returningSessions += h.returning_visitor_sessions;
    hp.activeMinutes = Math.round((hp.activeMinutes + Number(h.active_seconds || 0) / 60) * 10) / 10;
    hp.authedActiveMinutes = Math.round((hp.authedActiveMinutes + Number(h.authed_active_seconds || 0) / 60) * 10) / 10;
    hp.pv += h.pv;

    if (h.dow_shanghai >= 1 && h.dow_shanghai <= 7) {
      const cell = heatmapShanghai[(h.dow_shanghai - 1) * 24 + idx];
      cell.sessions += h.sessions_started;
      cell.activeMinutes = Math.round((cell.activeMinutes + Number(h.active_seconds || 0) / 60) * 10) / 10;
      cell.pv += h.pv;
      if (h.dow_shanghai <= 5) { weekdayDates.add(h.stat_date); weekdaySessions += h.sessions_started; }
      else { weekendDates.add(h.stat_date); weekendSessions += h.sessions_started; }
    }
  }

  const hourlyLocal = emptyHourly24();
  const heatmapLocal = emptyHeatmap7x24();
  let localSessTotal = 0;
  for (const lh of localHourlyRows) {
    if (lh.local_hour < 0 || lh.local_hour > 23 || lh.local_dow < 1 || lh.local_dow > 7) continue;
    const hp = hourlyLocal[lh.local_hour];
    hp.sessionsStarted += lh.sessions_started;
    hp.authedSessions += lh.authed_sessions_started;
    hp.activeMinutes = Math.round((hp.activeMinutes + Number(lh.active_seconds || 0) / 60) * 10) / 10;
    hp.authedActiveMinutes = Math.round((hp.authedActiveMinutes + Number(lh.authed_active_seconds || 0) / 60) * 10) / 10;
    hp.pv += lh.pv;
    localSessTotal += lh.sessions_started;

    const cell = heatmapLocal[(lh.local_dow - 1) * 24 + lh.local_hour];
    cell.sessions += lh.sessions_started;
    cell.activeMinutes = Math.round((cell.activeMinutes + Number(lh.active_seconds || 0) / 60) * 10) / 10;
    cell.pv += lh.pv;
  }

  return {
    hourlyShanghai,
    heatmapShanghai,
    hourlyLocal,
    heatmapLocal,
    weekdayAvgSessions: weekdayDates.size > 0 ? Math.round((weekdaySessions / weekdayDates.size) * 10) / 10 : 0,
    weekendAvgSessions: weekendDates.size > 0 ? Math.round((weekendSessions / weekendDates.size) * 10) / 10 : 0,
    localSessTotal,
  };
}

export function aggregateSessionBreakdowns(
  sessionRows: SessionRawRow[],
  attributionRows: Array<{ first_channel_group: string | null }>,
) {
  const channelMap = new Map<string, { sessions: number; uvs: Set<string>; bounces: number; sec: number; pvs: number }>();
  const refMap = new Map<string, { sessions: number; uvs: Set<string> }>();
  const landingMap = new Map<string, { sessions: number; bounces: number }>();
  const exitMap = new Map<string, number>();
  const tzMap = new Map<string, number>();
  const langMap = new Map<string, number>();
  const themes = { light: 0, dark: 0 };
  let totalBounces = 0, totalSessionSec = 0, totalSessionPvs = 0, totalAuthedSess = 0;
  const newVisSet = new Set<string>();
  const retVisSet = new Set<string>();

  for (const s of sessionRows) {
    const ch = s.channel_group || 'direct';
    let cb = channelMap.get(ch);
    if (!cb) { cb = { sessions: 0, uvs: new Set(), bounces: 0, sec: 0, pvs: 0 }; channelMap.set(ch, cb); }
    cb.sessions += 1;
    cb.uvs.add(s.visitor_key);
    if (s.is_bounce) { cb.bounces += 1; totalBounces += 1; }
    cb.sec += Number(s.active_seconds || 0);
    cb.pvs += Number(s.pageviews || 0);
    totalSessionSec += Number(s.active_seconds || 0);
    totalSessionPvs += Number(s.pageviews || 0);
    if (s.is_authenticated) totalAuthedSess += 1;
    if (s.is_returning) retVisSet.add(s.visitor_key);
    else newVisSet.add(s.visitor_key);

    const refLabel = s.utm_source || s.referrer_host || '直接访问';
    let rb = refMap.get(refLabel);
    if (!rb) { rb = { sessions: 0, uvs: new Set() }; refMap.set(refLabel, rb); }
    rb.sessions += 1; rb.uvs.add(s.visitor_key);

    const lp = s.entry_path || '/';
    let lb = landingMap.get(lp);
    if (!lb) { lb = { sessions: 0, bounces: 0 }; landingMap.set(lp, lb); }
    lb.sessions += 1; if (s.is_bounce) lb.bounces += 1;

    const ep = s.exit_path || '/';
    exitMap.set(ep, (exitMap.get(ep) || 0) + 1);
    if (s.client_tz) tzMap.set(s.client_tz, (tzMap.get(s.client_tz) || 0) + 1);
    if (s.ui_lang) langMap.set(s.ui_lang, (langMap.get(s.ui_lang) || 0) + 1);
    if (s.ui_theme === 'dark') themes.dark += 1;
    else if (s.ui_theme === 'light') themes.light += 1;
  }

  const attrByChannel = new Map<string, number>();
  for (const a of attributionRows) {
    const ch = a.first_channel_group || 'direct';
    attrByChannel.set(ch, (attrByChannel.get(ch) || 0) + 1);
  }

  const channels: TrafficChannelQualityRow[] = [...channelMap.entries()]
    .map(([channel, st]) => ({
      channel,
      label: CHANNEL_LABELS[channel] || channel,
      sessions: st.sessions,
      uv: st.uvs.size,
      bounceRate: st.sessions > 0 ? Math.round((st.bounces / st.sessions) * 1000) / 10 : 0,
      avgDurationSec: st.sessions > 0 ? Math.round(st.sec / st.sessions) : 0,
      pagesPerSession: st.sessions > 0 ? Math.round((st.pvs / st.sessions) * 100) / 100 : 0,
      attributedStudents: attrByChannel.get(channel) || 0,
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const tzTotal = [...tzMap.values()].reduce((a, b) => a + b, 0);
  const langTotal = [...langMap.values()].reduce((a, b) => a + b, 0);

  return {
    channels,
    topReferrers: [...refMap.entries()].map(([label, v]) => ({ label, sessions: v.sessions, uv: v.uvs.size })).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    topLandingPaths: [...landingMap.entries()].map(([label, v]) => ({ label, sessions: v.sessions, bounceRatePct: v.sessions > 0 ? Math.round((v.bounces / v.sessions) * 1000) / 10 : 0 })).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    topExitPaths: [...exitMap.entries()].map(([label, sessions]) => ({ label, sessions })).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    topTimezones: [...tzMap.entries()].map(([tz, sessions]) => ({ tz, sessions, pct: tzTotal > 0 ? Math.round((sessions / tzTotal) * 1000) / 10 : 0 })).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    languages: [...langMap.entries()].map(([lang, count]) => ({ lang, count, pct: langTotal > 0 ? Math.round((count / langTotal) * 1000) / 10 : 0 })).sort((a, b) => b.count - a.count),
    themes,
    totalBounces,
    totalSessionSec,
    totalSessionPvs,
    totalAuthedSess,
    newVisitors: newVisSet.size,
    returningVisitors: retVisSet.size,
  };
}

export function aggregatePathsAndGeo(visitPathRows: VisitPathRawRow[]) {
  const pathMap = new Map<string, { pv: number; uvs: Set<string> }>();
  const countryMap = new Map<string, { code: string; label: string; pv: number; uvs: Set<string> }>();
  const cityMap = new Map<string, { pv: number; uvs: Set<string> }>();
  const devices = { desktop: 0, mobile: 0, tablet: 0 };

  for (const v of visitPathRows) {
    const vk = v.visitor_key || v.visitor_hash;
    let pb = pathMap.get(v.path);
    if (!pb) { pb = { pv: 0, uvs: new Set() }; pathMap.set(v.path, pb); }
    pb.pv += 1; pb.uvs.add(vk);

    const cc = (v.country_code || 'XX').toUpperCase();
    const cname = v.country_name || (cc === 'LOCAL' ? '内网 / 本机' : '未知地区');
    let cb = countryMap.get(cc);
    if (!cb) { cb = { code: cc, label: cname, pv: 0, uvs: new Set() }; countryMap.set(cc, cb); }
    cb.pv += 1; cb.uvs.add(vk);

    const cityLabel = v.city_name && v.country_name
      ? `${v.country_name} · ${v.city_name}`
      : v.city_name || (v.region_name && v.country_name ? `${v.country_name} · ${v.region_name}` : cname);
    let cib = cityMap.get(cityLabel);
    if (!cib) { cib = { pv: 0, uvs: new Set() }; cityMap.set(cityLabel, cib); }
    cib.pv += 1; cib.uvs.add(vk);

    if (v.device_type === 'mobile') devices.mobile += 1;
    else if (v.device_type === 'tablet') devices.tablet += 1;
    else devices.desktop += 1;
  }

  return {
    topPaths: [...pathMap.entries()].map(([label, v]) => ({ label, pv: v.pv, uv: v.uvs.size })).sort((a, b) => b.pv - a.pv).slice(0, 10),
    topCountries: [...countryMap.values()].map((c) => ({ code: c.code, label: c.label, uv: c.uvs.size, pv: c.pv })).sort((a, b) => b.uv - a.uv).slice(0, 12),
    topCities: [...cityMap.entries()].map(([label, v]) => ({ label, uv: v.uvs.size, pv: v.pv })).sort((a, b) => b.uv - a.uv).slice(0, 12),
    devices,
  };
}

export function aggregateBehaviorRows(behaviorRows: BehaviorRawRow[]): {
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
} {
  let jobSearches = 0, zeroResultSearches = 0, jobViews = 0, applyClicks = 0, companyViews = 0;
  let authPrompts = 0, authSuccesses = 0, mobileDesktopCopies = 0;
  const searchCounts = new Map<string, { count: number; zeroCount: number }>();
  const viewedCo = new Map<string, number>();
  const appliedCo = new Map<string, number>();
  const rumRows: BehaviorRawRow[] = [];

  for (const ev of behaviorRows) {
    switch (ev.event_name) {
      case 'job_search': {
        jobSearches += 1;
        const isZero = ev.result_count === 0;
        if (isZero) zeroResultSearches += 1;
        if (ev.search_query) {
          const cur = searchCounts.get(ev.search_query) ?? { count: 0, zeroCount: 0 };
          cur.count += 1;
          if (isZero) cur.zeroCount += 1;
          searchCounts.set(ev.search_query, cur);
        }
        break;
      }
      case 'job_view':
        jobViews += 1;
        if (ev.company_name) viewedCo.set(ev.company_name, (viewedCo.get(ev.company_name) || 0) + 1);
        break;
      case 'apply_click':
        applyClicks += 1;
        if (ev.company_name) appliedCo.set(ev.company_name, (appliedCo.get(ev.company_name) || 0) + 1);
        break;
      case 'company_view': companyViews += 1; break;
      case 'auth_prompt': authPrompts += 1; break;
      case 'auth_success': authSuccesses += 1; break;
      case 'mobile_desktop_copy': mobileDesktopCopies += 1; break;
      case 'web_vitals': rumRows.push(ev); break;
    }
  }

  return {
    jobSearches,
    zeroResultSearches,
    zeroResultRatePct: jobSearches > 0 ? Math.round((zeroResultSearches / jobSearches) * 1000) / 10 : 0,
    jobViews,
    applyClicks,
    viewToApplyPct: jobViews > 0 ? Math.round((applyClicks / jobViews) * 1000) / 10 : 0,
    companyViews,
    authPrompts,
    authSuccesses,
    authConversionPct: authPrompts > 0 ? Math.round((authSuccesses / authPrompts) * 1000) / 10 : 0,
    mobileDesktopCopies,
    topSearches: [...searchCounts.entries()].map(([query, v]) => ({ query, count: v.count, zeroCount: v.zeroCount })).sort((a, b) => b.count - a.count).slice(0, 15),
    topZeroSearches: [...searchCounts.entries()].filter(([, v]) => v.zeroCount > 0).map(([query, v]) => ({ query, count: v.zeroCount })).sort((a, b) => b.count - a.count).slice(0, 15),
    topViewedCompanies: [...viewedCo.entries()].map(([company, count]) => ({ company, count })).sort((a, b) => b.count - a.count).slice(0, 12),
    topAppliedCompanies: [...appliedCo.entries()].map(([company, count]) => ({ company, count })).sort((a, b) => b.count - a.count).slice(0, 12),
    rumByCountry: aggregateRumRows(rumRows),
  };
}
