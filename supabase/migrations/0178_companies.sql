-- 0178: 公司主数据表（D1 已定，2026-12-04）
--
-- 为什么建新表：company_config 是 0 行空表，company_logos 只有 42 行且只有
-- logo_url 一列；岗位侧的"公司"目前只是一段字符串，没有实体。补全公司层
-- （logo / 行业 / 规模 / 总部 / 简介）必须先有实体表。
--
-- 设计要点：
--   * 以岗位里的原始公司名为业务键，唯一索引建在 lower(btrim(name)) 上，
--     因为 12-04 实测全表"同名不同大小写"的冲突是 0，说明这个归一化够用。
--   * 所有补全字段都带状态列（logo_status / profile_status），抓不到就是
--     抓不到，不用空字符串冒充"有数据"。
--   * 每条补全数据都保留来源 URL（logo_source_url / profile_source_url），
--     对应 AGENTS.md 的"禁止用模型猜测没有官方证据的字段"。
--   * 岗位表不加 company_id：先用名字 join，避免 64 万行的回填与视图重建；
--     等展示层稳定后再评估是否物化。

begin;

create table if not exists public.companies (
  id                 bigserial primary key,
  name               text not null,
  display_name       text,
  domain             text,
  domain_source      text check (domain_source in ('apply_url', 'ats_path', 'curated', 'manual')),
  website            text,
  logo_url           text,
  logo_source_url    text,
  logo_status        text not null default 'pending'
                     check (logo_status in ('pending', 'ok', 'missing', 'error')),
  logo_attempted_at  timestamptz,
  industry           text,
  size_band          text,
  hq_country         text,
  description        text,
  profile_source_url text,
  profile_status     text not null default 'pending'
                     check (profile_status in ('pending', 'ok', 'review', 'missing')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create unique index if not exists companies_name_lower_key
  on public.companies (lower(btrim(name)));

-- 展示层按"最新更新"取图时用得到
create index if not exists companies_logo_status_idx
  on public.companies (logo_status)
  where logo_status <> 'ok';

alter table public.companies enable row level security;

drop policy if exists companies_public_read on public.companies;
create policy companies_public_read on public.companies for select using (true);

-- Supabase 的 default privileges 会给新表自动 grant ALL 给 anon/authenticated，
-- 显式 grant select 并不会收回写权限；这里必须 revoke 再 grant，避免依赖 RLS 兜底。
revoke all on public.companies from anon, authenticated;
grant select on public.companies to anon, authenticated;
grant all on public.companies to service_role;
grant usage, select on sequence public.companies_id_seq to service_role;
revoke all on sequence public.companies_id_seq from anon, authenticated;

-- 现存 42 行 company_logos 迁入后，该表只读保留（admin 看板仍在读它）。
insert into public.companies (name, logo_url, logo_status)
select distinct on (lower(btrim(company_name)))
       btrim(company_name), logo_url, 'ok'
from public.company_logos
where logo_url is not null
  and btrim(company_name) <> ''
on conflict do nothing;

commit;
