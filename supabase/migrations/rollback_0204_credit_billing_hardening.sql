begin;

-- Rollback for 0204_credit_billing_hardening.sql
-- Restores the 0199 behavior of credit_expire_stale_holds and credit_hold.

update public.credit_price_rules
   set notes = '按有效活跃面试时长计费（含语音识别与合成），整场结束汇总扣 1 笔；未提交有效回答不扣费',
       updated_at = now()
 where metric = 'interview_minute';

update public.credit_price_rules
   set max_units_per_request = 1,
       updated_at = now()
 where metric = 'networking_recommendation';

create or replace function public.credit_expire_stale_holds(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hold public.credit_holds%rowtype;
  v_count integer := 0;
begin
  for v_hold in
    select h.*
      from public.credit_holds h
     where h.status = 'active'
       and h.expires_at <= now()
     order by h.expires_at asc
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
     for update skip locked
  loop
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

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

drop function if exists public.credit_settle_or_expire_hold(bigint);

commit;
