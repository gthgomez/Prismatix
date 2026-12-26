-- Run on a disposable Prismatix database, never on production.
-- The two service-only reporting paths must agree on the missing amounts.
begin;
set local time zone 'America/Chicago';
insert into auth.users (id,aud,role,email,encrypted_password,created_at,updated_at)
select ('ab000000-0000-4000-8000-00000000000'||n)::uuid,
  'authenticated','authenticated','spend'||n||'@example.invalid','fixture',now(),now()
from generate_series(1,3) n;

insert into public.cost_logs(user_id,model,total_cost,created_at,cost_status,idempotency_key)
select 'ab000000-0000-4000-8000-000000000001', 'fixture', amount, (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') + age, status, key
from (values
  (0.30, interval '1 second', 'settled','ab100000-0000-4000-8000-000000000005'),
  (0.20, interval '2 seconds', 'pending','fixture:pending'),
  (0.10, interval '3 seconds', 'estimated_legacy','fixture:estimate')
) costs(amount,age,status,key);

insert into prismatix_internal.executions
  (id,subject_id,client_request_key,payload_hash,requested_mode)
select ('ab100000-0000-4000-8000-00000000000'||n)::uuid,
  ('ab000000-0000-4000-8000-00000000000'||case when n=6 then 2 else 1 end)::uuid,
  'fixture-'||n,'fixture',case when n=4 then 'chat' else 'memory' end
from generate_series(1,7) n;

insert into prismatix_internal.model_calls
  (execution_id,stage,participant,attempt_number,total_cost,cost_status,created_at)
select ('ab100000-0000-4000-8000-00000000000'||n)::uuid,
  case when n=7 then 'baseline' else 'memory-extract' end, 'fixture', 1, amount,
  case when n=3 then 'pending' else 'settled' end,
  case when n=2 then now()-interval '45 days' else now() end
from (values (1,0.000325),(2,0.01),(3,0.07),(4,0.08),(5,0.30),(6,0.04),(7,0.09)) calls(n,amount);

set local role service_role;
do $$
declare
  s record;
  q jsonb;
  bucket text;
  who constant uuid := 'ab000000-0000-4000-8000-000000000001';
  memory_only constant uuid := 'ab000000-0000-4000-8000-000000000002';
  no_usage constant uuid := 'ab000000-0000-4000-8000-000000000003';
begin
  select * into strict s from public.get_spend_stats(who);
  if row(s.today,s.this_week,s.this_month,s.all_time,s.message_count,s.last_message_cost)
    is distinct from row(0.600325,0.600325,0.600325,0.610325,3::bigint,0.10) then
    raise exception 'Unexpected chat plus memory totals or message fields %',s;
  end if;
  q := public.get_spend_stats_qualified(who);
  foreach bucket in array array['today','thisWeek','thisMonth','allTime'] loop
    if (q->bucket) is distinct from jsonb_build_object(
        'settled',case when bucket='allTime' then 0.310325 else 0.300325 end,
        'pending',0.2,'estimatedLegacy',0.1) then
      raise exception 'Incorrect settlement scope in %',bucket;
    end if;
  end loop;
  select * into strict s from public.get_spend_stats(memory_only);
  if row(s.today,s.all_time,s.message_count,s.last_message_cost)
     is distinct from row(0.04,0.04,0::bigint,0::numeric)
     or (public.get_spend_stats_qualified(memory_only)#>>'{today,settled}')::numeric is distinct from 0.04 then
    raise exception 'Memory-only account or cross-user accounting failed';
  end if;
  select * into strict s from public.get_spend_stats(no_usage);
  if row(s.today,s.all_time,s.message_count,s.last_message_cost)
     is distinct from row(0::numeric,0::numeric,0::bigint,0::numeric) then
    raise exception 'Empty account changed';
  end if;
end $$;
reset role;
do $$
declare
  fn regprocedure;
begin
  foreach fn in array array['public.get_spend_stats(uuid)'::regprocedure,
      'public.get_spend_stats_qualified(uuid)'::regprocedure,
      'prismatix_internal.reportable_spend(uuid)'::regprocedure] loop
    if has_function_privilege('anon',fn,'execute') or has_function_privilege('authenticated',fn,'execute') then
      raise exception 'Unexpected client access to %',fn;
    end if;
  end loop;
end $$;
rollback;
