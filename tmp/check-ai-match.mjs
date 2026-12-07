import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

// AI 选岗（MATCH-01~04）回归：不依赖真实 5200 后端，所有 /api/** 都在本文件里 mock。
// 覆盖：视图可进、筛选默认值来自已确认画像、SSE 进度、结果卡字段、六维展开、
// 收藏/ATS/加入队列/详情、402 积分不足、504 超时保留部分结果、取消不残留 loading、
// 列表卡不再有本地匹配分、390 无横向溢出、控制台 0 error。
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:5300/').replace(/\/?$/, '/');
const out = 'output/workspace';
mkdirSync(out, { recursive: true });

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) console.error(`FAIL ${name} :: ${JSON.stringify(detail)}`);
}

const now = Date.now();
const DAY = 86400000;
const iso = (value) => new Date(value).toISOString();

function cardJob(id, title, company, region) {
  return {
    id,
    title,
    company,
    region,
    direction: 'SDE',
    salary_range: '',
    card_v2: {
      id,
      title,
      company: { name: company, industry: ['Software'] },
      location: { label: region, workModel: 'hybrid' },
      level: 'entry',
      postedAt: iso(now - 3 * 3600e3),
      salary: null,
      skills: [{ name: 'TypeScript' }],
      sponsorship: { kind: 'explicit' },
      detailHref: '/jobs/' + id,
    },
  };
}

const listPayload = {
  jobs: [cardJob(101, 'Backend Engineer', 'Acme Labs', 'Austin, TX'), cardJob(102, 'Data Engineer', 'Northwind', 'Toronto, ON')],
  pagination: { offset: 0, limit: 100, returned: 2, total: 2, has_more: false },
};

const resumePayload = {
  resumes: [
    {
      id: 77,
      file_name: '王小明_简历.pdf',
      processing_status: 'ready',
      segmentation_confirmed: true,
      is_primary: true,
      profile_version: 3,
      segmentation: { regions: ['us', 'uk'], careerStage: 'returning_intern' },
      profile: { intention: { visaStatus: 'us_opt', roles: ['Backend Engineer', 'Data Engineer'] } },
    },
  ],
};

function matchRow(extra) {
  const base = {
    job_id: 9000,
    job_title: 'Software Engineer',
    company: 'Contoso',
    match_score: 70,
    score_breakdown: { ats: 70, keywords: 66, experience: 72, evidence: 60, region: 80, profile_fit: 75 },
    breakdown_labels: {
      ats: 'ATS 命中度',
      keywords: '关键词匹配',
      experience: '经验匹配',
      evidence: '证据充分度',
      region: '地区匹配',
      profile_fit: '岗位方向契合',
    },
    match_reason: '技能和方向都对得上。',
    evidence: ['简历里有 TypeScript 项目', '目标岗位是后端', '地区符合'],
    key_gaps: ['缺少生产环境经验'],
    suggestions: '补充一段线上服务经历。',
    recommendation_type: 'apply_now',
    confidence: 80,
    eligibility: { status: 'eligible', reasons: [] },
    field_quality: { location: 'verified', salary: 'missing', experience: 'derived', sponsorship: 'verified', deadline: 'missing' },
    explain_status: 'ready',
    score_version: 'weights-1.0.0',
    role_fit: 'direct',
    resume_profile_version: 3,
    region: 'Austin, TX',
    sponsorship: 'yes',
    salary_range: '',
    valid_through: iso(now + 5 * DAY),
    analysis_source: 'model',
  };
  return { ...base, ...extra };
}

const MATCHES = [
  matchRow({
    job_id: 9001,
    job_title: 'Senior Backend Engineer',
    company: 'Acme Labs',
    match_score: 88,
    recommendation_type: 'apply_now',
    evidence: ['简历里 3 个 TypeScript 项目', '目标岗位就是后端', '地区符合美国', '技能命中 6 项'],
    key_gaps: ['缺少高并发经验', '没有云厂商认证', '实习时长偏短'],
  }),
  matchRow({
    job_id: 9002,
    job_title: 'Data Engineer',
    company: 'Northwind',
    match_score: 74,
    recommendation_type: 'improve_then_apply',
    eligibility: { status: 'uncertain', reasons: ['官网没有写明是否 sponsor'] },
    field_quality: { location: 'verified', salary: 'verified', experience: 'derived', sponsorship: 'missing', deadline: 'verified' },
    confidence: 62,
  }),
  matchRow({
    job_id: 9003,
    job_title: 'Platform Engineer',
    company: 'Globex',
    match_score: 61,
    recommendation_type: 'low_priority',
    explain_status: 'pending',
    match_reason: '基础设施经历偏少，先补齐再看。',
  }),
  matchRow({
    job_id: 9004,
    job_title: 'ML Engineer',
    company: 'Initech',
    match_score: 42,
    recommendation_type: 'low_priority',
    eligibility: { status: 'blocked', reasons: ['岗位要求博士学历', '需要 5 年以上经验'] },
    confidence: 71,
    valid_through: iso(now - DAY),
  }),
  matchRow({
    job_id: 9005,
    job_title: 'Frontend Engineer',
    company: 'Umbrella',
    match_score: 79,
    recommendation_type: 'apply_now',
    explain_status: 'failed',
    analysis_source: 'features',
  }),
  matchRow({
    job_id: 9006,
    job_title: 'Backend Engineer',
    company: 'Soylent',
    match_score: 66,
    recommendation_type: 'improve_then_apply',
    confidence: 48,
    field_quality: { location: 'verified', salary: 'missing', experience: 'derived', sponsorship: 'verified', deadline: 'verified' },
  }),
];

function sse(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

function rankedMatches() {
  return MATCHES.map((match) => ({ ...match, explain_status: match.explain_status === 'ready' ? 'pending' : match.explain_status }));
}

function donePayload() {
  return {
    matches: MATCHES,
    resume_profile_version: 3,
    candidate_count: 42,
    excluded_candidate_count: 4,
    explained_count: 4,
    pending_explain_count: 1,
    failed_explain_count: 1,
    cached: false,
    partial: false,
    batch_count: 1,
    completed_batch_count: 1,
    failed_batch_count: 0,
    persistence_warning: null,
    report_limit: 8,
    explain_limit: 8,
    score_version: 'weights-1.0.0',
    match_summary: { retrieved_count: 42, suitable_count: 6, selected_count: 6, empty_reason: null },
  };
}

const OK_STREAM = sse([
  { type: 'stage', stage: 'retrieval' },
  { type: 'stage', stage: 'ranking' },
  { type: 'ranked', matches: rankedMatches() },
  { type: 'stage', stage: 'explaining', current: 0, total: 6 },
  { type: 'explanation', match: MATCHES[0] },
  { type: 'stage', stage: 'explaining', current: 1, total: 6 },
  { type: 'explanation', match: MATCHES[1] },
  { type: 'stage', stage: 'explaining', current: 2, total: 6 },
  { type: 'explanation', match: MATCHES[3] },
  { type: 'stage', stage: 'explaining', current: 3, total: 6 },
  { type: 'explanation', match: MATCHES[5] },
  { type: 'stage', stage: 'complete' },
  { type: 'done', payload: donePayload() },
]);

let matchMode = 'ok';
let resumeState = 'confirmed';
let hangResolve;
const hang = new Promise((resolve) => { hangResolve = resolve; });
const matchPosts = [];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() !== 'error') return;
  const text = message.text();
  // 402 / 504 是本次故意构造的错误响应，浏览器会为它记一条资源加载失败
  if (/Failed to load resource/.test(text) || /net::ERR_/.test(text)) return;
  consoleErrors.push(text);
});
page.on('pageerror', (error) => consoleErrors.push('pageerror: ' + error.message));

await page.route('**/api/**', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const json = (body, status = 200) => route.fulfill({
    status,
    contentType: 'application/json; charset=utf-8',
    headers: { 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  });

  if (path === '/api/jobs') return json(listPayload);
  if (path === '/api/favorites') {
    if (request.method() === 'POST' || request.method() === 'DELETE') return json({ data: null, error: null });
    return json({ favorites: [] });
  }
  if (path === '/api/credits') return json({ data: { balance: 268, lifetimeGranted: 300, lifetimeSpent: 32 }, error: null });
  if (path === '/api/account/profile') return json({ data: { display_name: 'Tester' }, error: null });
  if (path === '/api/resume') {
    if (resumeState === 'none') return json({ resumes: [] });
    if (resumeState === 'unconfirmed') {
      return json({ resumes: [{ ...resumePayload.resumes[0], segmentation_confirmed: false }] });
    }
    return json(resumePayload);
  }
  if (/^\/api\/jobs\/\d+$/.test(path)) {
    const id = Number(path.split('/').pop());
    const match = MATCHES.find((item) => item.job_id === id);
    const job = listPayload.jobs.find((item) => item.id === id) || listPayload.jobs[0];
    return json({
      job: {
        id,
        title: match ? match.job_title : job.title,
        company: match ? match.company : job.company,
        region: match ? match.region : job.region,
        direction: 'SDE',
        description: 'Build and ship backend services.',
        requirements: '3+ years of experience.',
        salary_range: '',
        valid_through: iso(now + 12 * DAY),
        sponsorship: 'yes',
        posted_at: iso(now - 3 * 3600e3),
        employment_type: 'Full time',
        workplace_type: 'hybrid',
        company_profile: null,
        field_evidence: null,
      },
      linkCheck: { status: 200, checkedAt: iso(now), stale: false },
    });
  }
  if (path === '/api/ai/match' && request.method() === 'GET') {
    return json({ match: null, resume_profile_version: 3 });
  }
  if (path === '/api/ai/match' && request.method() === 'POST') {
    matchPosts.push(JSON.parse(request.postData() || '{}'));
    if (matchMode === 'hang') { await hang; return; }
    if (matchMode === 'credits') return json({ data: null, error: '积分不足，无法开始 AI 选岗', code: 'CREDIT_INSUFFICIENT' }, 402);
    if (matchMode === 'timeout') return json({ error: 'AI匹配超时，请稍后重试或缩小筛选范围' }, 504);
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
      body: OK_STREAM,
    });
  }
  return json({ error: 'not mocked: ' + path }, 404);
});

await page.goto(BASE + '#match', { waitUntil: 'load', timeout: 60000 });
await page.waitForSelector('#v-jobs .job', { state: 'attached', timeout: 90000 });
await page.waitForFunction(() => {
  const boot = document.getElementById('lxr-boot');
  return !boot || boot.hidden || getComputedStyle(boot).display === 'none';
}, { timeout: 90000 });

check('hash #match 直达视图', await page.locator('#v-match.on').count() === 1);

// 列表卡不再有本地匹配分
await page.click('[data-go="jobs"]');
await page.waitForSelector('#v-jobs.on', { timeout: 10000 });
check('列表卡没有本地匹配环', (await page.locator('#rows .jmatch').count()) === 0);
check('列表卡没有本地百分比徽标', (await page.locator('#rows .jms').count()) === 0);
check('排序菜单的匹配度置灰', await page.locator('#sortMatch').isDisabled());
check('排序菜单标记去 AI 选岗', (await page.locator('#sortMatch .sortnote').evaluate((el) => el.textContent)).includes('AI 选岗'));

// 进入视图（nav 点击与 hash 直达共用 go()）
await page.click('[data-go="match"]');
await page.waitForSelector('#v-match.on', { timeout: 10000 });
check('视图可进', await page.locator('#v-match').isVisible());
check('空闲时不显示取消', await page.locator('#matchCancel').isHidden());
await page.waitForTimeout(450); // 让 .view 的 0.32s 淡入动画走完，截图才是稳定态
await page.screenshot({ path: `${out}/ai-match-check-top.png`, fullPage: false });
check('简历信息来自已确认画像', (await page.locator('.mresline .mrtxt b').innerText()).includes('王小明'));

const onChips = await page.locator('.mchip.on').evaluateAll((nodes) => nodes.map((node) => node.dataset.mf + ':' + node.dataset.mv));
check('默认地区来自 segmentation', onChips.includes('region:美国') && onChips.includes('region:英国'), onChips);
check('默认岗位类型来自 careerStage', onChips.includes('jobType:实习') && onChips.includes('jobType:校招'), onChips);
check('默认方向来自画像 target roles', onChips.includes('direction:SDE') && onChips.includes('direction:Data'), onChips);
check('签证默认排除不支持', onChips.includes('sponsorship:exclude_no'), onChips);
check('赞助默认来自画像', (await page.locator('#matchBal').innerText()).includes('268'));

// 开始匹配：先断言进行中的忙碌态，再断言结果（mock 的 SSE 一次性到齐）
await page.click('[data-mstart]');
await page.waitForSelector('.mcard2', { timeout: 15000 });
check('请求体是批量流式契约', (() => {
  const body = matchPosts[0] || {};
  return body.resumeId === 77 && body.stream === true && body.locale === 'zh'
    && Array.isArray(body.regions) && body.regions.join(',') === '美国,英国'
    && Array.isArray(body.jobTypes) && body.jobTypes.join(',') === '实习,校招'
    && Array.isArray(body.directions) && body.directions.join(',') === 'SDE,Data'
    && body.sponsorship === 'exclude_no' && body.reportLimit === 8;
})());
check('进度三步都在', (await page.locator('#matchSteps .mpstep').count()) === 3);
check('进度完成后步骤全 done', (await page.locator('#matchSteps .mpstep.done').count()) === 3);
check('结果卡 6 条', (await page.locator('.mcard2').count()) === 6);

const firstCard = page.locator('.mcard2').first();
check('分数是服务端值', (await firstCard.locator('.mcscore b').innerText()) === '88');
check('决策标签用服务端 recommendation_type', (await firstCard.locator('.mclabel').innerText()) === '现在就能投');
check('理由来自服务端', (await firstCard.locator('.mcreason').innerText()).includes('技能和方向都对得上'));
check('evidence 最多 3 条', (await firstCard.locator('.mcev li').count()) === 3, await firstCard.locator('.mcev li').count());
check('key_gaps 最多 3 条', (await firstCard.locator('.mcgap li').count()) === 3, await firstCard.locator('.mcgap li').count());
check('地区/赞助/截止都在', (await firstCard.locator('.mcmeta').innerText()).includes('地区')
  && (await firstCard.locator('.mcmeta').innerText()).includes('明确支持')
  && (await firstCard.locator('.mcmeta').innerText()).includes('截止'));

const blockedCard = page.locator('.mcard2').nth(3);
check('blocked 不显示可投', !(await blockedCard.locator('.mclabel').innerText()).includes('可投'));
check('blocked 显示硬性不符', (await blockedCard.locator('.mclabel').innerText()).includes('硬性条件不符'));
check('blocked 给出原因', (await blockedCard.locator('.mwhy li').count()) >= 1);

const pendingCard = page.locator('.mcard2').nth(2);
check('pending 解释提示可见', (await pendingCard.locator('.mcexp').innerText()).includes('解释生成中'));
const failedCard = page.locator('.mcard2').nth(4);
check('failed 解释可重试', (await failedCard.locator('.mcexp').innerText()).includes('失败')
  && (await failedCard.locator('[data-mretry]').count()) === 1);

// 六维展开
check('六维默认收起', await page.locator('.mcard2').first().locator('.mbrkbody').isHidden());
await firstCard.locator('[data-mbrk]').click();
check('六维展开后有 6 行', (await firstCard.locator('.mbrkrow').count()) === 6);
check('六维用服务端 labels', (await firstCard.locator('.mbl').first().innerText()) === 'ATS 命中度');

// 收藏 / 加队列 / 详情
await firstCard.locator('[data-mfav]').click();
await page.waitForTimeout(300);
check('收藏状态已回写', (await page.locator('.mcard2').first().locator('[data-mfav]').innerText()).includes('已收藏'));
await page.locator('.mcard2').first().locator('[data-mats]').click();
await page.waitForTimeout(200);
check('ATS 队列徽标 +1', (await page.locator('#nbAts').innerText()) === '1');
check('ATS 按钮变已加入', (await page.locator('.mcard2').first().locator('[data-mats]').innerText()).includes('已在 ATS 队列'));
await page.locator('.mcard2').first().locator('[data-mmock]').click();
await page.waitForTimeout(200);
check('Mock 队列徽标 +1', (await page.locator('#nbMock').innerText()) === '1');

await page.locator('.mcard2').first().locator('[data-mopen]').click();
await page.waitForSelector('#jobDlg[aria-busy="false"]', { timeout: 15000 });
check('详情抽屉打开对应岗位', (await page.locator('#jobDlg .jdtitle').innerText()).includes('Senior Backend Engineer'));
await page.keyboard.press('Escape');
await page.waitForTimeout(200);

// 402 积分不足
matchMode = 'credits';
await page.locator('[data-mstart]').first().click();
await page.waitForSelector('.mnotice.bad', { timeout: 10000 });
check('402 显示积分不足', (await page.locator('.mnotice.bad').innerText()).includes('积分不足'));
check('402 给出余额', (await page.locator('.mnotice.bad').innerText()).includes('268'));
check('402 提供去积分入口', (await page.locator('.mnotice.bad [data-go="pts"]').count()) === 1);
check('402 后旧结果保留', (await page.locator('.mcard2').count()) === 6);

// 504 超时：保留已经出来的结果 + 重试入口
matchMode = 'timeout';
await page.locator('[data-mstart]').first().click();
await page.waitForFunction(() => {
  const box = document.querySelector('.mnotice.bad');
  return box && box.textContent.includes('超时');
}, null, { timeout: 10000 });
check('504 提示超时', (await page.locator('.mnotice.bad').innerText()).includes('超时'));
check('504 保留 partial 结果', (await page.locator('.mcard2').count()) === 6);
check('504 提供重试', (await page.locator('.mnotice.bad [data-mretry]').count()) === 1);

// 取消：不残留 loading
matchMode = 'hang';
await page.locator('[data-mstart]').first().click();
await page.waitForSelector('#matchCancel:not([hidden])', { timeout: 10000 });
check('进行中显示取消', await page.locator('#matchCancel').isVisible());
check('进行中开始按钮禁用', await page.locator('#matchStart').isDisabled());
await page.locator('#matchCancel').click();
await page.waitForFunction(() => {
  const cancel = document.getElementById('matchCancel');
  const start = document.getElementById('matchStart');
  return cancel && cancel.hidden && start && !start.disabled && start.textContent.includes('开始匹配');
}, null, { timeout: 10000 });
check('取消后不残留 loading', (await page.locator('#matchProgTxt').innerText()).indexOf('正在') < 0);
check('取消后保留已出结果', (await page.locator('.mcard2').count()) === 6);
check('取消后有提示', (await page.locator('#matchNotice').innerText()).includes('已取消'));

// 9 个视图仍可切换（含新加的 #match），等价于 check-workspace 的烟测
const VIEWS = ['jobs', 'match', 'ats', 'mock', 'pts', 'me', 'resume', 'msg', 'set'];
const seenViews = {};
for (const view of VIEWS) {
  await page.click(`[data-go="${view}"]`);
  await page.waitForTimeout(120);
  seenViews[view] = await page.locator(`#v-${view}`).isVisible();
}
check('9 个视图都能切换', Object.values(seenViews).every(Boolean), seenViews);
await page.click('[data-go="match"]');
await page.waitForTimeout(350);

// 390 无横向溢出
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check('390 无横向溢出', overflow <= 1, overflow);
await page.screenshot({ path: `${out}/ai-match-check-mobile.png`, fullPage: false });

await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/ai-match-check-desktop.png`, fullPage: false });

// 没有已确认画像时只给引导，不给演示数据
resumeState = 'unconfirmed';
await page.reload({ waitUntil: 'load', timeout: 60000 });
await page.waitForSelector('#matchBody .empty', { timeout: 60000 });
check('未确认画像走确认引导', (await page.locator('#matchBody .empty h3').innerText()).includes('画像还没确认'));
check('未确认画像不给结果', (await page.locator('.mcard2').count()) === 0);
check('未确认画像不渲染开始按钮', (await page.locator('#matchStart').count()) === 0);
check('未确认画像引导去简历页', (await page.locator('#matchBody [data-go="resume"]').count()) === 1);

resumeState = 'none';
await page.reload({ waitUntil: 'load', timeout: 60000 });
await page.waitForSelector('#matchBody .empty', { timeout: 60000 });
check('无简历走上传引导', (await page.locator('#matchBody .empty h3').innerText()).includes('先上传一份简历'));
check('无简历引导去上传', (await page.locator('#matchBody [data-go="me"]').count()) === 1);
check('无简历不显示任何分数', (await page.locator('#v-match .mcscore').count()) === 0);

check('控制台 0 error', consoleErrors.length === 0, consoleErrors);

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({
  ok: failed.length === 0,
  checks: checks.length,
  failed,
  consoleErrors,
  matchPosts,
  screenshots: [`${out}/ai-match-check-desktop.png`, `${out}/ai-match-check-mobile.png`],
}, null, 2));

if (hangResolve) hangResolve();
await browser.close();
if (failed.length > 0) process.exitCode = 1;
