/**
 * website → 域名兜底：老数据里有的公司只有 website、没有 domain。
 * 之前官网抓取以 company.domain 为准，这批公司会被整批跳过（12-10 实测
 * Deloitte / Bertelsmann 这类就在里头），所以补一个从 website 推可注册域的入口。
 *
 * 注意：enrichCompany 的异步路径不在这里覆盖——harness 的 check 是同步的，
 * 引入 top-level await 会让 tsx 把模块判成 async module（ERR_REQUIRE_ASYNC_MODULE）。
 * 抓取行为用线上跑批的 attempts 日志核对（site: hit/miss/skipped）。
 */
import { assert, check } from './harness';
import { websiteDomain } from '../../src/lib/company-enrichment';

check('websiteDomain：带路径的 website 取可注册域', () => {
  assert.equal(websiteDomain('https://www.deloitte.com/de/de.html'), 'deloitte.com');
});

check('websiteDomain：子域收敛到可注册域', () => {
  assert.equal(websiteDomain('https://careers.acmerobotics.com/jobs'), 'acmerobotics.com');
});

check('websiteDomain：空值 / 非链接返回 null', () => {
  assert.equal(websiteDomain(null), null);
  assert.equal(websiteDomain(''), null);
  assert.equal(websiteDomain('acmerobotics.com'), null);
  assert.equal(websiteDomain('not a url'), null);
});

check('websiteDomain：多段后缀（co.uk）保留三级', () => {
  assert.equal(websiteDomain('https://www.acme.co.uk/about'), 'acme.co.uk');
});

check('websiteDomain：ATS 域照常返回，是否采信交给 site 层判断', () => {
  // loadSiteProfile 内部用 isAtsHost 拒绝 ATS 域，这里不做二次判断，
  // 保证"推导"和"采信"分开，避免两处规则不一致。
  assert.equal(websiteDomain('https://jobs.lever.co/acme'), 'lever.co');
  assert.equal(websiteDomain('https://acme.myworkdayjobs.com/ext'), 'myworkdayjobs.com');
});
