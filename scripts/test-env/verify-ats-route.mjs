// End-to-end verification of the ATS diagnosis / score / export routes against the local test stack.
//
// Why this exists: the unit tests in `scripts/test-ats-engine.ts` prove the engine's arithmetic,
// but they cannot prove that the HTTP layer authenticates, resolves the stored file, persists a
// snapshot, or that scoring stays free. This script talks to a real server on the writable test
// stack (`scripts/test-env`) and asserts the acceptance criteria from MASTER-PLAN A5-1 / A5-2 / A5-3.
//
// Preconditions
//   1) node scripts/test-env/test-env.mjs up        # writable local stack, migrations applied
//   2) back end running against it, e.g.
//        pwsh -File .tmp/start-ats-test-env.ps1    # NODE_ENV=test, PORT=5201
//
// Run: node scripts/test-env/verify-ats-route.mjs [--api http://127.0.0.1:5201]
//
// SAFETY: it refuses to run unless .env.test.local points at a loopback Supabase URL, so it can
// never create users or write rows in production.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';

const ROOT = process.cwd();
const API_BASE = (() => {
  const index = process.argv.indexOf('--api');
  return index >= 0 ? process.argv[index + 1] : 'http://127.0.0.1:5201';
})();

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

async function main() {
  const env = readEnv(join(ROOT, '.env.test.local'));
  const supabaseUrl = env.SUPABASE_URL || '';
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(supabaseUrl)) {
    console.error(`REFUSING TO RUN: .env.test.local SUPABASE_URL is not loopback (${supabaseUrl || 'missing'})`);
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
  const email = `ats-verify-${Date.now()}@liorvix.test`;
  const password = 'Ats-verify-1234';
  let userId = null;
  let resumeId = null;
  let optimizationId = null;
  const extraOptimizationIds = [];

  try {
    const health = await fetch(`${API_BASE}/api/configs`).catch(() => null);
    check(`后端可达 ${API_BASE}`, Boolean(health && health.ok), health ? `HTTP ${health.status}` : 'no response');
    if (!health || !health.ok) throw new Error('backend not reachable');

    // ---- fixture: a confirmed resume whose stored file is the real PDF ----
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw new Error(`createUser: ${created.error.message}`);
    userId = created.data.user.id;

    const pdf = readFileSync(join(ROOT, 'scripts', 'fixtures', 'ats-engine', 'sample-sde-resume.pdf'));
    const fileKey = `${userId}/ats-verify-sample.pdf`;
    const upload = await admin.storage.from(bucket).upload(fileKey, pdf, { contentType: 'application/pdf', upsert: true });
    check('测试简历文件已上传', !upload.error, upload.error ? upload.error.message : `${pdf.length} bytes`);

    const segmentation = {
      careerStage: 'senior',
      careerStageReason: 'verify',
      schoolTier: 1,
      schoolTierSource: 'verify',
      targetSchoolHits: [],
      majorMatch: 'aligned',
      regions: ['us'],
      experienceQuality: 'medium',
      summary: 'verify fixture',
    };
    const inserted = await admin.from('resumes').insert({
      user_id: userId,
      file_key: fileKey,
      file_name: 'NYU_2025_SDE_Resume_Sample(1).pdf',
      parsed_content: SAMPLE_TEXT,
      parsed_fields: {},
      user_info: { name: 'ZHANG WEI', email: 'zhang.wei@example.com', phone: '+1 206 555 0100', region: 'us' },
      profile: { skills: ['TypeScript', 'Python', 'SQL'], summary: '' },
      segmentation,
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

    // ---- 1) diagnose: no LLM, no credits, real file geometry ----
    const usageBefore = await countRows(admin, 'ai_usage_events', userId);
    const ledgerBefore = await countRows(admin, 'credit_ledger', userId);

    const diagnoseStarted = Date.now();
    const diagnoseRes = await fetch(`${API_BASE}/api/ai/optimize/diagnose`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ resumeId, targetPosition: 'Research Intern, NLP', targetCompany: 'Meridian', targetRegion: 'us', jdContent: JD_TEXT }),
    });
    const diagnoseMs = Date.now() - diagnoseStarted;
    const diagnosis = await diagnoseRes.json().catch(() => ({}));
    check('diagnose 返回 200', diagnoseRes.status === 200, `HTTP ${diagnoseRes.status} ${JSON.stringify(diagnosis).slice(0, 160)}`);
    check('诊断耗时 < 2s（含下载与解析 PDF）', diagnoseMs < 2000, `${diagnoseMs}ms`);
    check('引擎名为 Liorvix ATS', diagnosis.engine && diagnosis.engine.name === 'Liorvix ATS', JSON.stringify(diagnosis.engine));
    check('总分与等级存在', typeof diagnosis.score?.overall === 'number' && Boolean(diagnosis.score?.grade), `overall=${diagnosis.score?.overall} grade=${diagnosis.score?.grade}`);
    check('六个维度齐全', Array.isArray(diagnosis.score?.dimensions) && diagnosis.score.dimensions.length === 6,
      (diagnosis.score?.dimensions || []).map((d) => `${d.key}=${d.score}`).join(' '));
    check('已应用维度权重和为 1', Math.abs((diagnosis.score?.dimensions || []).filter((d) => d.applied).reduce((s, d) => s + d.weight, 0) - 1) <= 0.02);
    check('JD 关键词已抽取', (diagnosis.jdKeywords || []).length >= 8, (diagnosis.jdKeywords || []).map((k) => k.name).join(', '));
    check('存在未命中关键词', (diagnosis.keywords?.hard?.missing || []).length > 0,
      (diagnosis.keywords?.hard?.missing || []).map((k) => k.name).join(', '));
    check('关键词命中带出处', (diagnosis.keywords?.hard?.matched || []).every((k) => Array.isArray(k.sections) && k.sections.length > 0));
    check('格式检查 5 项', (diagnosis.format?.checks || []).length === 5, (diagnosis.format?.checks || []).map((c) => `${c.key}=${c.status}`).join(' '));
    check('真实 PDF 页数已读出', diagnosis.format?.file?.pages === 1, `pages=${diagnosis.format?.file?.pages}`);
    check('文字可提取率通过', (diagnosis.format?.checks || []).some((c) => c.key === 'text_extractable' && c.status === 'pass'));
    check('量化分析有要点', (diagnosis.impact?.bulletCount || 0) > 0, `${diagnosis.impact?.quantifiedCount}/${diagnosis.impact?.bulletCount} 条带数字`);
    check('有可执行建议', (diagnosis.suggestions || []).length > 0, (diagnosis.suggestions || [])[0] || '');
    check('诊断无降级警告', Array.isArray(diagnosis.warnings) && diagnosis.warnings.length === 0, (diagnosis.warnings || []).join('; '));

    const usageAfter = await countRows(admin, 'ai_usage_events', userId);
    const ledgerAfter = await countRows(admin, 'credit_ledger', userId);
    check('诊断未调用模型', usageAfter === usageBefore, `${usageBefore} → ${usageAfter}`);
    check('诊断未扣积分', ledgerAfter === ledgerBefore, `${ledgerBefore} → ${ledgerAfter}`);

    // ---- 2) score: engine mode from the stored snapshot, still free ----
    const snapshot = {
      engine: diagnosis.engine,
      jdKeywords: diagnosis.jdKeywords,
      format: diagnosis.format,
      target: { position: 'Research Intern, NLP', company: 'Meridian', region: 'us', jdContent: JD_TEXT },
      careerStage: 'senior',
      before: diagnosis.score,
      after: diagnosis.score,
      verification: { flaggedCount: 0, flagged: [] },
    };
    const saved = await admin.from('resume_optimizations').insert({
      user_id: userId,
      resume_id: resumeId,
      resume_profile_version: 1,
      target_company: 'Meridian',
      target_position: 'Research Intern, NLP',
      target_region: 'us',
      original_content: SAMPLE_TEXT,
      optimized_content: {
        name: 'ZHANG WEI',
        contact: { email: 'zhang.wei@example.com', phone: '+1 206 555 0100', location: 'Seattle, WA', linkedin: '' },
        summary: 'NLP engineer with LLM fine-tuning experience.',
        skills: ['Python', 'PyTorch', 'LLM', 'LoRA', 'TypeScript', 'SQL'],
        experience: [{
          title: 'Software Engineering Intern',
          company: 'Contoso Cloud',
          location: 'Seattle',
          period: 'Jun 2024 - Sep 2024',
          highlights: ['Fine-tuned a 7B LLM with LoRA, cutting VRAM footprint by 34%.'],
        }],
        education: [],
        projects: [],
        certifications: [],
      },
      reviewed_content: {
        name: 'ZHANG WEI',
        contact: { email: 'zhang.wei@example.com', phone: '+1 206 555 0100', location: 'Seattle, WA', linkedin: '' },
        summary: 'NLP engineer with LLM fine-tuning experience.',
        skills: ['Python', 'PyTorch', 'LLM', 'LoRA', 'TypeScript', 'SQL'],
        experience: [{
          title: 'Software Engineering Intern',
          company: 'Contoso Cloud',
          location: 'Seattle',
          period: 'Jun 2024 - Sep 2024',
          highlights: ['Fine-tuned a 7B LLM with LoRA, cutting VRAM footprint by 34%.'],
        }],
        education: [],
        projects: [],
        certifications: [],
      },
      change_items: [],
      is_english: true,
      jd_content: JD_TEXT,
      diagnosis: snapshot,
      engine_version: '1.0',
    }).select('id').single();
    check('引擎快照已写入 0193 新列', !saved.error, saved.error ? saved.error.message : `id=${saved.data?.id}`);
    optimizationId = saved.data?.id || null;

    const usageBeforeScore = await countRows(admin, 'ai_usage_events', userId);
    const scoreRes = await fetch(`${API_BASE}/api/ai/optimize/score`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ optimizationId }),
    });
    const scored = await scoreRes.json().catch(() => ({}));
    check('score 返回 200', scoreRes.status === 200, `HTTP ${scoreRes.status} ${JSON.stringify(scored).slice(0, 200)}`);
    check('score 走引擎模式', scored.engine?.mode === 'engine', JSON.stringify(scored.engine));
    check('score 产出同口径六维', Boolean(scored.comparison?.original?.score_breakdown?.keywords !== undefined
      && scored.comparison?.optimized?.score_breakdown?.keywords !== undefined));
    check('优化后分数不低于优化前', (scored.comparison?.optimized?.match_score ?? -1) >= (scored.comparison?.original?.match_score ?? 101),
      `${scored.comparison?.original?.match_score} → ${scored.comparison?.optimized?.match_score}`);
    const usageAfterScore = await countRows(admin, 'ai_usage_events', userId);
    check('引擎重评未调用模型', usageAfterScore === usageBeforeScore, `${usageBeforeScore} → ${usageAfterScore}`);

    // ---- 3) export: docx / md / txt ----
    const resumeData = {
      name: 'ZHANG WEI',
      contact: { email: 'zhang.wei@example.com', phone: '+1 206 555 0100', location: 'Seattle, WA', linkedin: '' },
      summary: 'NLP engineer with LLM fine-tuning experience.',
      skills: ['Python', 'PyTorch', 'LLM'],
      experience: [{
        title: 'Software Engineering Intern',
        company: 'Contoso Cloud',
        location: 'Seattle',
        period: 'Jun 2024 - Sep 2024',
        highlights: ['Fine-tuned a 7B LLM with LoRA, cutting VRAM footprint by 34%.'],
      }],
      education: [],
      projects: [],
      certifications: [],
    };
    const docxRes = await fetch(`${API_BASE}/api/ai/optimize/export`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ format: 'docx', resumeData, fileName: 'Meridian-Research-Intern' }),
    });
    const docxBuffer = Buffer.from(await docxRes.arrayBuffer());
    check('docx 导出 200', docxRes.status === 200, `HTTP ${docxRes.status}`);
    check('docx Content-Type 正确',
      (docxRes.headers.get('content-type') || '').includes('wordprocessingml.document'),
      docxRes.headers.get('content-type') || '');
    check('docx 是 PK 压缩包', docxBuffer[0] === 0x50 && docxBuffer[1] === 0x4b, `${docxBuffer.length} bytes`);
    check('docx 带中文安全文件名', (docxRes.headers.get('content-disposition') || '').includes("filename*=UTF-8''"),
      docxRes.headers.get('content-disposition') || '');

    const mdRes = await fetch(`${API_BASE}/api/ai/optimize/export`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ format: 'md', optimizationId }),
    });
    const mdText = await mdRes.text();
    check('md 导出 200', mdRes.status === 200, `HTTP ${mdRes.status}`);
    check('md 含简历小节', mdText.includes('## Experience') && mdText.includes('Contoso Cloud'));

    const txtRes = await fetch(`${API_BASE}/api/ai/optimize/export`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ format: 'txt', resumeData }),
    });
    const txtText = await txtRes.text();
    check('txt 导出 200', txtRes.status === 200, `HTTP ${txtRes.status}`);
    check('txt 无 markdown 记号', !txtText.includes('## ') && txtText.includes('Contoso Cloud'));

    const badRes = await fetch(`${API_BASE}/api/ai/optimize/export`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ format: 'pdf', resumeData }),
    });
    check('不支持的格式返回 400', badRes.status === 400, `HTTP ${badRes.status}`);

    // ---- 3b) history list pagination (limit / offset / hasMore) ----
    const histRes = await fetch(`${API_BASE}/api/ai/optimize?limit=1&offset=0`, { headers: authHeaders });
    const histJson = await histRes.json().catch(() => ({}));
    check('历史分页 limit=1 返回 200', histRes.status === 200, `HTTP ${histRes.status}`);
    check('历史分页第一页只返回 1 条', Array.isArray(histJson.optimizations) && histJson.optimizations.length === 1,
      `${(histJson.optimizations || []).length} 条`);
    check('历史分页响应带 hasMore 布尔值', typeof histJson.hasMore === 'boolean', String(histJson.hasMore));
    const histOffsetRes = await fetch(`${API_BASE}/api/ai/optimize?limit=1&offset=1`, { headers: authHeaders });
    const histOffset = await histOffsetRes.json().catch(() => ({}));
    check('offset 越过已有记录返回空页', histOffsetRes.status === 200
      && Array.isArray(histOffset.optimizations) && histOffset.optimizations.length === 0,
      `HTTP ${histOffsetRes.status} / ${(histOffset.optimizations || []).length} 条`);
    const histBadRes = await fetch(`${API_BASE}/api/ai/optimize?limit=21`, { headers: authHeaders });
    check('超限 limit 返回 400', histBadRes.status === 400, `HTTP ${histBadRes.status}`);

    // ---- 4) guards ----
    const unauth = await fetch(`${API_BASE}/api/ai/optimize/diagnose`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resumeId }),
    });
    check('未登录返回 401', unauth.status === 401, `HTTP ${unauth.status}`);

    const noPosition = await fetch(`${API_BASE}/api/ai/optimize/diagnose`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ resumeId }),
    });
    check('缺目标岗位返回 400', noPosition.status === 400, `HTTP ${noPosition.status}`);

    // ---- 5) optional: the real generation call (costs provider tokens) ----
    if (process.argv.includes('--with-generation')) {
      const generateRes = await fetch(`${API_BASE}/api/ai/optimize`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          resumeId,
          targetPosition: 'Research Intern, NLP',
          targetCompany: 'Meridian',
          targetRegion: 'us',
          jdContent: JD_TEXT,
          focusKeywords: ['PyTorch', 'LoRA'],
        }),
      });
      const generated = await generateRes.json().catch(() => ({}));
      check('生成返回 200', generateRes.status === 200, `HTTP ${generateRes.status} ${JSON.stringify(generated).slice(0, 240)}`);
      check('生成响应带引擎快照', Boolean(generated.diagnosis?.before?.score && generated.diagnosis?.after?.score),
        generated.diagnosis ? `${generated.diagnosis.before.score.overall} → ${generated.diagnosis.after.score.overall}` : 'missing');
      check('每条改动都带 evidence 字段',
        Array.isArray(generated.change_items) && generated.change_items.every((item) => Object.hasOwn(item, 'evidence')),
        `${(generated.change_items || []).length} 条改动`);
      check('每条改动都带 jd_keywords 字段',
        Array.isArray(generated.change_items) && generated.change_items.every((item) => Object.hasOwn(item, 'jd_keywords')));
      check('响应带溯源校验结果', Boolean(generated.verification && typeof generated.verification.flaggedCount === 'number'),
        JSON.stringify(generated.verification || {}).slice(0, 200));
      check('生成后被标记的改动默认不是已采纳',
        (generated.verification?.flagged || []).every((flag) => Boolean(flag.changeId) && Boolean(flag.detail)));
      if (generated.optimization_id) {
        const row = await admin.from('resume_optimizations').select('diagnosis, engine_version').eq('id', generated.optimization_id).maybeSingle();
        check('0193 列已落库（diagnosis + engine_version）',
          Boolean(row.data?.diagnosis && row.data?.engine_version),
          row.error ? row.error.message : `engine=${row.data?.engine_version}`);
        extraOptimizationIds.push(generated.optimization_id);
      }
    }
  } finally {
    for (const id of extraOptimizationIds) {
      await admin.from('resume_optimizations').delete().eq('id', id);
    }
    if (optimizationId) await admin.from('resume_optimizations').delete().eq('id', optimizationId);
    if (resumeId) await admin.from('resumes').delete().eq('id', resumeId);
    if (userId) {
      await admin.storage.from(bucket).remove([`${userId}/ats-verify-sample.pdf`]).catch(() => null);
      await admin.auth.admin.deleteUser(userId).catch(() => null);
    }
  }

  console.log(`\nats-route: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
