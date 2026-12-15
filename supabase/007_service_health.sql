-- Apply after 006_run_details.sql. Read-only and safe to rerun.
-- One server-side health report for external monitors: queue problems plus
-- whether the worker schedule exists and ran recently.
begin;

create or replace function public.service_health(worker_job text default 'strauto-process-events')
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  queue record;
  overdue_seconds double precision;
  jobs bigint := 0;
  active_jobs bigint := 0;
  last_status text;
  last_run_seconds double precision;
  issues text[] := '{}';
begin
  select * into queue from public.activity_queue_health();
  overdue_seconds := coalesce(extract(epoch from now() - queue.oldest_due_at), 0);
  if queue.failed > 0 then
    issues := issues || 'Events exhausted their retries.'::text;
  end if;
  if overdue_seconds > 600 then
    issues := issues || 'Queued work is more than ten minutes overdue.'::text;
  end if;

  -- pg_cron may be absent (local databases); query it dynamically so this
  -- function still installs and reports the missing scheduler.
  if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null then
    issues := issues || 'The worker scheduler is not installed.'::text;
  else
    execute 'select count(*), count(*) filter (where active) from cron.job where jobname = $1'
      into jobs, active_jobs using worker_job;
    if jobs <> 1 or active_jobs <> 1 then
      issues := issues || 'Expected one active worker schedule.'::text;
    else
      -- runid follows start order; this reads the newest run without a full scan.
      execute 'select r.status, extract(epoch from now() - r.start_time)
               from cron.job_run_details r
               where r.jobid = (select jobid from cron.job where jobname = $1)
               order by r.runid desc limit 1'
        into last_status, last_run_seconds using worker_job;
      if last_run_seconds is null or last_run_seconds > 180 then
        issues := issues || 'No worker scheduler run in the last three minutes.'::text;
      elsif last_status = 'failed' then
        issues := issues || 'Latest worker scheduler run failed.'::text;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'healthy', cardinality(issues) = 0,
    'issues', to_jsonb(issues),
    'queue', jsonb_build_object(
      'pending', queue.pending, 'processing', queue.processing, 'failed', queue.failed,
      'due', queue.due, 'oldest_due_seconds', round(overdue_seconds::numeric)),
    'scheduler', jsonb_build_object(
      'jobs', jobs, 'active_jobs', active_jobs, 'last_status', last_status,
      'seconds_since_last_run', round(last_run_seconds::numeric)));
end;
$$;

revoke all on function public.service_health(text) from public, anon, authenticated;
grant execute on function public.service_health(text) to service_role;

commit;
