#!/usr/bin/env node
/**
 * 真实写链路冒烟：在**本机测试栈**上把上线后的关键写操作各跑一遍。
 *
 *   node scripts/test-env/smoke.mjs            # 需要后端已在 5200 运行（scripts/dev-test.ps1）
 *   node scripts/test-env/smoke.mjs --skip-ai  # 跳过依赖真实 AI 配额的两步（简历解析 / ATS / 面试）
 *
 * 覆盖：
 *   1. ALTCHA 人机验证 → 邮箱验证码注册登录（GoTrue + Mailpit 收信）
 *   2. 上传简历 → 后台解析 → 分层确认（写 resumes / resume_profile_versions）
 *   3. 岗位种子 → 收藏（写 favorites）
 *   4. ATS 优化并保存（写 resume_optimizations）
 *   5. AI Mock 面试开场 + 一轮作答（写 interview_sessions，流式 SSE）
 *   6. 后台：共享密码登录 → 建超管账号 → 邮箱验证码登录 → 再写一个管理员账号
 *      （写 admin_users / admin_sessions / admin_audit_logs，第二道走 Cookie 会话）
 *
 * 前置：test-env.mjs up 已通过 doctor；.env.test.local 存在。脚本只连本机测试栈，
 * 启动时先读库里的 liorvix_environment 标记，不是 'test' 直接退出。
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import { solveChallenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';
import { appEnvPath, root, stackEnvPath } from './lib/paths.mjs';
import { assertTestDatabase, dbUrl, withDb } from './lib/db.mjs';

const stackEnv = dotenv.parse(readFileSync(stackEnvPath, 'utf8'));
const appEnv = dotenv.parse(readFileSync(appEnvPath, 'utf8'));

const BASE = (process.env.SMOKE_BASE_URL || 'http://127.0.0.1:5200').replace(/\/$/u, '');
const ORIGIN = new URL(BASE).origin;
const MAILPIT = (process.env.SMOKE_MAILPIT_URL || `http://127.0.0.1:${stackEnv.MAILPIT_UI_PORT || '8025'}`).replace(/\/$/u, '');
const skipAi = process.argv.includes('--skip-ai');

const runId = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const userEmail = `smoke.user.${runId}@liorvix.test`;
const adminEmail = `smoke.admin.${runId}@liorvix.test`;
const admin2Email = `smoke.admin2.${runId}@liorvix.test`;
// 满足注册接口的密码策略（长度 + 大小写 + 数字 + 符号），只在本机测试库使用
const userPassword = `Smoke!${runId}Aa1`;

const results = [];
const log = (message) => console.log(message);

async function step(name, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    log(`PASS  ${name}${detail ? `  — ${detail}` : ''}${Date.now() - startedAt > 3000 ? `（${Math.round((Date.now() - startedAt) / 1000)}s）` : ''}`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, message });
    log(`FAIL  ${name}  — ${message}`);
    return false;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function call(pathname, { method = 'GET', body, token, cookie, headers = {}, acceptJson = true } = {}) {
  const finalHeaders = { Origin: ORIGIN, ...headers };
  if (token) finalHeaders.Authorization = `Bearer ${token}`;
  if (cookie) finalHeaders.Cookie = cookie;
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    finalHeaders['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: finalHeaders,
    body: payload,
    signal: AbortSignal.timeout(180_000),
  });
  const text = await response.text();
  let json = null;
  if (acceptJson) {
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
  }
  return { status: response.status, text, json, headers: response.headers };
}

async function mustCall(pathname, options, expectation = '2xx') {
  const response = await call(pathname, options);
  const ok = expectation === '2xx' ? response.status >= 200 && response.status < 300 : response.status === expectation;
  if (!ok) {
    throw new Error(`${options?.method || 'GET'} ${pathname} → HTTP ${response.status}: ${response.text.slice(0, 300)}`);
  }
  return response;
}

/** 取 ALTCHA 挑战并解出 payload（服务端读 captchaToken 字段）。 */
async function solveCaptcha() {
  const response = await mustCall('/api/auth/captcha');
  // altcha-lib 的 Challenge 形状是 { parameters, signature }，直接原样喂回 solveChallenge
  const challenge = response.json;
  assert(challenge?.parameters?.algorithm, 'captcha 响应缺少 challenge.parameters');
  const solution = await solveChallenge({ challenge, deriveKey });
  assert(solution, 'ALTCHA 挑战未求解成功');
  return Buffer.from(JSON.stringify({ challenge, solution }), 'utf8').toString('base64');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 请求登录验证码。GoTrue 对同一邮箱有 60 秒发信冷却，而第 1 步刚发过注册确认邮件，
 * 所以撞上 429「请等 N 秒后再试」时按提示等过冷却再发一次。
 */
async function requestLoginOtp(email) {
  const send = async () => call('/api/auth/otp', { method: 'POST', body: { email, captchaToken: await solveCaptcha() } });
  let response = await send();
  if (response.status === 429) {
    const seconds = Number(/(\d+)\s*秒/u.exec(response.text)?.[1] || 0);
    if (seconds > 0) {
      log(`      发信冷却 ${seconds}s，等过冷却后重发验证码…`);
      await sleep((seconds + 2) * 1000);
      response = await send();
    }
  }
  if (response.status !== 200) {
    throw new Error(`POST /api/auth/otp → HTTP ${response.status}: ${response.text.slice(0, 300)}`);
  }
}

/** 从 Mailpit 收件箱里取最新一封发给 email 的邮件正文。 */
async function readMailText(email, { timeoutMs = 30_000, subjectIncludes = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '未收到邮件';
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`${MAILPIT}/api/v1/messages?limit=50`, { signal: AbortSignal.timeout(5000) })).json();
      const candidates = (list.messages || []).filter((message) => (
        (message.To || []).some((to) => String(to.Address).toLowerCase() === email.toLowerCase())
        && (!subjectIncludes || String(message.Subject || '').includes(subjectIncludes))
      ));
      if (candidates.length > 0) {
        const newest = candidates.sort((a, b) => String(b.Created).localeCompare(String(a.Created)))[0];
        const detail = await (await fetch(`${MAILPIT}/api/v1/message/${newest.ID}`, { signal: AbortSignal.timeout(5000) })).json();
        return `${detail.Text || ''}\n${detail.HTML || ''}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(1500);
  }
  throw new Error(`等待 ${email} 的邮件超时（${lastError}）`);
}

/** 提取 6 位验证码：优先取“验证码/code”附近的那一个。 */
function extractOtp(text) {
  const normalized = text.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ');
  const near = /(?:验证码|verification code|code|otp)[^0-9]{0,30}(\d{6})/iu.exec(normalized);
  if (near) return near[1];
  const all = [...normalized.matchAll(/\b(\d{6})\b/gu)].map((match) => match[1]);
  assert(all.length > 0, '邮件里没有 6 位验证码');
  return all[all.length - 1];
}

/** 等待简历后台解析完成（AI 解析 + 分层推导），返回最新的简历行。 */
async function waitForResume(token, resumeId, { timeoutMs = 240_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const response = await call('/api/resume', { token });
    const resumes = response.json?.resumes || [];
    last = resumes.find((item) => item.id === resumeId) || resumes[0] || null;
    if (last) {
      if (last.processing_status === 'failed') {
        throw new Error(`简历解析失败：${last.processing_error || '未知原因'}`);
      }
      if (last.processing_status === 'needs_confirmation' && Number(last.profile_version) >= 1) return last;
      if (last.processing_status === 'ready') return last;
    }
    await sleep(3000);
  }
  throw new Error(`等待简历解析超时（最后状态：${last?.processing_status ?? '未知'}）`);
}

/** 在测试库里种一条真实形态的岗位（走 jobs_v3 的触发器，与生产写入路径一致）。 */
async function seedJob() {
  const now = new Date().toISOString();
  return withDb(dbUrl(stackEnv, 'postgres'), async (client) => {
    const inserted = await client.query(
      `insert into public.jobs_v3
         (title, company, region, direction, audience, job_type, description, requirements,
          salary_range, job_url, source_system, external_job_id, posted_at, display_status,
          is_active, is_closed, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,false,now(),now())
       returning id`,
      [
        'Software Engineer Intern',
        'Smoke Test Co',
        'us',
        'Software Engineering',
        '留学生',
        'internship',
        'We are looking for a software engineering intern to work on distributed systems and internal tooling.',
        'Currently pursuing a BS/MS in Computer Science. Experience with TypeScript, Node.js, PostgreSQL and cloud services.',
        '$45/hour',
        'https://example.com/jobs/smoke-software-engineer-intern',
        'smoke',
        `smoke-${runId}`,
        now,
        'listed',
      ],
    );
    return inserted.rows[0].id;
  });
}

async function main() {
  log(`冒烟目标：${BASE}（Origin ${ORIGIN}），收件箱 ${MAILPIT}，运行 ${runId}`);
  await assertTestDatabase(dbUrl(stackEnv, 'postgres'));
  log('测试库标记 = test\n');

  // ------------------------------------------------------------------ 账号
  let accessToken = '';
  const signupOk = await step('1/10 注册：ALTCHA + 邮箱 6 位验证码（写 auth.users）', async () => {
    const captchaToken = await solveCaptcha();
    await mustCall('/api/auth/register', {
      method: 'POST',
      body: { email: userEmail, password: userPassword, username: `smoke${runId}`.slice(0, 20), captchaToken },
    });
    const text = await readMailText(userEmail, { subjectIncludes: '验证' });
    // 注册确认邮件只发 6 位验证码，不再带 /auth/v1/verify 确认链接
    assert(!/\/auth\/v1\/verify/iu.test(text), '注册确认邮件里不应再出现确认链接');
    const otp = extractOtp(text);
    const verified = await mustCall('/api/auth/signup/verify', { method: 'POST', body: { email: userEmail, token: otp } });
    assert(verified.json?.session?.access_token, '验证码换会话失败，没拿到 access_token');
    return `用户 ${userEmail}`;
  });
  if (!signupOk) return finish();

  const loginOk = await step('2/10 登录：邮箱验证码（GoTrue magic link 6 位码 → 会话）', async () => {
    await requestLoginOtp(userEmail);
    const text = await readMailText(userEmail, { subjectIncludes: '验证码' });
    const otp = extractOtp(text);
    const verified = await mustCall('/api/auth/otp/verify', { method: 'POST', body: { email: userEmail, token: otp } });
    accessToken = verified.json?.session?.access_token;
    assert(accessToken, '验证成功但没拿到 access_token');
    return `token 已获取（${accessToken.length} 字符）`;
  });
  if (!loginOk) return finish();

  // ------------------------------------------------------------------ 简历
  let resumeId = null;
  let resumeRow = null;
  const resumeText = `Zhang Wei
Email: ${userEmail}
Phone: +1 206 555 0100
Location: Seattle, WA, United States

EDUCATION
University of Washington, Seattle, WA
Master of Science in Computer Science, Sep 2023 - Jun 2025, GPA 3.8/4.0
Bachelor of Engineering in Software Engineering, Tsinghua University, Sep 2019 - Jun 2023

EXPERIENCE
Software Engineering Intern, Contoso Cloud, Jun 2024 - Sep 2024, Seattle
- Built an internal resume parsing service in TypeScript and Node.js, handling 12k documents per day.
- Reduced p95 latency from 1.8s to 420ms by batching PostgreSQL queries and adding a Redis cache.
- Wrote integration tests with Jest and Playwright, raising coverage from 55% to 82%.

Research Assistant, UW Database Lab, Jan 2024 - Jun 2024
- Implemented a query planner benchmark on PostgreSQL 16, comparing hash and nested-loop joins.
- Published results in an internal workshop paper.

PROJECTS
Liorvix Job Matcher - TypeScript, Next.js, Supabase, PostgreSQL
- Built a job matching web app with authenticated resume upload, ATS resume rewriting and mock interviews.

SKILLS
TypeScript, JavaScript, Python, SQL, Node.js, React, PostgreSQL, Redis, AWS, Docker, Git

INTENTION
Target roles: Software Engineer, Backend Engineer
Target regions: United States, Singapore
Visa status: F-1 OPT, will need H-1B sponsorship in 2026
Availability: 2026-01
`;

  const uploadOk = await step('3/10 上传简历（multipart → storage + resumes 行）', async () => {
    const fixture = writeResumeFixture(resumeText);
    const form = new FormData();
    form.append('file', new Blob([readFileSync(fixture)], { type: 'text/plain' }), path.basename(fixture));
    const uploaded = await mustCall('/api/resume', { method: 'POST', body: form, token: accessToken });
    resumeId = uploaded.json?.resume?.id;
    assert(resumeId, '上传接口没有返回简历 id');
    return `resume_id=${resumeId}`;
  });
  if (!uploadOk) return finish();

  const parseOk = await step(
    skipAi ? '4/10 后台解析 + 分层（已跳过）' : '4/10 后台解析 + 分层推导（AI）',
    async () => {
      if (skipAi) return '按 --skip-ai 跳过';
      resumeRow = await waitForResume(accessToken, resumeId);
      assert(resumeRow?.segmentation, '解析完成但没有 segmentation');
      return `status=${resumeRow.processing_status} profile_version=${resumeRow.profile_version} stage=${resumeRow.segmentation?.careerStage}`;
    },
  );
  if (!parseOk) return finish();

  const confirmOk = await step('5/10 分层确认（写 resume_profile_versions + resumes）', async () => {
    if (skipAi) return '按 --skip-ai 跳过';
    const confirmed = await mustCall(`/api/resume/${resumeId}`, {
      method: 'PATCH',
      token: accessToken,
      body: { overrides: {}, confirm: true },
    });
    const resume = confirmed.json?.resume || confirmed.json;
    assert(resume?.segmentation_confirmed === true, '确认接口没有把 segmentation_confirmed 置真');
    return `profile_version=${resume.profile_version}`;
  });
  if (!confirmOk) return finish();

  // ------------------------------------------------------------------ 岗位 + 收藏
  let jobId = null;
  const jobOk = await step('6/10 岗位种子 + 收藏（写 jobs_v3 / favorites）', async () => {
    jobId = await seedJob();
    const favorite = await call('/api/favorites', { method: 'POST', token: accessToken, body: { job_id: jobId } });
    assert(favorite.status === 201 || favorite.status === 200, `收藏失败：HTTP ${favorite.status} ${favorite.text.slice(0, 200)}`);
    const list = await mustCall('/api/favorites', { token: accessToken });
    assert((list.json?.favorites || []).some((item) => item.job_id === jobId), '收藏列表里没有刚收藏的岗位');
    return `job_id=${jobId}`;
  });
  if (!jobOk) return finish();

  // ------------------------------------------------------------------ ATS
  const optimizeOk = await step(skipAi ? '7/10 ATS 优化并保存（已跳过）' : '7/10 ATS 优化并保存（写 resume_optimizations）', async () => {
    if (skipAi) return '按 --skip-ai 跳过';
    const optimized = await call('/api/ai/optimize', { method: 'POST', token: accessToken, body: { resumeId, jobId } });
    assert(optimized.status === 200, `优化失败：HTTP ${optimized.status} ${optimized.text.slice(0, 300)}`);
    const optimizationId = optimized.json?.optimization_id;
    assert(optimizationId, '优化接口没有返回 optimization_id');
    const resumeData = optimized.json?.resume_data;
    assert(resumeData && typeof resumeData === 'object', '优化接口没有返回 resume_data');
    const saved = await call('/api/ai/optimize', {
      method: 'PATCH',
      token: accessToken,
      body: { optimizationId, resumeData },
    });
    assert(saved.status === 200, `保存优化版本失败：HTTP ${saved.status} ${saved.text.slice(0, 300)}`);
    const history = await mustCall(`/api/ai/optimize?resumeId=${resumeId}&jobId=${jobId}`, { token: accessToken });
    assert((history.json?.optimizations || []).some((item) => item.id === optimizationId), '优化历史里查不到刚保存的版本');
    return `optimization_id=${optimizationId}`;
  });

  // ------------------------------------------------------------------ AI Mock
  const interviewOk = await step(skipAi ? '8/10 AI Mock 面试（已跳过）' : '8/10 AI Mock 面试：开场 + 一轮作答（写 interview_sessions）', async () => {
    if (skipAi) return '按 --skip-ai 跳过';
    if (!optimizeOk) return '前置 ATS 未通过时跳过（简历/岗位状态可能不一致）';
    const opening = await call('/api/interview/chat', {
      method: 'POST',
      token: accessToken,
      body: { sessionId: null, inputSource: 'system', jobId, resumeId, mode: 'single', totalRounds: 1, language: 'zh' },
    });
    assert(opening.status === 200, `开场失败：HTTP ${opening.status} ${opening.text.slice(0, 300)}`);
    const sessionMatch = /"sessionId":(\d+)/u.exec(opening.text);
    assert(sessionMatch, '开场事件里没有 sessionId');
    const sessionId = Number(sessionMatch[1]);
    assert(/interviewer\.delta|interviewer\.message/u.test(opening.text), '开场没有面试官提问事件');

    const answer = await call('/api/interview/chat', {
      method: 'POST',
      token: accessToken,
      body: {
        sessionId,
        // 轮次写入要求幂等键（8–80 位，[A-Za-z0-9._:-]），重复请求会回放同一轮
        clientRequestId: `${runId}-turn-1`,
        inputSource: 'typed',
        answer: '我曾把简历解析服务的 p95 从 1.8 秒降到 420 毫秒，主要手段是批量合并 PostgreSQL 查询并加了一层 Redis 缓存。',
        mode: 'single',
        totalRounds: 1,
        language: 'zh',
      },
    });
    assert(answer.status === 200, `作答失败：HTTP ${answer.status} ${answer.text.slice(0, 300)}`);
    const stored = await withDb(dbUrl(stackEnv, 'postgres'), async (client) => (
      await client.query('select id, current_round, jsonb_array_length(messages) as messages from public.interview_sessions where id = $1', [sessionId])
    ).rows[0]);
    assert(stored && stored.messages >= 2, `会话里消息条数不对：${stored?.messages}`);
    return `session_id=${sessionId} messages=${stored.messages}`;
  });

  // ------------------------------------------------------------------ 后台
  const adminOk = await step('9/10 后台：共享密码登录 → 建超管账号', async () => {
    const password = appEnv.ADMIN_BOOTSTRAP_PASSWORD?.trim();
    assert(password, '.env.test.local 缺少 ADMIN_BOOTSTRAP_PASSWORD');
    // 共享密码入口只在「库里还没有启用的超管」时开放；上一轮冒烟建的账号会让它变 410。
    // 测试库里先把管理员账号清空，保证这一步可重复（生产永远不会走这条路径）。
    await withDb(dbUrl(stackEnv, 'postgres'), async (client) => {
      await client.query('delete from public.admin_sessions');
      await client.query('delete from public.admin_users');
    });
    const login = await call('/api/admin/password', { method: 'POST', body: { password } });
    assert(login.status === 200 && login.json?.valid === true, `共享密码登录失败：HTTP ${login.status} ${login.text.slice(0, 200)}`);
    const cookie = collectCookies(login.headers);
    assert(cookie, '共享密码登录没有下发会话 Cookie');

    const created = await call('/api/admin/accounts', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: { email: adminEmail, roleKey: 'super_admin' },
    });
    assert(created.status === 201, `建管理员账号失败：HTTP ${created.status} ${created.text.slice(0, 300)}`);
    assert(created.json?.data?.role_key === 'super_admin', '第一个管理员不是 super_admin');
    return `admin=${adminEmail}`;
  });

  const adminOtpOk = await step('10/10 后台：邮箱验证码登录 → 再写一个管理员账号', async () => {
    if (!adminOk) return '前置后台步骤失败时跳过';
    const captcha = await solveCaptcha();
    await mustCall('/api/admin/auth/otp', { method: 'POST', body: { email: adminEmail, captchaToken: captcha } });
    const text = await readMailText(adminEmail);
    const otp = extractOtp(text);
    const verified = await call('/api/admin/auth/otp/verify', { method: 'POST', body: { email: adminEmail, token: otp } });
    assert(verified.status === 200, `管理员验证码登录失败：HTTP ${verified.status} ${verified.text.slice(0, 200)}`);
    const cookie = collectCookies(verified.headers);
    assert(cookie, '管理员验证码登录没有下发会话 Cookie');

    const second = await call('/api/admin/accounts', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: { email: admin2Email, roleKey: 'content_admin' },
    });
    assert(second.status === 201, `后台写操作失败：HTTP ${second.status} ${second.text.slice(0, 300)}`);
    const sessions = await withDb(dbUrl(stackEnv, 'postgres'), async (client) => (await client.query(
      `select count(*)::int as n from public.admin_sessions where revoked_at is null`,
    )).rows[0].n);
    assert(sessions >= 1, 'admin_sessions 里没有有效会话');
    return `admin2=${admin2Email} active_sessions=${sessions}`;
  });

  return finish();
}

function collectCookies(headers) {
  const raw = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie')].filter(Boolean);
  const pairs = raw.map((item) => String(item).split(';')[0].trim()).filter(Boolean);
  return pairs.join('; ');
}

/** 把一份真实感更强的简历文本落到 tmp/，便于人工对照（脚本自己用的是内存字符串）。 */
function writeResumeFixture(text) {
  const target = path.join(root, 'tmp', 'smoke-resume.txt');
  writeFileSync(target, text, 'utf8');
  return target;
}

function finish() {
  const failed = results.filter((item) => !item.ok);
  log(`\n${failed.length === 0 ? `冒烟通过（${results.length} 步）` : `冒烟未通过：${results.length} 步里 ${failed.length} 步失败`}`);
  if (failed.length > 0) {
    for (const item of failed) log(`  - ${item.name}: ${item.message}`);
    process.exitCode = 1;
  }
  return failed.length === 0;
}

main().catch((error) => {
  console.error(`\n[smoke] 中断：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
