begin;

-- ============================================================================
-- Migration 0204: Credit Billing Hardening (Zero Free-Ride Interview Expiry)
-- ============================================================================
-- Closes two production cost leaks:
--   1. Expired active `interview_minute` holds previously auto-refunded 100%
--      even when the candidate had already received an AI interviewer opening
--      and/or multiple voice turns and simply closed the browser tab.
--      Now `credit_settle_or_expire_hold()` commits at least 1 minute
--      (or ceil(active_seconds / 60), capped at reserved units) and closes
--      the abandoned session before releasing any unused hold remainder.
--   2. `networking_recommendation` runs 5 parallel LLM calls (5 stages) and
--      requires `max_units_per_request = 5` so the API can charge all 5 units.
--   3. Updates `interview_minute` rule notes to clearly reflect opening billing.
-- ============================================================================

update public.credit_price_rules
   set notes = 'AI 成功开场即计入首分钟（含语音识别与合成），按有效活跃时长向上取整扣费，整场结束汇总扣 1 笔；仅系统开场失败时免扣',
       updated_at = now()
 where metric = 'interview_minute';

update public.credit_price_rules
   set max_units_per_request = greatest(coalesce(max_units_per_request, 1), 5),
       updated_at = now()
 where metric = 'networking_recommendation';

create or replace function public.credit_settle_or_expire_hold(p_hold_id bigint)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hold public.credit_holds%rowtype;
  v_session record;
  v_has_delivered boolean := false;
  v_bill_minutes integer := 0;
  v_reason text;
  v_committed_credits numeric := 0;
begin
  select h.* into v_hold
    from public.credit_holds h
   where h.id = p_hold_id
   for update;

  if v_hold.id is null or v_hold.status <> 'active' then
    return 'SKIPPED';
  end if;

  if v_hold.metric = 'interview_minute' and coalesce(v_hold.biz_type, '') = 'interview_session' then
    select s.id, s.status, s.ended_reason, s.active_seconds, s.target_company, s.messages, s.billed_at
      into v_session
      from public.interview_sessions s
     where s.billing_hold_id = v_hold.id
     for update;

    if found and v_session.billed_at is null then
      if coalesce(v_session.ended_reason, '') not in ('error', 'billing_failed') then
        v_has_delivered := coalesce(v_session.active_seconds, 0) > 0
          or exists (
            select 1
              from jsonb_array_elements(coalesce(v_session.messages, '[]'::jsonb)) elem
             where elem->>'role' = 'interviewer'
               and length(trim(coalesce(elem->>'content', ''))) > 0
          );
      end if;

      if v_has_delivered then
        v_bill_minutes := least(
          greatest(1, ceil(greatest(1, coalesce(v_session.active_seconds, 0)) / 60.0)::integer),
          greatest(1, floor(v_hold.units_reserved)::integer)
        );
        v_reason := case
          when nullif(trim(coalesce(v_session.target_company, '')), '') is not null
            then 'AI 模拟面试 · ' || trim(v_session.target_company) || '（' || v_bill_minutes::text || ' 分钟）'
          else 'AI 模拟面试（' || v_bill_minutes::text || ' 分钟）'
        end;

        select c.r_credits into v_committed_credits
          from public.credit_commit(
            v_hold.id,
            v_bill_minutes,
            v_reason,
            jsonb_build_object(
              'session_id', v_session.id,
              'active_seconds', coalesce(v_session.active_seconds, 0),
              'billable_minutes', v_bill_minutes,
              'settle_source', 'hold_expiry_auto_commit'
            )
          ) c;

        update public.interview_sessions
           set status = 'completed',
               ended_reason = coalesce(ended_reason, 'timeout'),
               completed_at = coalesce(completed_at, now()),
               billed_minutes = v_bill_minutes,
               billed_credits = coalesce(v_committed_credits, 0),
               billed_at = now(),
               updated_at = now()
         where id = v_session.id
           and billed_at is null;

        return 'COMMITTED_ON_EXPIRY';
      else
        update public.interview_sessions
           set status = 'completed',
               ended_reason = coalesce(ended_reason, 'error'),
               completed_at = coalesce(completed_at, now()),
               billed_minutes = 0,
               billed_credits = 0,
               billed_at = now(),
               updated_at = now()
         where id = v_session.id
           and billed_at is null;
      end if;
    end if;
  end if;

  update public.credit_accounts a
     set balance = a.balance + v_hold.credits_reserved,
         frozen_balance = greatest(0, a.frozen_balance - v_hold.credits_reserved),
         version = a.version + 1,
         updated_at = now()
   where a.id = v_hold.account_id;

  update public.credit_holds h
     set status = 'expired',
         settled_at = now(),
         metadata = coalesce(h.metadata, '{}'::jsonb) || jsonb_build_object('expired_at', now())
   where h.id = v_hold.id;

  return 'EXPIRED';
end;
$$;

create or replace function public.credit_expire_stale_holds(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hold_id bigint;
  v_outcome text;
  v_count integer := 0;
begin
  for v_hold_id in
    select h.id
      from public.credit_holds h
     where h.status = 'active'
       and h.expires_at <= now()
     order by h.expires_at asc
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
     for update skip locked
  loop
    v_outcome := public.credit_settle_or_expire_hold(v_hold_id);
    if v_outcome in ('COMMITTED_ON_EXPIRY', 'EXPIRED') then
      v_count := v_count + 1;
    end if;
  end loop;

  return v_count;
end;
$$;

create or replace function public.credit_hold(
  p_user_id uuid,
  p_metric text,
  p_units numeric default 1,
  p_idempotency_key text default null,
  p_biz_type text default null,
  p_biz_id text default null,
  p_ttl_seconds integer default 600,
  p_metadata jsonb default '{}'::jsonb
)
returns table (
  r_allowed boolean,
  r_code text,
  r_hold_id bigint,
  r_units numeric,
  r_credits numeric,
  r_available numeric,
  r_frozen numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.credit_accounts%rowtype;
  v_rule public.credit_price_rules%rowtype;
  v_hold public.credit_holds%rowtype;
  v_stale_id bigint;
  v_key text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_metric text := trim(coalesce(p_metric, ''));
  v_charge numeric;
  v_ttl integer := greatest(30, least(coalesce(p_ttl_seconds, 600), 7200));
begin
  if p_user_id is null or p_units is null or p_units <= 0 or v_metric = '' then
    return query select false, 'INVALID_CREDIT_REQUEST', null::bigint, 0::numeric, 0::numeric, 0::numeric, 0::numeric;
    return;
  end if;

  if v_key is not null then
    select h.* into v_hold
      from public.credit_holds h
     where h.user_id = p_user_id and h.idempotency_key = v_key;
    if v_hold.id is not null and v_hold.status in ('active', 'committed') then
      select a.* into v_account from public.credit_accounts a where a.id = v_hold.account_id;
      return query select true, 'IDEMPOTENT_REPLAY', v_hold.id, v_hold.units_reserved, v_hold.credits_reserved,
                          coalesce(v_account.balance, 0), coalesce(v_account.frozen_balance, 0);
      return;
    end if;
    if v_hold.id is not null then
      select a.* into v_account from public.credit_accounts a where a.id = v_hold.account_id;
      return query select false, 'HOLD_ALREADY_RELEASED', v_hold.id, v_hold.units_reserved, v_hold.credits_reserved,
                          coalesce(v_account.balance, 0), coalesce(v_account.frozen_balance, 0);
      return;
    end if;
  end if;

  select r.* into v_rule
    from public.credit_price_rules r
   where r.metric = v_metric and r.enabled = true;
  if v_rule.id is null then
    return query select false, 'CREDIT_METRIC_NOT_CONFIGURED', null::bigint, 0::numeric, 0::numeric, 0::numeric, 0::numeric;
    return;
  end if;

  if v_rule.max_units_per_request is not null and p_units > v_rule.max_units_per_request then
    return query select false, 'CREDIT_REQUEST_TOO_LARGE', null::bigint, p_units, 0::numeric, 0::numeric, 0::numeric;
    return;
  end if;

  v_charge := greatest(1, round(v_rule.credit_cost * p_units, 0));
  if v_charge <= 0 then
    return query select false, 'INVALID_CREDIT_REQUEST', null::bigint, p_units, 0::numeric, 0::numeric, 0::numeric;
    return;
  end if;

  insert into public.credit_accounts (user_id) values (p_user_id)
    on conflict (user_id) do nothing;
  select a.* into v_account from public.credit_accounts a where a.user_id = p_user_id for update;

  -- Settle (for delivered interviews) or expire any stale active holds before checking balance
  for v_stale_id in
    select h.id
      from public.credit_holds h
     where h.user_id = p_user_id
       and h.status = 'active'
       and h.expires_at <= now()
     for update
  loop
    perform public.credit_settle_or_expire_hold(v_stale_id);
  end loop;

  select a.* into v_account from public.credit_accounts a where a.id = v_account.id;

  if v_account.balance < v_charge then
    return query select false, 'CREDIT_INSUFFICIENT', null::bigint, p_units, v_charge,
                        v_account.balance, v_account.frozen_balance;
    return;
  end if;

  update public.credit_accounts a
     set balance = a.balance - v_charge,
         frozen_balance = a.frozen_balance + v_charge,
         version = a.version + 1,
         updated_at = now()
   where a.id = v_account.id
   returning * into v_account;

  insert into public.credit_holds (
    user_id, account_id, metric, biz_type, biz_id,
    unit_price, units_reserved, credits_reserved,
    idempotency_key, status, expires_at, metadata
  ) values (
    p_user_id, v_account.id, v_metric, nullif(trim(coalesce(p_biz_type, '')), ''), nullif(trim(coalesce(p_biz_id, '')), ''),
    v_rule.credit_cost, p_units, v_charge,
    coalesce(v_key, md5(random()::text || clock_timestamp()::text || p_user_id::text)),
    'active', now() + make_interval(secs => v_ttl), coalesce(p_metadata, '{}'::jsonb)
  )
  returning * into v_hold;

  return query select true, 'HELD', v_hold.id, v_hold.units_reserved, v_hold.credits_reserved,
                      v_account.balance, v_account.frozen_balance;
exception when unique_violation then
  if v_key is not null then
    select h.* into v_hold from public.credit_holds h where h.user_id = p_user_id and h.idempotency_key = v_key;
    select a.* into v_account from public.credit_accounts a where a.user_id = p_user_id;
    if v_hold.id is not null and v_hold.status in ('active', 'committed') then
      return query select true, 'IDEMPOTENT_REPLAY', v_hold.id, v_hold.units_reserved, v_hold.credits_reserved,
                          coalesce(v_account.balance, 0), coalesce(v_account.frozen_balance, 0);
      return;
    end if;
  end if;
  raise;
end;
$$;

revoke all on function public.credit_settle_or_expire_hold(bigint) from public, anon, authenticated;
grant execute on function public.credit_settle_or_expire_hold(bigint) to service_role;

commit;
