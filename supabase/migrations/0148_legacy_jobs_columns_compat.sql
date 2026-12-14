-- 0148: 补出「生产库早于迁移体系就存在」的 jobs 列。
--
-- 背景：public.jobs 上有一部分列来自 Cloud 项目的历史 DDL / dump，仓库里的迁移从来没有
-- 对应的 `create table` / `alter table` 语句。后续迁移会直接引用它们，于是：
--   * 生产库：列本来就有，本文件是 no-op；
--   * 从零重放（本机测试栈、灾备演练）：jobs 与 jobs_v3 都没有这些列，重放到对应迁移时
--     直接报 `column "..." does not exist`。
--
-- 位置必须在 0143（`create table jobs_v3 (like public.jobs including defaults)`）之后、
-- 0163 之前：jobs_v3 的列是从 jobs 复制过来的，两边必须在这之前对齐。
--
-- 已知缺失列与引用点：
--   experience_requirement        0163 的 shadow 触发器 / 0170 作业写入 / 0176、0181、0182 的视图
--   requirements_structured       0176 的 jobs_search_v3 视图（JSONB：sections / facets / llm）
--   requirements_structured_at    同上
--   requirements_parser_version   同上（结构化解析器版本号）
--
-- 类型与生产一致（对照 src/lib/job-card.ts、src/lib/job-llm-extraction.ts 的 TS 类型）。
-- 只补列，不回填：新库没有任何历史数据，回填会制造假数据。
-- 幂等：重复执行是 no-op。

alter table public.jobs
  add column if not exists experience_requirement text,
  add column if not exists requirements_structured jsonb,
  add column if not exists requirements_structured_at timestamptz,
  add column if not exists requirements_parser_version text;

alter table public.jobs_v3
  add column if not exists experience_requirement text,
  add column if not exists requirements_structured jsonb,
  add column if not exists requirements_structured_at timestamptz,
  add column if not exists requirements_parser_version text;

comment on column public.jobs.experience_requirement is
  '原始经验要求文本（生产历史列；结构化后的字段见 experience_min_years / experience_max_years / experience_text）';
comment on column public.jobs.requirements_structured is
  '结构化岗位要求 JSONB（sections / facets / llm；由解析器与 LLM 写入）';
comment on column public.jobs.requirements_structured_at is
  'requirements_structured 的生成时间';
comment on column public.jobs.requirements_parser_version is
  '生成 requirements_structured 的解析器版本';

notify pgrst, 'reload schema';
