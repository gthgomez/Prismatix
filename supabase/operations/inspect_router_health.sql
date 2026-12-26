-- Read-only operator checks. No prompts, response bodies, commands, keys or account IDs.
-- Requires the hosted cron and pg_net extensions. Missing relations are not zero counts.
select
  (select sum(pg_database_size(oid)) from pg_database) as database_bytes,
  pg_total_relation_size('cron.job_run_details') as cron_bytes,
  pg_total_relation_size('net._http_response') as http_bytes,
  (select count(*) from net._http_response) as responses,
  (select count(*) from net.http_request_queue) as queued_requests,
  (select count(*) from cron.job where active) as active_jobs,
  (select count(*) from public.video_jobs where status in ('queued','running')) as video_work;

select jobid, status, count(*) as runs, max(start_time) as last_run,
  count(*) filter (where end_time is null) as unended,
  count(*) filter (where status='succeeded' and end_time < now()-interval '30 days') as old_successes
from cron.job_run_details group by jobid,status order by jobid,status;

-- Group calls per reservation first to avoid counting a hold per attempt.
with holds as (
  select r.id, r.amount_usd, date_trunc('month',r.created_at at time zone 'UTC')::date as month_utc,
    e.status, count(c.id) as calls,
    count(nullif(trim(c.upstream_request_id),'')) as request_ids,
    count(c.id) filter (where c.cost_status='settled') as settled,
    exists (select 1 from prismatix_internal.reconciliation_jobs j where j.execution_id=r.execution_id) as has_job
  from prismatix_internal.budget_reservations r
  left join prismatix_internal.executions e on e.id=r.execution_id and e.subject_id=r.subject_id
  left join prismatix_internal.model_calls c on c.execution_id=e.id
  where r.state='pending_reconcile'
  group by r.id,e.status
)
select month_utc,status,count(*) as holds,sum(amount_usd) as held_usd,
  sum(calls) as calls,sum(request_ids) as request_ids,sum(settled) as settled,
  count(*) filter (where has_job) as with_job
from holds group by month_utc,status order by month_utc,status;
