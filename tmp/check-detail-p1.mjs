import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

// 详情抽屉 P1 + 选岗懒解释回归。
// 不依赖真实 5200 后端：/api/** 全部由本文件 mock。
// 覆盖：
//  - 相似岗位：详情底部渲染 3 条、字段缺失不猜、整块隐藏、点卡片在同一抽屉切换并回到顶部
//  - 异步链接复检：打开详情 1.5s 后 POST verify?dryRun=1 一次；wouldClose/closed 出提示但
//    不关卡、不隐藏投递；同 id 每会话只触发一次；verify 失败静默
//  - 懒解释：pending 卡显示「生成解释」，批量调 /api/ai/match/explain（≤8 id），
//    生成中禁用、成功后理由/证据/缺口局部更新、失败显示重试
//  - 390 无横向溢出、控制台 0 error
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:5300/').replace(/\/?$/, '/');
const out = 'output/workspace';
mkdirSync(out, { recursive: true });

const now = Date.now();
const DAY = 86400000;
const iso = (value) => new Date(value).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cardJob(id, title, company, region, extra = {}) {
  return {
    id,
    title,
    company,
    region,
    direction: 'SDE',
    salary_range: extra.salaryText || '',
    experience_min_years: extra.experienceMin ?? null,
    card_v2: {
      id,
      title,
      company: { name: company, industry: ['Software'], fundingStage: 'Series B' },
      location: { label: region, workModel: 'hybrid' },
      level: 'entry',
      postedAt: iso(now - 2 * 3600e3),
      salary: extra.salary || null,
      skills: [{ name: 'TypeScript' }],
      sponsorship: { kind: 'explicit' },
      detailHref: '/jobs/' + id,
    },
  };
}

const listPayload = {
  jobs: [
    cardJob(101, 'Senior Frontend Engineer', 'Acme Labs', 'Austin, TX', {
      salary: { min: 120000, max: 160000, currency: 'USD', interval: 'year' },
      salaryText: 'USD 120,000 - 160,000',
      experienceMin: 5,
    }),
    cardJob(102, 'Backend Engineer', 'Northwind', 'Toronto, ON'),
  ],
  pagination: { offset: 0, limit: 100, returned: 2, total: 2, has_more: false },
};

function detailJob(id, title, company, region, extra = {}) {
  return {
    id,
    title,
    company,
    region,
    direction: 'SDE',
    description: extra.description ?? ('A role at ' + company + '.\n\nShip things every week.'),
    requirements: '3+ years building production web applications.',
    requirements_structured: null,
    salary_range: extra.salary_range ?? '',
    valid_through: iso(now + 5 * DAY),
    sponsorship: 'yes',
    posted_at: iso(now - 2 * 3600e3),
    experience_text: '',
    experience_min_years: null,
    experience_max_years: null,
    employment_type: 'Full time',
    workplace_type: 'hybrid',
    company_profile: null,
    salary_benchmark: null,
    field_evidence: null,
  };
}

// 相似岗位：与列表同一套 card_v2 字段 + reason。第一条完整，第二条缺薪资，第三条缺地点。
const similarPayload = {
  jobId: 101,
  count: 3,
  jobs: [
    {
      id: '201',
      title: 'Machine Learning Engineer',
      company: { name: 'Acme Labs', industry: ['Software'] },
      location: { label: 'Austin, TX', workModel: 'hybrid' },
      level: 'entry',
      salary: { min: 150000, max: 190000, currency: 'USD', interval: 'year' },
      postedAt: iso(now - 3 * 3600e3),
      skills: [{ name: 'Python' }, { name: 'PyTorch' }, { name: 'MLOps' }],
      sponsorship: { kind: 'explicit' },
      detailHref: '/jobs/201',
      reason: 'like_direction',
    },
    {
      id: '202',
      title: 'Backend Engineer',
      company: { name: 'Northwind' },
      location: { label: 'Toronto, ON', workModel: 'remote' },
      level: 'mid',
      salary: null,
      postedAt: null,
      skills: [],
      sponsorship: { kind: 'unknown' },
      detailHref: '/jobs/202',
      reason: 'like_region',
    },
    {
      id: '203',
      title: 'Platform Engineer',
      company: { name: 'Globex' },
      location: { label: null, workModel: null },
      level: null,
      salary: null,
      postedAt: null,
      skills: [],
      sponsorship: { kind: 'unknown' },
      detailHref: '/jobs/203',
      reason: 'same_company',
    },
  ],
};

const EST = { eligible: { status: 'eligible', reasons: [] }, field_quality: {} };

const MATCHES = [
  {
    job_id: 9001, job_title: 'Senior Backend Engineer', company: 'Acme Labs', match_score: 88,
    score_breakdown: { ats: 80, keywords: 82, experience: 84, evidence: 70, region: 90, profile_fit: 86 },
    match_reason: '技能和方向都对得上。', evidence: ['简历里 3 个 TypeScript 项目'],
    key_gaps: ['缺少高并发经验'], suggestions: '补一段线上服务经历。',
    recommendation_type: 'apply_now', confidence: 82, eligibility: EST.eligible, field_quality: EST.field_quality,
    explain_status: 'ready', score_version: 'weights-1.0.0', role_fit: 'direct',
    resume_profile_version: 3, region: 'Austin, TX', sponsorship: 'yes', salary_range: '',
    valid_through: iso(now + 5 * DAY), analysis_source: 'model',
  },
  {
    job_id: 9002, job_title: 'Data Engineer', company: 'Northwind', match_score: 74,
    score_breakdown: { ats: 70, keywords: 72, experience: 70, evidence: 60, region: 80, profile_fit: 75 },
    match_reason: '', evidence: [], key_gaps: [], suggestions: '',
    recommendation_type: 'improve_then_apply', confidence: 62, eligibility: EST.eligible,
    field_quality: { salary: 'missing' }, explain_status: 'pending', score_version: 'weights-1.0.0',
    role_fit: 'related', resume_profile_version: 3, region: 'Toronto, ON', sponsorship: 'unknown',
    salary_range: '', valid_through: iso(now + 9 * DAY), analysis_source: 'features',
  },
  {
    job_id: 9003, job_title: 'Platform Engineer', company: 'Globex', match_score: 61,
    score_breakdown: { ats: 60, keywords: 62, experience: 58, evidence: 55, region: 70, profile_fit: 65 },
    match_reason: '基础设施经历偏少，先补齐再看。', evidence: ['有云平台经验'],
    key_gaps: ['没有 Kubernetes 生产经验'], suggestions: '补一段平台工程经历。',
    recommendation_type: 'low_priority', confidence: 55, eligibility: EST.eligible,
    field_quality: {}, explain_status: 'pending', score_version: 'weights-1.0.0',
    role_fit: 'related', resume_profile_version: 3, region: 'Remote', sponsorship: 'no',
    salary_range: '', valid_through: iso(now + 20 * DAY), analysis_source: 'features',
  },
];

const DONE_PAYLOAD = {
  matches: MATCHES,
  resume_profile_version: 3,
  candidate_count: 12,
  excluded_candidate_count: 1,
  explained_count: 1,
  pending_explain_count: 2,
  failed_explain_count: 0,
  cached: false,
  partial: false,
  batch_count: 1,
};

const OK_STREAM = [
  { type: 'stage', stage: 'retrieval', current: 0, total: 0 },
  { type: 'stage', stage: 'ranking', current: 0, total: 0 },
  { type: 'ranked', matches: MATCHES },
  { type: 'stage', stage: 'explaining', current: 0, total: 2 },
  { type: 'done', payload: DONE_PAYLOAD },
].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

const EXPLAIN_PAYLOAD = {
  explanations: [
    {
      job_id: 9002, match_reason: '补充解释：数据管道经验对得上。',
      evidence: ['新证据：SQL 项目', '新证据：ETL 项目'], key_gaps: ['新缺口：流处理'],
      suggestions: '补一段流处理经验。', explain_status: 'ready',
    },
    {
      job_id: 9003, match_reason: '补充解释：平台方向相关。',
      evidence: ['新证据：云平台'], key_gaps: ['新缺口：K8s'],
      suggestions: '多写 Kubernetes。', explain_status: 'ready',
    },
  ],
  explanation_count: 2,
  pending_count: 0,
  failed_count: 0,
};

const resumePayload = {
  resumes: [{
    id: 77,
    file_name: 'Resume.pdf',
    is_primary: true,
    processing_status: 'ready',
    segmentation_confirmed: true,
    updated_at: iso(now - DAY),
    user_info: { name: 'Test User', email: 'test@example.com' },
    profile: { education: [], experience: [], intention: {} },
    segmentation: {},
  }],
};

const verifyCalls = [];
let explainMode = 'ok';
let explainPosts = [];
let matchPosts = [];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
const pageErrors = [];
page.on('console', (message) => {
  if (message.type() !== 'error') return;
  const text = message.text();
  // 断网 / 410 / 500 是本次故意构造的失败响应，浏览器会记「资源加载失败」；
  // 只排除这一类预期网络错误，其它任何 console error 都算失败。
  if (/Failed to load resource/.test(text) || /net::ERR_/.test(text)) return;
  consoleErrors.push(text);
});
page.on('pageerror', (error) => pageErrors.push(error.message));

await page.route('**/api/**', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.pathname;
  const json = (status, body) =>
    route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(body) });

  if (path === '/api/jobs') return json(200, listPayload);
  if (path === '/api/favorites') {
    if (request.method() === 'GET') return json(200, { favorites: [] });
    return json(200, { success: true });
  }
  if (path === '/api/account/profile') return json(200, { data: { name: 'Test User' } });
  if (path === '/api/credits') return json(200, { data: { balance: 100 } });
  if (path === '/api/resume') return json(200, resumePayload);
  if (path === '/api/ai/match' && request.method() === 'GET') {
    return json(200, { match: null, resume_profile_version: 3 });
  }
  if (path === '/api/ai/match' && request.method() === 'POST') {
    matchPosts.push(JSON.parse(request.postData() || '{}'));
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
      body: OK_STREAM,
    });
  }
  if (path === '/api/ai/match/explain' && request.method() === 'POST') {
    explainPosts.push(JSON.parse(request.postData() || '{}'));
    if (explainMode === 'fail') {
      await sleep(500);
      return json(500, { error: '解释生成失败' });
    }
    if (explainMode === 'slow') {
      await sleep(500);
      return json(200, EXPLAIN_PAYLOAD);
    }
    return json(200, EXPLAIN_PAYLOAD);
  }

  const verify = path.match(/^\/api\/jobs\/(\d+)\/verify$/);
  if (verify) {
    const id = Number(verify[1]);
    verifyCalls.push({ id, dryRun: url.searchParams.get('dryRun'), method: request.method() });
    if (id === 101) return json(200, { verify: { availability: 'unknown', wouldClose: true, closed: false, jobClosed: false, dryRun: true } });
    if (id === 201) return json(200, { verify: { availability: 'closed', closed: true, jobClosed: true, dryRun: true } });
    return json(500, { error: '链接检查失败' });
  }

  const similar = path.match(/^\/api\/jobs\/(\d+)\/similar$/);
  if (similar) {
    const id = Number(similar[1]);
    if (id === 101) return json(200, similarPayload);
    if (id === 201) return json(200, { jobId: 201, count: 0, jobs: [] });
    return json(200, { jobId: id, count: 0, jobs: [] });
  }

  const detail = path.match(/^\/api\/jobs\/(\d+)$/);
  if (detail) {
    const id = Number(detail[1]);
    if (id === 101) return json(200, { job: detailJob(101, 'Senior Frontend Engineer', 'Acme Labs', 'Austin, TX', { salary_range: 'USD 120,000 - 160,000' }) });
    if (id === 102) return json(200, { job: detailJob(102, 'Backend Engineer', 'Northwind', 'Toronto, ON') });
    if (id === 201) return json(200, { job: detailJob(201, 'Machine Learning Engineer', 'Acme Labs', 'Austin, TX', { salary_range: 'USD 150,000 - 190,000' }) });
    if (id === 202) return json(200, { job: detailJob(202, 'Backend Engineer', 'Northwind', 'Toronto, ON') });
    if (id === 203) return json(200, { job: detailJob(203, 'Platform Engineer', 'Globex', 'Remote') });
  }
  return json(404, { error: 'not mocked: ' + path });
});

const checks = [];
function check(name, condition, extra) {
  checks.push({ name, ok: Boolean(condition), ...(extra === undefined ? {} : { extra }) });
}
async function openCard(id) {
  await page.locator(`.job[data-open="${id}"] .jt`).click();
}

await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
await page.waitForSelector('#v-jobs .job', { timeout: 60000 });
await page.waitForFunction(() => {
  const boot = document.getElementById('lxr-boot');
  return !boot || boot.hidden || getComputedStyle(boot).display === 'none';
}, { timeout: 60000 });

// ---------------------------------------------------------------- 1) 相似岗位渲染
await openCard(101);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
await page.waitForSelector('#jdSimilar:not([hidden])', { timeout: 10000 });
const simTitles = await page.locator('#jdSimilar .jdsimTitle').allInnerTexts();
check('相似岗位渲染 3 条', simTitles.length === 3, simTitles);
check('相似岗位标题来自接口', simTitles[0] === 'Machine Learning Engineer' && simTitles[1] === 'Backend Engineer', simTitles);
check('相似岗位带 reason 标签', (await page.locator('#jdSimilar .jdsimWhy').allInnerTexts()).includes('同方向'));
check('相似岗位复用薪资字段', (await page.locator('#jdSimilar .jdsimPay').first().innerText()).includes('USD 150K–190K'));
check('缺薪资不猜', (await page.locator('#jdSimilar .jdsim').nth(1).locator('.jdsimPay').count()) === 0);
check('缺地点只显示公司', (await page.locator('#jdSimilar .jdsim').nth(2).locator('.jdsimSub').innerText()).trim() === 'Globex');
check('相似卡是按钮（键盘可达）', (await page.locator('#jdSimilar button.jdsim').count()) === 3);
await page.waitForTimeout(400); // 等抽屉 0.3s 入场动画结束，截图才是稳定态
await page.screenshot({ path: `${out}/detail-p1-desktop.png` });

// ---------------------------------------------------------------- 2) 异步 verify + 失效提示
await page.waitForTimeout(1900);
const verify101 = verifyCalls.filter((call) => call.id === 101);
check('打开详情只触发一次 verify', verify101.length === 1, verifyCalls);
check('verify 走 dryRun 且是 POST', verify101[0] && verify101[0].dryRun === '1' && verify101[0].method === 'POST', verify101[0]);
check('wouldClose 显示「链接可能失效」', (await page.locator('#jdLinkWarn').count()) === 1
  && (await page.locator('#jdLinkWarn').innerText()).includes('链接可能失效'));
check('失效提示在详情顶部', await page.evaluate(() => {
  const body = document.getElementById('jobDlgBody');
  return Boolean(body && body.firstElementChild && body.firstElementChild.id === 'jdLinkWarn');
}));
check('提示不关闭抽屉', (await page.locator('#jobMask.on').count()) === 1);
check('提示不隐藏投递', (await page.locator('#jobDlg [data-jdapply]').count()) === 1);
check('详情主体仍在', (await page.locator('#jobDlg .jdtitle').innerText()) === 'Senior Frontend Engineer');

// ---------------------------------------------------------------- 3) 相似卡切换 + 滚动重置
const scrollBefore = await page.evaluate(() => {
  const box = document.querySelector('#jobDlg .jdscroll');
  box.scrollTop = box.scrollHeight;
  return box.scrollTop;
});
check('切换前抽屉已滚到底', scrollBefore > 0, scrollBefore);
await page.locator('#jdSimilar .jdsim[data-jdsim="201"]').click();
await page.waitForFunction(() => {
  const title = document.querySelector('#jobDlg .jdtitle');
  return title && title.textContent === 'Machine Learning Engineer';
}, null, { timeout: 20000 });
check('同抽屉切换到相似岗位', (await page.locator('#jobMask.on').count()) === 1
  && (await page.locator('#jobDlg .jdtitle').innerText()) === 'Machine Learning Engineer');
check('切换后滚动回到顶部', (await page.evaluate(() => document.querySelector('#jobDlg .jdscroll').scrollTop)) === 0);
check('切换后旧失效提示不残留', (await page.locator('#jdLinkWarn').count()) === 0);
await page.waitForSelector('#jdLinkWarn', { timeout: 6000 });
check('新岗位 closed 也提示失效', (await page.locator('#jdLinkWarn').innerText()).includes('链接可能失效'));
check('切换后投递入口仍在', (await page.locator('#jobDlg [data-jdapply]').count()) === 1);

// ---------------------------------------------------------------- 4) 每会话同 id 只 verify 一次
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
await openCard(101);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
await page.waitForTimeout(1800);
check('重开同 id 不再 verify', verifyCalls.filter((call) => call.id === 101).length === 1, verifyCalls);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// ---------------------------------------------------------------- 5) verify 失败静默
await openCard(102);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
await page.waitForTimeout(1800);
check('verify 失败不影响详情主体', (await page.locator('#jobDlg .jdtitle').innerText()) === 'Backend Engineer');
check('verify 失败不弹失效提示', (await page.locator('#jdLinkWarn').count()) === 0);
check('verify 失败后仍能投递', (await page.locator('#jobDlg [data-jdapply]').count()) === 1);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// ---------------------------------------------------------------- 6) 选岗懒解释
await page.click('[data-go="match"]');
await page.waitForSelector('#v-match.on', { timeout: 10000 });
await page.click('[data-mstart]');
await page.waitForSelector('.mcard2', { timeout: 15000 });
check('选岗结果 3 条', (await page.locator('.mcard2').count()) === 3);

const pendingCards = page.locator('.mcard2').filter({ has: page.locator('[data-mexplain]') });
check('pending 卡显示「生成解释」', (await pendingCards.count()) === 2
  && (await pendingCards.first().locator('[data-mexplain]').innerText()).includes('生成解释'));
check('pending 不显示空理由', (await page.locator('.mcard2').nth(1).locator('.mcreason').innerText()).includes('解释还在生成中'));
check('pending 提示保留', (await pendingCards.first().locator('.mcexp').innerText()).includes('解释生成中'));

// 失败一次：生成中禁用按钮 → 失败给重试
explainMode = 'fail';
await pendingCards.first().locator('[data-mexplain]').click();
await page.waitForTimeout(120);
check('生成中按钮禁用', await page.locator('.mcard2 [data-mexplain]').first().isDisabled());
check('生成中按钮文案', (await page.locator('.mcard2 [data-mexplain]').first().innerText()).includes('生成中'));
await page.waitForSelector('.mcard2 .mcexp.bad', { timeout: 10000 });
check('失败显示重试', (await page.locator('.mcard2 [data-mexplain]').count()) >= 1
  && (await page.locator('.mcard2 [data-mexplain]').first().innerText()).includes('重试'));

// 成功一次：等价于点「重试」，理由/证据/缺口局部更新
explainMode = 'ok';
await page.locator('.mcard2 [data-mexplain]').first().click();
await page.waitForFunction(() => {
  const texts = Array.from(document.querySelectorAll('.mcard2 .mcreason')).map((el) => el.textContent);
  return texts.some((text) => text.includes('补充解释：数据管道经验对得上'));
}, null, { timeout: 10000 });
const updatedCard = page.locator('.mcard2').nth(1);
check('解释写入理由', (await updatedCard.locator('.mcreason').innerText()).includes('补充解释：数据管道经验对得上'));
check('解释写入证据', (await updatedCard.locator('.mcev li').allInnerTexts()).includes('新证据：SQL 项目'));
check('解释写入缺口', (await updatedCard.locator('.mcgap li').allInnerTexts()).includes('新缺口：流处理'));
check('解释完成后没有 pending 按钮', (await page.locator('[data-mexplain]').count()) === 0);
check('解释请求是批量 ≤8 + 带 resumeId', (() => {
  const body = explainPosts[explainPosts.length - 1] || {};
  return body.resumeId === 77 && Array.isArray(body.jobIds)
    && body.jobIds.length === 2 && body.jobIds.includes(9002) && body.jobIds.includes(9003)
    && body.locale === 'zh';
})(), explainPosts[explainPosts.length - 1]);

// ---------------------------------------------------------------- 7) 390 无横向溢出
await page.click('[data-go="jobs"]');
await page.waitForTimeout(200);
await page.setViewportSize({ width: 390, height: 844 });
await openCard(101);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
await page.waitForSelector('#jdSimilar:not([hidden])', { timeout: 10000 });
await page.waitForTimeout(350);
const mobile = await page.evaluate(() => ({
  win: window.innerWidth,
  docWidth: document.documentElement.scrollWidth,
  bodyWidth: document.body.scrollWidth,
  simCols: getComputedStyle(document.querySelector('.jdsimlist')).gridTemplateColumns.split(' ').length,
}));
check('390 无横向溢出', mobile.docWidth <= mobile.win + 1 && mobile.bodyWidth <= mobile.win + 1, mobile);
check('390 相似卡单列', mobile.simCols === 1, mobile.simCols);
await page.screenshot({ path: `${out}/detail-p1-mobile.png` });

await page.keyboard.press('Escape');
await page.waitForTimeout(150);

check('控制台 0 error', consoleErrors.length === 0, consoleErrors);
check('无未捕获页面错误', pageErrors.length === 0, pageErrors);

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({
  ok: failed.length === 0,
  checks: checks.length,
  failed,
  consoleErrors,
  pageErrors,
  verifyCalls,
  explainPosts,
  screenshots: [`${out}/detail-p1-desktop.png`, `${out}/detail-p1-mobile.png`],
}, null, 2));

await browser.close();
if (failed.length > 0) process.exitCode = 1;
