-- 0191 — `jobs_v3.city` / `city_source`：岗位的主城市
--
-- 城市一直是自由文本 `region` 的一部分，没有任何结构化字段。上游采集器
-- 2026-12-14 起在 `jobs.city` 输出「主城市 + 来源」（`app.services.infer_city`），
-- feed 直接带上 `city` / `city_source`；本站按列存下来，展示层只读这一列，
-- 不再从 `region` 里解析逗号。
--
-- 约定：
--   city        原文片段（保留大小写与重音，例如 `München`），最左且可信的一段；
--               NULL 表示这条岗位没有可用城市，**不允许回填成编造的值**。
--   city_source `ats_location` | `remote` | `multi` | `null`
--               remote = 明确远程（前端显示 Remote），multi = 多地点（"2 Locations"）。
--
-- `region` 保持原样：现有筛选、`country_code` 触发器、SEO 都依赖它。
--
-- 回滚：`alter table public.jobs_v3 drop column if exists city, drop column if exists city_source;`
--       （索引随列一起消失）

alter table public.jobs_v3 add column if not exists city text;
alter table public.jobs_v3 add column if not exists city_source text;

comment on column public.jobs_v3.city is
  'Primary city parsed upstream from the ATS location (verbatim segment, never invented); see app.services.infer_city';
comment on column public.jobs_v3.city_source is
  'ats_location | remote | multi | null — why city is empty when it is empty';

create index if not exists jobs_v3_city_lower_idx
  on public.jobs_v3 (lower(city))
  where is_active;
