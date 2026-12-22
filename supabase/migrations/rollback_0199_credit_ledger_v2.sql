begin;

-- Rollback for 0199_credit_ledger_v2.sql
-- Safe rollback: releases any active v2 holds back to balance before dropping v2 RPCs/columns.

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'credit_holds') then
    update public.credit_accounts a
       set balance = a.balance + sub.held,
           frozen_balance = greatest(0, a.frozen_balance - sub.held),
           updated_at = now()
      from (
        select account_id, sum(credits_reserved) as held
          from public.credit_holds
         where status = 'active'
         group by account_id
      ) sub
     where a.id = sub.account_id;

    update public.credit_holds
       set status = 'released', settled_at = now()
     where status = 'active';
  end if;
end $$;

drop trigger if exists trg_credit_ledger_v2_immutable on public.credit_ledger;
drop function if exists public.prevent_credit_ledger_v2_mutation();

drop function if exists public.credit_user_summary(uuid);
drop function if exists public.credit_admin_summary(integer);
drop function if exists public.credit_grant_or_adjust(uuid, numeric, text, text, text, text, text, jsonb);
drop function if exists public.credit_release(bigint, text);
drop function if exists public.credit_commit(bigint, numeric, text, jsonb);
drop function if exists public.credit_hold_extend(bigint, numeric, integer);
drop function if exists public.credit_hold(uuid, text, numeric, text, text, text, integer, jsonb);
drop function if exists public.credit_expire_stale_holds(integer);

-- Re-enable legacy rules if reverting to v1 code
update public.credit_price_rules
   set enabled = true, updated_at = now()
 where metric in ('interview_turn', 'asr_minutes', 'tts_minutes', 'career_plan_refine');

update public.credit_price_rules
   set enabled = false, updated_at = now()
 where metric in ('interview_minute', 'resume_translate');

notify pgrst, 'reload schema';

commit;
