-- Reporting only. Preserve existing chat provenance and message counts.
-- The memory worker settles separately and does not insert a cost_logs row.
-- If an execution has already been projected, the public row takes precedence.
create or replace function prismatix_internal.reportable_spend(p_user_id uuid)
returns table(created_at timestamptz, total_cost numeric, cost_status text, is_message boolean)
language sql stable security invoker
set search_path = ''
as $$
  select l.created_at, l.total_cost, l.cost_status, true
  from public.cost_logs l
  where l.user_id = p_user_id
  union all
  select m.created_at, m.total_cost, m.cost_status, false
  from prismatix_internal.executions e
  join prismatix_internal.model_calls m on m.execution_id = e.id
  where e.subject_id = p_user_id
    and e.requested_mode = 'memory'
    and m.stage = 'memory-extract'
    and m.cost_status = 'settled'
    and not exists (
      select 1 from public.cost_logs l
      where l.user_id = e.subject_id and l.idempotency_key = e.id::text
    );
$$;
revoke all on function prismatix_internal.reportable_spend(uuid) from public, anon, authenticated;
grant execute on function prismatix_internal.reportable_spend(uuid) to service_role;

-- Both service-only RPCs use UTC reporting intervals. Last message and count
-- stay tied to the original chat rows, including on memory-only accounts.
create or replace function public.get_spend_stats(p_user_id uuid)
returns table(
  today numeric,
  this_week numeric,
  this_month numeric,
  all_time numeric,
  last_message_cost numeric,
  message_count bigint
)
language sql stable
security definer
set search_path = ''
as $$
  with bounds as (
    select
      (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') as today_start,
      (date_trunc('week', now() at time zone 'UTC') at time zone 'UTC') as week_start,
      (date_trunc('month', now() at time zone 'UTC') at time zone 'UTC') as month_start
  )
  select
    coalesce(sum(c.total_cost) filter (where c.created_at >= b.today_start), 0)::numeric as today,
    coalesce(sum(c.total_cost) filter (where c.created_at >= b.week_start), 0)::numeric as this_week,
    coalesce(sum(c.total_cost) filter (where c.created_at >= b.month_start), 0)::numeric as this_month,
    coalesce(sum(c.total_cost), 0)::numeric as all_time,
    coalesce((
      select c2.total_cost
      from public.cost_logs c2
      where c2.user_id = p_user_id
      order by c2.created_at desc
      limit 1
    ), 0)::numeric as last_message_cost,
    count(*) filter (where c.is_message) as message_count
  from bounds b
  left join prismatix_internal.reportable_spend(p_user_id) c on true;
$$;

create or replace function public.get_spend_stats_qualified(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with bounds as (
    select
      (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC') as today_start,
      (date_trunc('week', now() at time zone 'UTC') at time zone 'UTC') as week_start,
      (date_trunc('month', now() at time zone 'UTC') at time zone 'UTC') as month_start
  ), totals as (
    select
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.today_start and c.cost_status = 'settled'), 0)::numeric as today_settled,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.today_start and c.cost_status = 'pending'), 0)::numeric as today_pending,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.today_start and c.cost_status = 'estimated_legacy'), 0)::numeric as today_estimated_legacy,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.week_start and c.cost_status = 'settled'), 0)::numeric as week_settled,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.week_start and c.cost_status = 'pending'), 0)::numeric as week_pending,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.week_start and c.cost_status = 'estimated_legacy'), 0)::numeric as week_estimated_legacy,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.month_start and c.cost_status = 'settled'), 0)::numeric as month_settled,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.month_start and c.cost_status = 'pending'), 0)::numeric as month_pending,
      coalesce(sum(c.total_cost) filter (where c.created_at >= b.month_start and c.cost_status = 'estimated_legacy'), 0)::numeric as month_estimated_legacy,
      coalesce(sum(c.total_cost) filter (where c.cost_status = 'settled'), 0)::numeric as all_settled,
      coalesce(sum(c.total_cost) filter (where c.cost_status = 'pending'), 0)::numeric as all_pending,
      coalesce(sum(c.total_cost) filter (where c.cost_status = 'estimated_legacy'), 0)::numeric as all_estimated_legacy
    from bounds b
    left join prismatix_internal.reportable_spend(p_user_id) c on true
  )
  select jsonb_build_object(
    'today', jsonb_build_object(
      'settled', today_settled,
      'pending', today_pending,
      'estimatedLegacy', today_estimated_legacy
    ),
    'thisWeek', jsonb_build_object(
      'settled', week_settled,
      'pending', week_pending,
      'estimatedLegacy', week_estimated_legacy
    ),
    'thisMonth', jsonb_build_object(
      'settled', month_settled,
      'pending', month_pending,
      'estimatedLegacy', month_estimated_legacy
    ),
    'allTime', jsonb_build_object(
      'settled', all_settled,
      'pending', all_pending,
      'estimatedLegacy', all_estimated_legacy
    )
  )
  from totals;
$$;

revoke all on function public.get_spend_stats(uuid) from public, anon, authenticated;
revoke all on function public.get_spend_stats_qualified(uuid) from public, anon, authenticated;
grant execute on function public.get_spend_stats(uuid) to service_role;
grant execute on function public.get_spend_stats_qualified(uuid) to service_role;
