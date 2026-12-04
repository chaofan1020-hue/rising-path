-- 0180: 域名来源新增 name_probe（官网候选从公司名推导，但仍需 HTTP 校验）
--
-- 为什么：B3 只有 apply_url / ats_path / curated / manual 四档。扩量时大量公司
-- 既没有可用的 apply_url（岗位链接全是 ATS），ATS 路径里也取不出能校验通过的
-- slug，只能从公司名生成候选域名，再逐条过标题校验。把这类混进 ats_path 会让
-- "这条域名是怎么来的"说不清，单独给一档。
--
-- 安全边界不变：name_probe 必须过 looksLikeCompany + 停放站识别，宁可漏不可错。

begin;

alter table public.companies drop constraint if exists companies_domain_source_check;
alter table public.companies add constraint companies_domain_source_check
  check (domain_source in ('apply_url', 'ats_path', 'name_probe', 'curated', 'manual'));

commit;
