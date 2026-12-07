-- 0179: 从岗位表回填公司名（幂等，可重复执行）
--
-- 公司的业务键是岗位里的原始公司名。这一步只做"把出现过的名字收进来"，
-- 不做任何补全；补全（域名/logo/档案）由脚本分批写。
--
-- 12-04 实测：全表 5,228 个去重公司名，同名不同大小写的冲突为 0，
-- 因此唯一索引建在 lower(btrim(name)) 上不会撞车。

begin;

insert into public.companies (name)
select company
from (
  select distinct on (lower(btrim(company))) btrim(company) as company
  from public.jobs_v3
  where is_active
    and display_status in ('listed', 'enriched')
    and btrim(company) <> ''
  order by lower(btrim(company)), btrim(company)
) t
on conflict do nothing;

commit;
