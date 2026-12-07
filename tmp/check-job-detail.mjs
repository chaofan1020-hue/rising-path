import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

// 岗位详情抽屉 P0 回归：不依赖真实 5200 后端，所有 /api/** 都由本文件 mock。
// 覆盖：打开/六层信息、薪资与截止兜底、410 已下架、断网重试、骨架节流、
// 收藏/ATS/Mock 不误触详情、Escape/遮罩关闭、焦点回位、390 无横向溢出、控制台 0 error。
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:5300/').replace(/\/?$/, '/');
const out = 'output/workspace';
mkdirSync(out, { recursive: true });

const now = Date.now();
const DAY = 86400000;
const iso = (value) => new Date(value).toISOString();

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
    cardJob(103, 'Closed Role', 'Ghost Co', 'Remote'),
    cardJob(104, 'Retry Role', 'Flaky Systems', 'Boston, MA'),
  ],
  pagination: { offset: 0, limit: 100, returned: 4, total: 4, has_more: false },
};

function detailPayload(job, linkCheck) {
  return { job, linkCheck: linkCheck || { status: 200, checkedAt: iso(now), stale: false } };
}

const detail101 = detailPayload({
  id: 101,
  title: 'Senior Frontend Engineer',
  company: 'Acme Labs',
  region: 'Austin, TX',
  direction: 'SDE',
  description: 'Build and maintain the design system for our web apps.\n\nShip accessible components every week.',
  requirements: '5+ years building production web applications.',
  requirements_structured: {
    facets: { skills: ['typescript', 'react'] },
    sections: {
      requirements: ['5+ years with TypeScript', 'Deep React knowledge'],
      responsibilities: ['Own the design system roadmap'],
    },
  },
  salary_range: 'USD 120,000 - 160,000',
  valid_through: iso(now + 5 * DAY),
  sponsorship: 'yes',
  posted_at: iso(now - 2 * 3600e3),
  experience_text: '5+ years',
  experience_min_years: 5,
  experience_max_years: null,
  employment_type: 'Full time',
  workplace_type: 'hybrid',
  logo_url: '',
  logo_fallback_url: '',
  company_profile: {
    name: 'Acme Labs',
    profile_status: 'ok',
    description: 'A design-led product studio building developer tools.',
    industry: 'Software',
    size_band: '201-500',
    hq_country: 'United States',
  },
  salary_benchmark: null,
  field_evidence: { fields: { sponsorship: { source: 'official_description', status: 'verified' } } },
});

const detail102 = detailPayload({
  id: 102,
  title: 'Backend Engineer',
  company: 'Northwind',
  region: 'Toronto, ON',
  direction: 'SDE',
  description: '',
  requirements: '',
  requirements_structured: null,
  salary_range: '',
  valid_through: null,
  sponsorship: 'unknown',
  posted_at: null,
  employment_type: '',
  workplace_type: '',
  company_profile: null,
  salary_benchmark: { sampleSize: 4812, currency: 'USD', p50: 136800, scope: 'any-country' },
  field_evidence: null,
});

const detail104 = detailPayload({
  id: 104,
  title: 'Retry Role',
  company: 'Flaky Systems',
  region: 'Boston, MA',
  direction: 'SDE',
  description: 'A job that only loads on the second try.',
  requirements: '',
  requirements_structured: null,
  salary_range: '',
  valid_through: null,
  sponsorship: 'unknown',
  posted_at: iso(now - DAY),
  company_profile: null,
  salary_benchmark: null,
  field_evidence: null,
});

const resumePayload = {
  resumes: [
    {
      id: 77,
      file_name: 'Resume.pdf',
      is_primary: true,
      processing_status: 'ready',
      segmentation_confirmed: true,
      updated_at: iso(now - DAY),
      user_info: { name: 'Test User', email: 'test@example.com' },
      profile: { education: [], experience: [], intention: {} },
      segmentation: {},
    },
  ],
};

const matchPayload = {
  match: {
    match_score: 73,
    match_reason: '你的简历与岗位要求的 TypeScript 经验重合度较高。',
    recommendation_type: 'apply_now',
    resume_profile_version: 4,
  },
  resume_profile_version: 4,
};

let detail101Hits = 0;
let detail104Hits = 0;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
const pageErrors = [];
page.on('console', (message) => {
  if (message.type() !== 'error') return;
  const text = message.text();
  // 断网与 410 是本次用例故意制造的网络事件，浏览器会把它们记到 console；
  // 这里只排除这两类「预期网络错误」，其它任何 error 都算失败。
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
  if (path === '/api/ai/match') return json(200, matchPayload);

  const detail = path.match(/^\/api\/jobs\/(\d+)$/);
  if (detail) {
    const id = Number(detail[1]);
    if (id === 101) {
      detail101Hits += 1;
      if (detail101Hits === 1) await new Promise((resolve) => setTimeout(resolve, 900));
      return json(200, detail101);
    }
    if (id === 102) return json(200, detail102);
    if (id === 103) return json(410, { error: '该岗位已下架或官网链接已失效', stale: true });
    if (id === 104) {
      detail104Hits += 1;
      if (detail104Hits === 1) return route.abort('failed');
      return json(200, detail104);
    }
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

// 1) 骨架：≥600ms 才出现，响应快就不闪
await openCard(101);
await page.waitForTimeout(250);
check('骨架不在 600ms 前出现', (await page.locator('#jobDlg .jdsk').count()) === 0);
check('抽屉打开且 aria-modal', await page.locator('#jobMask.on #jobDlg[aria-modal="true"]').count() === 1);
await page.waitForTimeout(450);
check('慢请求 700ms 时显示骨架', (await page.locator('#jobDlg .jdsk').count()) === 1);
check('打开时锁住 body 滚动', (await page.evaluate(() => document.body.style.overflow)) === 'hidden');
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });

const title = await page.locator('#jobDlg .jdtitle').innerText();
const sub = await page.locator('#jobDlg .jdsub').innerText();
const dialogText = await page.locator('#jobDlg').innerText();
check('标题来自详情接口', title === 'Senior Frontend Engineer', title);
check('公司/地点来自详情接口', /Acme Labs/.test(sub) && /Austin, TX/.test(sub), sub);
check('薪资与 fixture 一致', dialogText.includes('USD 120,000 - 160,000'));
check('截止 ≤7 天红色提示', /仅剩 5 天/.test(dialogText) && (await page.locator('#jobDlg .jdfact.bad').count()) >= 1);
check('JD 正文来自 description', dialogText.includes('Build and maintain the design system'));
check('结构化要求来自 requirements_structured', dialogText.includes('5+ years with TypeScript'));
check('公司块来自 company_profile', dialogText.includes('A design-led product studio building developer tools.'));
check('匹配分来自 /api/ai/match', dialogText.includes('73') && dialogText.includes('服务端匹配分'));
check('相似岗位占位块不存在', !dialogText.includes('相似岗位'));
check('操作按钮高度 ≥40px', await page.evaluate(() => {
  const buttons = Array.from(document.querySelectorAll('#jobDlg .jdbtn'));
  return buttons.length >= 4 && buttons.every((button) => button.getBoundingClientRect().height >= 40);
}));
await page.screenshot({ path: `${out}/job-detail-check-desktop.png` });

// 2) Escape 关闭 + 焦点回到触发卡片
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
check('Escape 关闭抽屉', (await page.locator('#jobMask.on').count()) === 0);
check('关闭后恢复 body 滚动', (await page.evaluate(() => document.body.style.overflow)) === '');
check('焦点回到触发卡片', await page.evaluate(() => {
  const active = document.activeElement;
  return Boolean(active && active.closest && active.closest('.job[data-open="101"]'));
}));

// 键盘可达：焦点已在卡片上，Enter 也应打开详情
await page.keyboard.press('Enter');
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
check('卡片 Enter 打开详情', (await page.locator('#jobMask.on').count()) === 1);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// 3) 遮罩点击关闭
await openCard(101);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
await page.mouse.click(20, 420);
await page.waitForTimeout(200);
check('点击遮罩关闭抽屉', (await page.locator('#jobMask.on').count()) === 0);

// 4) 卡片上的收藏 / ATS / Mock 不误开详情
await page.locator('.job[data-open="101"] [data-save]').click();
await page.waitForTimeout(250);
check('点收藏不打开详情', (await page.locator('#jobMask.on').count()) === 0);
const savedNow = await page.evaluate(() => document.querySelector('[data-open="101"] .ico').classList.contains('on'));
check('收藏状态落到卡片', savedNow);

await page.locator('.job[data-open="101"] [data-ats]').click();
await page.waitForTimeout(200);
check('点 ATS 打开的是确认弹窗，不是详情', (await page.locator('#askMask.on').count()) === 1 && (await page.locator('#jobMask.on').count()) === 0);
await page.locator('#askClose').click();
await page.waitForTimeout(150);
await page.locator('.job[data-open="101"] [data-mock]').click();
await page.waitForTimeout(200);
check('点 Mock 打开的是确认弹窗，不是详情', (await page.locator('#askMask.on').count()) === 1 && (await page.locator('#jobMask.on').count()) === 0);
await page.locator('#askClose').click();
await page.waitForTimeout(150);

// 5) 无薪资 / 无截止 / 无正文的兜底
await openCard(102);
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
const dialog102 = await page.locator('#jobDlg').innerText();
check('无薪资显示「未公开」', dialog102.includes('未公开'), dialog102.slice(0, 200));
check('无截止显示「未标注截止」', dialog102.includes('未标注截止'));
check('无薪资时展示参考值并注明', dialog102.includes('同职能参考 $136,800（样本 4,812）') && dialog102.includes('仅供参考'));
check('无正文展示空态而不是假 JD', dialog102.includes('官网未提供正文'));
check('无 company_profile 时隐藏公司块', !dialog102.includes('公司信息'));
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// 6) 410 已下架：提示已下架且没有投递按钮
await openCard(103);
await page.waitForSelector('#jobDlg .jderr', { timeout: 20000 });
const errText = await page.locator('#jobDlg .jderr').innerText();
check('410 显示已下架', /已下架/.test(errText), errText);
check('410 没有投递按钮', (await page.locator('#jobDlg [data-jdapply]').count()) === 0);
check('410 不显示重试', (await page.locator('#jobDlg [data-jdretry]').count()) === 0);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// 7) 断网错误块 + 重试成功
await openCard(104);
await page.waitForSelector('#jobDlg .jderr', { timeout: 20000 });
check('断网显示错误块', /岗位暂时打不开/.test(await page.locator('#jobDlg .jderr').innerText()));
await page.locator('#jobDlg [data-jdretry]').click();
await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
check('重试后详情加载成功', (await page.locator('#jobDlg .jdtitle').innerText()) === 'Retry Role');
check('重试确实重新请求了接口', detail104Hits === 2, detail104Hits);
await page.keyboard.press('Escape');
await page.waitForTimeout(150);

// 8) 390 / 360 全屏 sheet，无横向溢出（等 300ms 入场动画结束后再量）
for (const width of [390, 360]) {
  await page.setViewportSize({ width, height: 844 });
  await openCard(101);
  await page.waitForSelector('#jobDlg .jdfacts-detail', { timeout: 20000 });
  await page.waitForTimeout(400);
  const mobile = await page.evaluate(() => ({
    win: window.innerWidth,
    docWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    dlgWidth: document.getElementById('jobDlg').getBoundingClientRect().width,
    dlgBg: getComputedStyle(document.getElementById('jobDlg')).backgroundColor,
    buttonHeights: Array.from(document.querySelectorAll('#jobDlg .jdbtn')).map((button) => Math.round(button.getBoundingClientRect().height)),
  }));
  check(`${width} 无横向溢出`, mobile.docWidth <= mobile.win + 1 && mobile.bodyWidth <= mobile.win + 1, mobile);
  check(`${width} 抽屉全屏（占满视口）`, Math.abs(mobile.dlgWidth - mobile.win) <= 1, mobile.dlgWidth);
  check(`${width} 抽屉有不透明底色`, mobile.dlgBg !== 'rgba(0, 0, 0, 0)' && mobile.dlgBg !== 'transparent', mobile.dlgBg);
  check(`${width} 操作按钮 ≥40px`, mobile.buttonHeights.length >= 4 && mobile.buttonHeights.every((height) => height >= 40), mobile.buttonHeights);
  if (width === 390) await page.screenshot({ path: `${out}/job-detail-check-mobile.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

check('控制台 0 error', consoleErrors.length === 0, consoleErrors);
check('无未捕获页面错误', pageErrors.length === 0, pageErrors);

const failed = checks.filter((item) => !item.ok);
console.log(JSON.stringify({
  ok: failed.length === 0,
  checks: checks.length,
  failed,
  consoleErrors,
  pageErrors,
  detail101Hits,
  detail104Hits,
  screenshots: [`${out}/job-detail-check-desktop.png`, `${out}/job-detail-check-mobile.png`],
}, null, 2));

await browser.close();
if (failed.length > 0) process.exitCode = 1;
