// Real-browser ATS E2E against the writable local test stack (scripts/test-env).
//
// 它补齐的是「真实浏览器 + 真实登录会话」这一层：
//   1) 用本地测试栈的 admin 凭据建一个一次性用户 + 已确认简历（真实上传到 storage）；
//   2) 起一个只连测试库的后端（5201）与前端（5301，复用同一个反代 server.mjs）；
//   3) 让 Playwright 在真实浏览器里走 /login 邮箱密码登录 → #ats → 粘贴外部 JD → 诊断；
//   4) 断言诊断响应来自真实引擎、页面分数与响应一致，并在 finally 里删干净测试数据与进程。
//
// 安全边界：只认 `.env.test.local`，且 SUPABASE_URL 必须是 loopback（与 verify-ats-route.mjs 同口径）。
// 前置：`node scripts/test-env/test-env.mjs up` 已起栈；端口 5201 / 5301 必须空闲。
//
// Run: node scripts/test-env/run-ats-browser-e2e.mjs

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB_ROOT = path.join(ROOT, 'liorvix-web');
const API_PORT = Number(process.env.ATS_E2E_API_PORT || 5201);
const WEB_PORT = Number(process.env.ATS_E2E_WEB_PORT || 5301);
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const WEB_BASE = `http://127.0.0.1:${WEB_PORT}`;
const RESUME_FILE_NAME = 'ATS_E2E_Resume.pdf';
const ENV_PATH = path.join(ROOT, '.env.test.local');

function readTestEnv() {
  if (!existsSync(ENV_PATH)) throw new Error('缺少 .env.test.local：先运行 node scripts/test-env/test-env.mjs setup');
  return dotenv.parse(readFileSync(ENV_PATH, 'utf8'));
}

function assertLoopbackEnv(env) {
  const url = env.SUPABASE_URL || '';
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(url)) {
    console.error(`REFUSING TO RUN: .env.test.local SUPABASE_URL is not loopback (${url || 'missing'})`);
    process.exit(2);
  }
  if (!env.SUPABASE_SERVICE_ROLE_KEY || !env.SUPABASE_ANON_KEY) {
    console.error('REFUSING TO RUN: .env.test.local is missing SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY');
    process.exit(2);
  }
}

function assertPortFree(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      reject(new Error(`端口 ${port} 已被占用（${error.code || error.message}）：先停掉占用它的进程再跑`));
    });
    server.once('listening', () => server.close(() => resolve()));
    server.listen(port, '127.0.0.1');
  });
}

/** 收集子进程最近的输出，启动失败时能把原始报错打出来。 */
function trackOutput(child) {
  const chunks = [];
  const push = (chunk) => {
    chunks.push(String(chunk));
    if (chunks.length > 200) chunks.shift();
  };
  if (child.stdout) child.stdout.on('data', push);
  if (child.stderr) child.stderr.on('data', push);
  return () => chunks.join('').slice(-6000);
}

async function waitHttp(url, timeoutMs, child, readLogs) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`${url} 启动进程已退出（code=${child.exitCode}）：\n${readLogs()}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`等待 ${url} 超时（${last}）：\n${readLogs ? readLogs() : ''}`);
}

function stopTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
}

function runPlaywright(env, extraEnv) {
  return new Promise((resolve, reject) => {
    const args = ['exec', 'playwright', 'test', '--project=ats-real'];
    const child = process.platform === 'win32'
      ? spawn(`pnpm ${args.join(' ')}`, {
        cwd: WEB_ROOT,
        env: { ...env, ...extraEnv },
        stdio: 'inherit',
        shell: true,
      })
      : spawn('pnpm', args, {
        cwd: WEB_ROOT,
        env: { ...env, ...extraEnv },
        stdio: 'inherit',
      });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code: code ?? 1, signal }));
  });
}

async function main() {
  const testEnv = readTestEnv();
  assertLoopbackEnv(testEnv);

  await assertPortFree(API_PORT);
  await assertPortFree(WEB_PORT);

  const admin = createClient(testEnv.SUPABASE_URL, testEnv.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
  const bucket = testEnv.SUPABASE_RESUME_BUCKET || 'risingpath-resumes';
  const sampleText = readFileSync(
    path.join(ROOT, 'scripts', 'fixtures', 'ats-engine', 'sample-sde-resume.txt'),
    'utf8',
  ).trim();
  const samplePdf = readFileSync(
    path.join(ROOT, 'scripts', 'fixtures', 'ats-engine', 'sample-sde-resume.pdf'),
  );

  let apiProc = null;
  let webProc = null;
  let userId = null;
  let resumeId = null;
  let fileKey = null;

  try {
    // ---- 1) backend (test stack) ----
    console.log(`[1/4] 启动测试栈后端 ${API_BASE} …`);
    apiProc = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/server.ts'], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...testEnv,
        NODE_ENV: 'test',
        PORT: String(API_PORT),
        HOSTNAME: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const apiLogs = trackOutput(apiProc);
    await waitHttp(`${API_BASE}/api/configs`, 120000, apiProc, apiLogs);

    // ---- 2) seed a disposable user + confirmed resume ----
    console.log('[2/4] 建一次性测试用户与已确认简历 …');
    const email = `ats-e2e-${Date.now()}@liorvix.test`;
    const password = 'Ats-E2E-Passw0rd!!';
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw new Error(`createUser: ${created.error.message}`);
    userId = created.data.user.id;

    fileKey = `${userId}/ats-e2e-${Date.now()}.pdf`;
    const upload = await admin.storage.from(bucket).upload(fileKey, samplePdf, {
      contentType: 'application/pdf',
      upsert: true,
    });
    if (upload.error) throw new Error(`upload: ${upload.error.message}`);

    const inserted = await admin.from('resumes').insert({
      user_id: userId,
      file_key: fileKey,
      file_name: RESUME_FILE_NAME,
      parsed_content: sampleText,
      parsed_fields: {},
      user_info: { name: 'E2E Candidate', email: 'e2e@liorvix.test', phone: '', region: 'us' },
      profile: { skills: ['TypeScript', 'Python', 'SQL'], summary: '' },
      segmentation: {
        careerStage: 'senior',
        careerStageReason: 'e2e',
        schoolTier: 1,
        schoolTierSource: 'e2e',
        targetSchoolHits: [],
        majorMatch: 'aligned',
        regions: ['us'],
        experienceQuality: 'medium',
        summary: 'e2e fixture',
      },
      segmentation_confirmed: true,
      processing_status: 'ready',
      profile_version: 1,
    }).select('id').single();
    if (inserted.error) throw new Error(`insert resume: ${inserted.error.message}`);
    resumeId = inserted.data.id;

    // ---- 3) frontend proxy + real browser through the real login page ----
    console.log(`[3/4] 启动前端 ${WEB_BASE} → ${API_BASE}，跑真实登录浏览器 E2E …`);
    webProc = spawn(process.execPath, ['server.mjs'], {
      cwd: WEB_ROOT,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(WEB_PORT),
        API_ORIGIN: API_BASE,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const webLogs = trackOutput(webProc);
    await waitHttp(`${WEB_BASE}/`, 30000, webProc, webLogs);

    const result = await runPlaywright(process.env, {
      ATS_E2E: '1',
      ATS_E2E_BASE_URL: WEB_BASE,
      ATS_E2E_EMAIL: email,
      ATS_E2E_PASSWORD: password,
      ATS_E2E_RESUME_NAME: RESUME_FILE_NAME,
    });
    console.log('[4/4] 清理测试用户、简历文件与进程 …');
    if (result.code !== 0) {
      console.error(`ats-browser-e2e: Playwright exited with code ${result.code}${result.signal ? ` (${result.signal})` : ''}`);
      const apiTail = apiLogs().slice(-3000);
      if (apiTail.trim()) console.error(`--- 后端日志尾部 ---\n${apiTail}`);
      process.exitCode = result.code;
    } else {
      console.log('ats-browser-e2e: passed');
    }
  } finally {
    if (resumeId) await admin.from('resumes').delete().eq('id', resumeId).then(() => null, () => null);
    if (fileKey) await admin.storage.from(bucket).remove([fileKey]).then(() => null, () => null);
    if (userId) await admin.auth.admin.deleteUser(userId).then(() => null, () => null);
    stopTree(webProc);
    stopTree(apiProc);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
