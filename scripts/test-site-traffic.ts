import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyDeviceType,
  dailySaltedHash,
  extractAuthoritativeVisitorIp,
  getShanghaiDateString,
  ipGeoPrefix,
  isBotUserAgent,
  isPrivateOrLoopbackIp,
  maskIpAddress,
  normalizeActiveSeconds,
  normalizeClientIp,
  normalizeReferrerHost,
  normalizeUtmValue,
  normalizeVisitEventType,
  normalizeVisitPath,
  parseUserAgentFamily,
  peekCachedGeo,
} from '@/lib/site-traffic';
import {
  classifyChannelGroup,
  computeLocalTimeParts,
  normalizeBrowserLang,
  normalizeClientTimezone,
  normalizeReferrerPath,
  normalizeSessionId,
  normalizeTzOffsetMin,
  normalizeUiLang,
  normalizeUiTheme,
  normalizeViewportDimension,
  persistentVisitorHash,
} from '@/lib/site-traffic-session';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('filters common bots, crawlers, and empty user agents', () => {
  assert.equal(isBotUserAgent(''), true);
  assert.equal(isBotUserAgent('short'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), true);
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/136.0.0.0 Safari/537.36',
    ),
    true,
  );
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; Amazonbot/0.1)'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; meta-externalagent/1.1)'), true);
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/48.0.2564.116 Safari/537.36',
    ),
    true,
  );
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (Linux; Android 10; HD1900) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/75.0.3770.156 Mobile Safari/537.36 BytedanceWebview',
    ),
    true,
  );
  assert.equal(isBotUserAgent('curl/8.5.0'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 HeadlessChrome/124.0.0.0 Safari/537.36'), true);
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (Linux; Android 13; CUBOT X70) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    ),
    false,
  );
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    ),
    false,
  );
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0',
    ),
    false,
  );
  assert.equal(
    isBotUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    ),
    false,
  );
});

runTest('extracts authoritative IP preferring Nginx x-real-ip over spoofed x-forwarded-for', () => {
  const spoofedReq = new Request('https://liorvix.com/api/site/visit', {
    headers: {
      'x-forwarded-for': '1.1.1.1, 203.0.113.55',
      'x-real-ip': '198.51.100.77',
    },
  });
  assert.equal(extractAuthoritativeVisitorIp(spoofedReq), '198.51.100.77');

  const xffOnlyReq = new Request('https://liorvix.com/api/site/visit', {
    headers: {
      'x-forwarded-for': '8.8.8.8, 203.0.113.55, 127.0.0.1',
    },
  });
  assert.equal(extractAuthoritativeVisitorIp(xffOnlyReq), '203.0.113.55');

  const ipv6MappedReq = new Request('https://liorvix.com/api/site/visit', {
    headers: {
      'x-real-ip': '::ffff:119.167.200.42',
    },
  });
  assert.equal(extractAuthoritativeVisitorIp(ipv6MappedReq), '119.167.200.42');
  assert.equal(normalizeClientIp('203.0.113.55:54321'), '203.0.113.55');
  assert.equal(normalizeClientIp('invalid;drop table'), '');
});

runTest('masks IPv4/IPv6 addresses and derives privacy-safe /24 and /48 GeoIP prefixes', () => {
  assert.equal(maskIpAddress('119.167.200.42'), '119.167.200.*');
  assert.equal(maskIpAddress('2408:8207:1951:2b10::1'), '2408:8207:1951::*');
  assert.equal(maskIpAddress('unknown'), 'unknown');

  assert.equal(ipGeoPrefix('119.167.200.42'), '119.167.200.0');
  assert.equal(ipGeoPrefix('2408:8207:1951:2b10::1'), '2408:8207:1951::');
  assert.equal(ipGeoPrefix('127.0.0.1'), null);
  assert.equal(ipGeoPrefix('10.0.1.5'), null);
  assert.equal(ipGeoPrefix('192.168.1.22'), null);
  assert.equal(isPrivateOrLoopbackIp('172.20.1.9'), true);
  assert.equal(isPrivateOrLoopbackIp('8.8.8.8'), false);
  assert.deepEqual(peekCachedGeo('127.0.0.1'), {
    countryCode: 'LOCAL',
    countryName: '内网 / 本机',
    regionName: null,
    cityName: null,
  });
});

runTest('normalizes visit paths, referrers, UTM values, devices, and UA families', () => {
  assert.equal(normalizeVisitEventType('heartbeat'), 'heartbeat');
  assert.equal(normalizeVisitEventType('pageview'), 'pageview');
  assert.equal(normalizeVisitEventType('invalid'), 'pageview');
  assert.equal(normalizeActiveSeconds(60), 60);
  assert.equal(normalizeActiveSeconds(99999), 300);
  assert.equal(normalizeActiveSeconds(-5), 0);
  assert.equal(normalizeActiveSeconds('42.6'), 43);
  assert.equal(normalizeActiveSeconds(null), 0);

  assert.equal(normalizeVisitPath('/'), '/');
  assert.equal(normalizeVisitPath('/about/?utm_source=xhs'), '/about');
  assert.equal(normalizeVisitPath('/app#ats?job=123'), '/app#ats');
  assert.equal(normalizeVisitPath('/login/'), '/login');
  assert.equal(normalizeVisitPath(''), '/');

  assert.equal(normalizeReferrerHost('https://www.google.com/search?q=liorvix', 'liorvix.com'), 'google.com');
  assert.equal(normalizeReferrerHost('https://liorvix.com/about', 'liorvix.com'), null);
  assert.equal(normalizeReferrerHost('https://www.liorvix.com/', 'liorvix.com'), null);
  assert.equal(normalizeReferrerHost('javascript:alert(1)', 'liorvix.com'), null);

  assert.equal(normalizeUtmValue(' xiaohongshu_2026 '), 'xiaohongshu_2026');
  assert.equal(normalizeUtmValue('<script>'), 'script');

  assert.equal(
    classifyDeviceType(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    ),
    'mobile',
  );
  assert.equal(
    classifyDeviceType('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'),
    'tablet',
  );
  assert.equal(
    classifyDeviceType('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36', 1440),
    'desktop',
  );
  assert.equal(
    parseUserAgentFamily('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36'),
    'Chrome / macOS',
  );
  assert.equal(
    parseUserAgentFamily('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) MicroMessenger/8.0.49'),
    'WeChat / iOS',
  );
});

runTest('produces deterministic daily-salted hashes and Shanghai dates', () => {
  const h1 = dailySaltedHash('2026-12-24', 'vid:abc');
  const h2 = dailySaltedHash('2026-12-24', 'vid:abc');
  const h3 = dailySaltedHash('2026-12-25', 'vid:abc');
  assert.equal(h1.length, 32);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);

  // 2026-12-24T17:00:00Z is 2026-12-25 01:00:00 Asia/Shanghai
  assert.equal(getShanghaiDateString(Date.parse('2026-12-24T17:00:00Z')), '2026-12-25');
  assert.equal(getShanghaiDateString(Date.parse('2026-12-24T15:59:59Z')), '2026-12-24');
});

runTest('migration 0205 enforces RLS, service_role grants, rollup-before-prune, and admin RPC', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/0205_site_traffic_analytics.sql'),
    'utf8',
  );
  assert.match(sql, /alter table public\.site_visit_events enable row level security/i);
  assert.match(sql, /revoke all on public\.site_visit_events from public, anon, authenticated/i);
  assert.match(sql, /alter table public\.site_traffic_daily enable row level security/i);
  assert.match(sql, /alter table public\.site_ip_geo_cache enable row level security/i);
  assert.match(sql, /create or replace function public\.rollup_site_traffic_daily/i);
  assert.match(sql, /create or replace function public\.prune_expired_site_visits/i);
  assert.match(sql, /create or replace function public\.get_admin_site_traffic/i);
  assert.match(sql, /revoke all on function public\.get_admin_site_traffic\(integer, integer\) from public, anon, authenticated/i);

  const rollbackSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/rollback_0205_site_traffic_analytics.sql'),
    'utf8',
  );
  assert.match(rollbackSql, /drop table if exists public\.site_visit_events/i);
  assert.match(rollbackSql, /drop function if exists public\.get_admin_site_traffic/i);
});

runTest('migration 0211 enforces RLS, multi-tab lock, backfill, directory v4, and rollback', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/0211_student_activity_presence_and_duration.sql'),
    'utf8',
  );
  assert.match(sql, /create index if not exists site_visit_events_user_time_idx/i);
  assert.match(sql, /create table if not exists public\.student_presence/i);
  assert.match(sql, /alter table public\.student_presence enable row level security/i);
  assert.match(sql, /revoke all on public\.student_presence from public, anon, authenticated/i);
  assert.match(sql, /create table if not exists public\.student_activity_daily/i);
  assert.match(sql, /alter table public\.student_activity_daily enable row level security/i);
  assert.match(sql, /revoke all on public\.student_activity_daily from public, anon, authenticated/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /create or replace function public\.record_student_activity/i);
  assert.match(sql, /create function public\.get_admin_student_directory_v4/i);
  assert.match(sql, /create or replace function public\.get_admin_site_traffic/i);
  assert.match(sql, /'studentCode'/);
  assert.match(sql, /'studentName'/);

  const rollbackSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/rollback_0211_student_activity_presence_and_duration.sql'),
    'utf8',
  );
  assert.match(rollbackSql, /drop table if exists public\.student_activity_daily/i);
  assert.match(rollbackSql, /drop table if exists public\.student_presence/i);
  assert.match(rollbackSql, /drop function if exists public\.get_admin_student_directory_v4/i);
});

runTest('A3-1 persistent visitor hash, channel classification, timezone local-time & UI normalizers', () => {
  const p1 = persistentVisitorHash('v_abc123456789');
  const p2 = persistentVisitorHash('v_abc123456789');
  const p3 = persistentVisitorHash('v_xyz987654321');
  assert.equal(p1.length, 32);
  assert.equal(p1, p2);
  assert.notEqual(p1, p3);

  assert.equal(normalizeSessionId('s_abcdef123456'), 's_abcdef123456');
  assert.ok(normalizeSessionId('bad;id', 'seed-1').startsWith('s_'));

  assert.equal(classifyChannelGroup({}), 'direct');
  assert.equal(classifyChannelGroup({ referrerHost: 'google.com' }), 'organic_search');
  assert.equal(classifyChannelGroup({ referrerHost: 'xiaohongshu.com' }), 'social');
  assert.equal(classifyChannelGroup({ referrerHost: '1point3acres.com' }), 'social');
  assert.equal(classifyChannelGroup({ utmSource: 'xhs' }), 'social');
  assert.equal(classifyChannelGroup({ utmSource: 'google', utmMedium: 'cpc' }), 'paid_campaign');
  assert.equal(classifyChannelGroup({ utmMedium: 'newsletter' }), 'email_community');
  assert.equal(classifyChannelGroup({ referrerHost: 'news.ycombinator.com' }), 'referral');

  assert.equal(normalizeReferrerPath('https://www.zhihu.com/question/12345/?x=1', 'liorvix.com'), 'zhihu.com/question/12345');
  assert.equal(normalizeReferrerPath('https://liorvix.com/app', 'liorvix.com'), null);

  assert.equal(normalizeClientTimezone('America/New_York'), 'America/New_York');
  assert.equal(normalizeClientTimezone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.equal(normalizeClientTimezone('Invalid/Zone_999'), null);
  assert.equal(normalizeTzOffsetMin(480), 480);
  assert.equal(normalizeTzOffsetMin(-300), -300);
  assert.equal(normalizeTzOffsetMin(9999), null);

  // 2026-12-29T02:30:00Z = Tue 10:30 Asia/Shanghai = Mon 21:30 America/New_York (EST, UTC-5)
  const sampleMs = Date.parse('2026-12-29T02:30:00Z');
  assert.deepEqual(computeLocalTimeParts(sampleMs, 'Asia/Shanghai', 480), { localHour: 10, localDow: 2 });
  assert.deepEqual(computeLocalTimeParts(sampleMs, 'America/New_York', -300), { localHour: 21, localDow: 1 });
  assert.deepEqual(computeLocalTimeParts(sampleMs, null, -300), { localHour: 21, localDow: 1 });

  assert.equal(normalizeUiLang('zh-CN'), 'zh');
  assert.equal(normalizeUiLang('zh-TW'), 'zh-TW');
  assert.equal(normalizeUiLang('en-US'), 'en');
  assert.equal(normalizeBrowserLang('en-GB'), 'en-GB');
  assert.equal(normalizeBrowserLang('<bad>'), null);
  assert.equal(normalizeUiTheme('dark'), 'dark');
  assert.equal(normalizeUiTheme('light'), 'light');
  assert.equal(normalizeUiTheme('neon'), null);
  assert.equal(normalizeViewportDimension(1440), 1440);
  assert.equal(normalizeViewportDimension(50), null);
});

runTest('migration 0216 enforces 180-day retention, permanent hourly tables, RLS, session lock & rollback', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/0216_site_traffic_sessions_and_hourly.sql'),
    'utf8',
  );
  assert.match(sql, /create table if not exists public\.site_visitors/i);
  assert.match(sql, /alter table public\.site_visitors enable row level security/i);
  assert.match(sql, /create table if not exists public\.site_sessions/i);
  assert.match(sql, /alter table public\.site_sessions enable row level security/i);
  assert.match(sql, /create table if not exists public\.site_traffic_hourly/i);
  assert.match(sql, /alter table public\.site_traffic_hourly enable row level security/i);
  assert.match(sql, /create table if not exists public\.site_traffic_local_hourly/i);
  assert.match(sql, /create table if not exists public\.student_activity_hourly/i);
  assert.match(sql, /create or replace function public\.record_site_session_activity/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /prune_expired_site_visits\(p_retain_days integer default 180\)/i);
  assert.match(sql, /'retentionDays', 180/);
  assert.match(sql, /'sessionMetrics'/);

  const rollbackSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/rollback_0216_site_traffic_sessions_and_hourly.sql'),
    'utf8',
  );
  assert.match(rollbackSql, /drop table if exists public\.site_sessions/i);
  assert.match(rollbackSql, /drop table if exists public\.site_traffic_hourly/i);
  assert.match(rollbackSql, /drop table if exists public\.site_traffic_local_hourly/i);
  assert.match(rollbackSql, /drop table if exists public\.student_activity_hourly/i);
  assert.match(rollbackSql, /drop table if exists public\.site_visitors/i);
});

console.log('ALL SITE TRAFFIC TESTS PASSED');
