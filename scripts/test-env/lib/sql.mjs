// 全新测试库需要补的几段 SQL。
//
// 为什么需要：生产库是从 Cloud dump 恢复的，Cloud 的「默认权限 + GRANT」随 dump 一起带过来了。
// 全新库只跑迁移的话没有这些授权，PostgREST 以 anon / authenticated / service_role 访问会
// permission denied。这里只补「Cloud 等价」的那部分，不做任何业务数据层面的假设。

/**
 * Cloud 等价的默认权限：之后由 supabase_admin 或 postgres 在 public 里新建的
 * 表 / 函数 / 序列，自动授权给 postgres、anon、authenticated、service_role（与 Cloud 一致，
 * 行级安全由各迁移自己的 RLS 策略负责）。幂等，可重复执行。
 */
export const CLOUD_DEFAULT_PRIVILEGES = `
do $$
declare
  creator text;
begin
  foreach creator in array array['supabase_admin', 'postgres'] loop
    execute format(
      'alter default privileges for role %I in schema public grant all on tables to postgres, anon, authenticated, service_role',
      creator
    );
    execute format(
      'alter default privileges for role %I in schema public grant all on functions to postgres, anon, authenticated, service_role',
      creator
    );
    execute format(
      'alter default privileges for role %I in schema public grant all on sequences to postgres, anon, authenticated, service_role',
      creator
    );
  end loop;
end $$;
`;

/**
 * 把 public 里的对象属主从 supabase_admin 改回 postgres。
 *
 * 迁移用 supabase_admin（超级用户）执行才能通过 storage.objects 策略等属主检查，
 * 但生产里这些对象的属主是 postgres；SECURITY DEFINER 函数若属于超级用户，
 * 权限问题在测试环境会被掩盖、到生产才暴露，所以引导完统一改回。幂等。
 */
export const REASSIGN_PUBLIC_OWNER = `
do $$
declare
  r record;
begin
  for r in
    select c.oid
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and pg_get_userbyid(c.relowner) = 'supabase_admin'
      -- 序列分两种：挂在表列上的（serial / identity，pg_depend.deptype = 'a' / 'i'）
      -- 必须由表的属主变更带着走，单独 alter 会报
      --   cannot change owner of sequence "xxx" / DETAIL: linked to table "yyy"
      -- 只有独立序列才在这里显式改属主。
      and (
        c.relkind in ('r', 'p', 'v', 'm', 'f')
        or (
          c.relkind = 'S'
          and not exists (
            select 1 from pg_depend d
            where d.objid = c.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a', 'i')
          )
        )
      )
  loop
    execute format('alter table %s owner to postgres', r.oid::regclass);
  end loop;

  for r in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and pg_get_userbyid(p.proowner) = 'supabase_admin'
  loop
    execute format('alter routine %s owner to postgres', r.oid::regprocedure);
  end loop;

  for r in
    select t.oid
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typtype in ('e', 'd')
      and pg_get_userbyid(t.typowner) = 'supabase_admin'
  loop
    execute format('alter type %s owner to postgres', r.oid::regtype);
  end loop;

  -- 挂表序列（serial / identity）不能单独改属主，只能由所属表带过去；但「表已经是 postgres、
  -- 序列还留在 supabase_admin」这种半完成状态在中断重跑时会出现（ALTER TABLE ... OWNER 对
  -- 同属主是 no-op，不会触发级联）。这里把这类表临时换一次属主，强制级联到序列。
  for r in
    select distinct t.oid as table_oid
    from pg_class s
    join pg_depend d
      on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid
    where s.relkind = 'S'
      and pg_get_userbyid(s.relowner) = 'supabase_admin'
      and pg_get_userbyid(t.relowner) = 'postgres'
  loop
    execute format('alter table %s owner to supabase_admin', r.table_oid::regclass);
    execute format('alter table %s owner to postgres', r.table_oid::regclass);
  end loop;
end $$;
`;

/**
 * 环境标记。它只在测试库里存在，是「这个库可以随便写」的唯一凭据：
 * doctor 读它做验收，写库脚本可以用它替代笼统的 loopback 判断。
 */
export const ENV_MARKER_SQL = `
create table if not exists public.liorvix_environment (
  id boolean primary key default true check (id),
  env text not null,
  created_at timestamptz not null default now()
);
insert into public.liorvix_environment (id, env)
values (true, 'test')
on conflict (id) do update set env = excluded.env;
revoke all on public.liorvix_environment from anon, authenticated;
`;

/** 关键角色在关键对象上的权限矩阵，doctor 用来打印 / 抽检。 */
export const PRIVILEGE_MATRIX_SQL = `
select roles.r as role, objs.c as obj,
  has_table_privilege(roles.r, objs.c, 'SELECT') as sel,
  has_table_privilege(roles.r, objs.c, 'INSERT') as ins,
  has_table_privilege(roles.r, objs.c, 'UPDATE') as upd,
  has_table_privilege(roles.r, objs.c, 'DELETE') as del
from (values ('postgres'), ('service_role'), ('anon'), ('authenticated')) as roles(r)
cross join (
  values
    ('auth.users'), ('auth.identities'), ('auth.refresh_tokens'),
    ('storage.objects'), ('storage.buckets'),
    ('public.resumes'), ('public.jobs_v3'), ('public.liorvix_migration_history')
) as objs(c)
order by objs.c, roles.r;
`;
