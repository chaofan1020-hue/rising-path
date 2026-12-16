// End-to-end verification of the ATS optimize SSE route with a REAL LLM.
//
// Why this exists: `scripts/test-ats-optimize-stream.ts` proves the SSE envelope
// and stage ordering with a fake model. This script goes through the real HTTP
// path against the writable local test stack (`.env.test.local`) and the real
// provider configured there, so it can prove that a live generation request
// streams `stage` / `progress` events before the final `result` — and that the
// result is persisted to the test database.
//
// Preconditions
//   1) node scripts/test-env/test-env.mjs up          # writable local stack (5440)
//   2) backend on 5201 started with NODE_ENV=test + .env.test.local
//   3) frontend proxy on 5301 (default API_BASE): API_ORIGIN=http://127.0.0.1:5201 node server.mjs
//
// Run: node scripts/test-env/verify-ats-optimize-stream.mjs [--api http://127.0.0.1:5301]
//
// SAFETY: refuses to run unless `.env.test.local` points at a loopback Supabase
// URL that is NOT the read-only production proxy (5439), and the API base is
// loopback as well. It creates one disposable user / resume and cleans them up.
//
// COST: sends exactly ONE real LLM generation request (`resume_optimize`).

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const ROOT = process.cwd();
const API_BASE = (() => {
  const index = process.argv.indexOf('--api');
  return index >= 0 ? process.argv[index + 1] : 'http://127.0.0.1:5301';
})();
const REQUEST_TIMEOUT_MS = 240000;

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}${detail ? `  — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ''}`);
  }
}

function readEnv(path) {
  const map = {};
  if (!existsSync(path)) return map;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 0) continue;
    map[line.slice(0, index).trim()] = line.slice(index + 1);
  }
  return map;
}

const SAMPLE_TEXT = readFileSync(
  join(ROOT, 'scripts', 'fixtures', 'ats-engine', 'sample-sde-resume.txt'),
  'utf8',
).trim();

const JD_TEXT = `Research Intern, NLP - Meridian
We are hiring a Research Intern to work on applied NLP.

Responsibilities
- Train and fine-tune LLM and transformer models
- Run distributed training experiments

Requirements
- Proficiency with Python and PyTorch
- Experience with LLM, LoRA and quantization
- Familiarity with PyTorch Distributed and FlashAttention
- Hands-on experience with BERT or RoBERTa
- Strong communication and collaboration skills

Nice to have
- Experience with CUDA and Triton kernels`;

async function countRows(supabase, table, userId) {
  const { count, error } = await supabase
    .from(table)
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (error) throw new Error(`${table} count failed: ${error.message}`);
  return count || 0;
}

/**
 * Read an SSE response incrementally and timestamp each complete event block.
 * Returns events in arrival order; each carries `_atMs` (relative to request start).
 */
async function readSse(response, startedAt) {
  const events = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let chunks = 0;
  let firstChunkAtMs = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const atMs = Date.now() - startedAt;
    chunks += 1;
    if (firstChunkAtMs === null) firstChunkAtMs = atMs;
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');

    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary < 0) break;
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (!block.trim()) continue;
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch (error) {
        events.push({ type: '__unparsable__', raw: data, error: String(error), _atMs: atMs });
        continue;
      }
      events.push({ ...event, _atMs: atMs });
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    events.push({ type: '__trailing__', raw: buffer.trim(), _atMs: Date.now() - startedAt });
  }
  return { events, chunks, firstChunkAtMs };
}

async function main() {
  const env = readEnv(join(ROOT, '.env.test.local'));
  const supabaseUrl = env.SUPABASE_URL || '';
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(supabaseUrl)) {
    console.error(`REFUSING TO RUN: .env.test.local SUPABASE_URL is not loopback (${supabaseUrl || 'missing'})`);
    process.exit(2);
  }
  if (/:(5439)(\/|$)/.test(supabaseUrl)) {
    console.error('REFUSING TO RUN: 5439 is the read-only production proxy; this script needs the writable test stack.');
    process.exit(2);
  }
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(API_BASE)) {
    console.error(`REFUSING TO RUN: API base is not loopback (${API_BASE})`);
    process.exit(2);
  }
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = env.SUPABASE_ANON_KEY;
  const bucket = env.SUPABASE_RESUME_BUCKET || 'risingpath-resumes';
  if (!serviceKey || !anonKey) {
    console.error('REFUSING TO RUN: .env.test.local is missing SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY');
    process.exit(2);
  }

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const email = `ats-stream-verify-${Date.now()}@liorvix.test`;
  const password = 'Ats-stream-verify-1234';
  let userId = null;
  let resumeId = null;
  let fileKey = null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const health = await fetch(`${API_BASE}/api/configs`).catch(() => null);
    check(`后端可达 ${API_BASE}`, Boolean(health && health.ok), health ? `HTTP ${health.status}` : 'no response');
    if (!health || !health.ok) throw new Error('backend not reachable');

    // ---- fixture: one disposable user with a confirmed resume on the stored PDF ----
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw new Error(`createUser: ${created.error.message}`);
    userId = created.data.user.id;

    const pdf = readFileSync(join(ROOT, 'scripts', 'fixtures', 'ats-engine', 'sample-sde-resume.pdf'));
    fileKey = `${userId}/ats-stream-verify.pdf`;
    const upload = await admin.storage.from(bucket).upload(fileKey, pdf, { contentType: 'application/pdf', upsert: true });
    check('测试简历文件已上传', !upload.error, upload.error ? upload.error.message : `${pdf.length} bytes`);

    const inserted = await admin.from('resumes').insert({
      user_id: userId,
      file_key: fileKey,
      file_name: 'NYU_2025_SDE_Resume_Sample(1).pdf',
      parsed_content: SAMPLE_TEXT,
      parsed_fields: {},
      user_info: { name: 'ZHANG WEI', email: 'zhang.wei@example.com', phone: '+1 206 555 0100', region: 'us' },
      profile: { skills: ['TypeScript', 'Python', 'SQL'], summary: '' },
      segmentation: {
        careerStage: 'senior',
        careerStageReason: 'stream verify',
        schoolTier: 1,
        schoolTierSource: 'stream verify',
        targetSchoolHits: [],
        majorMatch: 'aligned',
        regions: ['us'],
        experienceQuality: 'medium',
        summary: 'stream verify fixture',
      },
      segmentation_confirmed: true,
      processing_status: 'ready',
      profile_version: 1,
    }).select('id').single();
    if (inserted.error) throw new Error(`insert resume: ${inserted.error.message}`);
    resumeId = inserted.data.id;

    const signIn = await createClient(supabaseUrl, anonKey, { auth: { persistSession: false } })
      .auth.signInWithPassword({ email, password });
    if (signIn.error) throw new Error(`signIn: ${signIn.error.message}`);
    const token = signIn.data.session.access_token;
    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // ---- 0) guard + route warmup: unauthenticated stream request stays a JSON 401 ----
    const guardRes = await fetch(`${API_BASE}/api/ai/optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ resumeId, stream: true }),
      signal: controller.signal,
    });
    const guardType = guardRes.headers.get('content-type') || '';
    await guardRes.text().catch(() => '');
    check('无 token 的流式请求返回 401 JSON（不是 SSE）',
      guardRes.status === 401 && !guardType.includes('text/event-stream'),
      `HTTP ${guardRes.status} type=${guardType}`);

    // ---- 1) the single real-LLM streaming request ----
    const usageBefore = await countRows(admin, 'ai_usage_events', userId);
    const startedAt = Date.now();
    const res = await fetch(`${API_BASE}/api/ai/optimize`, {
      method: 'POST',
      headers: { ...authHeaders, Accept: 'text/event-stream' },
      body: JSON.stringify({
        resumeId,
        targetPosition: 'Research Intern, NLP',
        targetCompany: 'Meridian',
        targetRegion: 'us',
        jdContent: JD_TEXT,
        focusKeywords: ['PyTorch', 'LoRA'],
        stream: true,
      }),
      signal: controller.signal,
    });
    const headersAtMs = Date.now() - startedAt;
    const contentType = res.headers.get('content-type') || '';
    const cacheControl = res.headers.get('cache-control') || '';

    if (res.status !== 200 || !contentType.includes('text/event-stream')) {
      const text = await res.text().catch(() => '');
      check('流式请求返回 200 text/event-stream', false, `HTTP ${res.status} type=${contentType} body=${text.slice(0, 240)}`);
      throw new Error('not an SSE response; skip stream assertions');
    }

    check('流式请求返回 200 text/event-stream', true, `${contentType} / headers=${headersAtMs}ms`);
    check('SSE 响应禁止缓存/转换', /no-cache/i.test(cacheControl) && /no-transform/i.test(cacheControl), cacheControl);

    const { events, chunks, firstChunkAtMs } = await readSse(res, startedAt);
    const totalMs = Date.now() - startedAt;

    const stages = events.filter((e) => e.type === 'stage');
    const progress = events.filter((e) => e.type === 'progress');
    const results = events.filter((e) => e.type === 'result');
    const errors = events.filter((e) => e.type === 'error');
    const unparsable = events.filter((e) => e.type === '__unparsable__' || e.type === '__trailing__');
    const resultEvent = results[results.length - 1];
    const payload = resultEvent?.data;
    const generateEvent = stages.find((s) => s.stage === 'generate');

    const firstEventAtMs = events.length ? events[0]._atMs : null;
    const firstProgressAtMs = progress.length ? progress[0]._atMs : null;
    const resultAtMs = resultEvent ? resultEvent._atMs : null;
    const stageOrder = stages.map((e) => e.stage);

    check('流内没有 error 事件', errors.length === 0, errors.map((e) => e.error).join('; '));
    check('没有不可解析/残留事件', unparsable.length === 0, unparsable.map((e) => e.type).join(', '));
    check('阶段事件顺序为 precheck → diagnose → generate → verify → score → save',
      JSON.stringify(stageOrder) === JSON.stringify(['precheck', 'diagnose', 'generate', 'verify', 'score', 'save']),
      stageOrder.join(' → '));
    check('generate 阶段带正数 expectedChars',
      Boolean(generateEvent) && Number.isFinite(generateEvent.expectedChars) && generateEvent.expectedChars > 0,
      generateEvent ? `expectedChars=${generateEvent.expectedChars}` : 'missing');
    check('至少收到 1 条 progress', progress.length >= 1, `${progress.length} 条`);
    check('progress 的 chars 均为非负整数且单调不减',
      progress.every((e) => Number.isInteger(e.chars) && e.chars >= 0)
        && progress.every((e, i) => i === 0 || e.chars >= progress[i - 1].chars),
      progress.map((e) => e.chars).join(', '));
    check('最终 progress 反映真实生成字数（> 0）',
      progress.length > 0 && progress[progress.length - 1].chars > 0,
      progress.length ? `${progress[progress.length - 1].chars} chars` : 'missing');
    check('收到且仅收到 1 个 result', results.length === 1, `${results.length} 个`);

    check('首个事件明显早于 result（真实流式，不是整包缓冲）',
      firstEventAtMs !== null && resultAtMs !== null
        && firstEventAtMs <= 10000
        && firstEventAtMs + 500 < resultAtMs,
      `firstEvent=${firstEventAtMs}ms, firstChunk=${firstChunkAtMs}ms, result=${resultAtMs}ms, total=${totalMs}ms, chunks=${chunks}`);
    check('首个 progress 早于 result',
      firstProgressAtMs !== null && resultAtMs !== null && firstProgressAtMs < resultAtMs,
      `firstProgress=${firstProgressAtMs}ms, result=${resultAtMs}ms`);

    check('result 带优化结果体', Boolean(payload && typeof payload === 'object' && payload.resume_data && payload.optimized_content));
    check('result 带 optimization_id', Boolean(payload?.optimization_id), String(payload?.optimization_id || 'missing'));
    check('result 带评分前后（before / after）',
      Number.isFinite(payload?.diagnosis?.before?.score?.overall)
        && Number.isFinite(payload?.diagnosis?.after?.score?.overall),
      `${payload?.diagnosis?.before?.score?.overall} → ${payload?.diagnosis?.after?.score?.overall}`);
    check('result 带溯源校验结果', Boolean(payload?.verification && typeof payload.verification.flaggedCount === 'number'),
      JSON.stringify(payload?.verification || {}).slice(0, 200));
    check('change_items 非空，每条带 evidence 字段',
      Array.isArray(payload?.change_items) && payload.change_items.length > 0
        && payload.change_items.every((item) => Object.hasOwn(item, 'evidence')),
      `${(payload?.change_items || []).length} 条改动`);
    check('change_items 每条带 jd_keywords 字段',
      Array.isArray(payload?.change_items) && payload.change_items.every((item) => Object.hasOwn(item, 'jd_keywords')));

    // ---- 2) persistence + proof that this was a real provider call ----
    let row = null;
    if (payload?.optimization_id) {
      const queried = await admin.from('resume_optimizations')
        .select('id, user_id, resume_id, engine_version, diagnosis, optimized_content')
        .eq('id', payload.optimization_id)
        .maybeSingle();
      row = queried.data;
    }
    check('optimization 行已写入测试库',
      Boolean(row && row.user_id === userId && String(row.resume_id) === String(resumeId)
        && row.diagnosis && row.engine_version && row.optimized_content),
      row ? `id=${row.id}, engine=${row.engine_version}` : 'missing');

    const usageAfter = await countRows(admin, 'ai_usage_events', userId);
    check('确实调用了一次真实模型（写了 usage 事件）', usageAfter > usageBefore, `${usageBefore} → ${usageAfter}`);

    console.log(
      `\nATS optimize SSE timing: headers=${headersAtMs}ms firstEvent=${firstEventAtMs}ms `
      + `firstProgress=${firstProgressAtMs}ms result=${resultAtMs}ms total=${totalMs}ms `
      + `chunks=${chunks} stages=${stages.length} progress=${progress.length}`,
    );
  } finally {
    clearTimeout(timeout);
    if (userId) {
      try {
        await admin.from('resume_optimizations').delete().eq('user_id', userId);
      } catch {
        // best-effort cleanup
      }
    }
    if (resumeId) {
      try {
        await admin.from('resumes').delete().eq('id', resumeId);
      } catch {
        // best-effort cleanup
      }
    }
    if (userId && fileKey) {
      await admin.storage.from(bucket).remove([fileKey]).catch(() => null);
    }
    if (userId) await admin.auth.admin.deleteUser(userId).catch(() => null);
  }

  console.log(`\nats-optimize-stream: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
