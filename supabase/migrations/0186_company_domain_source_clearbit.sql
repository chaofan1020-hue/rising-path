-- 0186: 域名来源新增 clearbit（第三方公司库按名字给出的候选域名）
--
-- 为什么：curl/ATS/名称变体三条路都试过之后，长尾里仍有一批公司拿不到官网。
-- Clearbit 的公开 suggest 接口按公司名返回官网域名，一次查询就能给出候选，
-- 比逐条试 {slug}.com 快一个数量级。但它只是候选：同名不同公司极常见
-- （Wayve → wayve.es、iFood → ifood.tv、Vast → vast.gg），所以入库前仍要过
-- 两道核验——页面标题命中公司名 + 官网首页的招聘链接指向我们库里同一个 board。
-- 把这类标成 clearbit，事后能一眼看出"这条不是自己试出来的"。
--
-- 安全边界不变：宁缺毋滥，没通过核验的一律不进 companies.domain。

begin;

alter table public.companies drop constraint if exists companies_domain_source_check;
alter table public.companies add constraint companies_domain_source_check
  check (domain_source in ('apply_url', 'ats_path', 'name_probe', 'curated', 'manual', 'clearbit'));

commit;
