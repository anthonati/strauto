-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/service_health.sql DATABASE_URL
-- Includes every earlier suite, then applies 007 twice.
\ir run_details.sql
\ir ../007_service_health.sql
\ir ../007_service_health.sql

begin;
do $$
declare
  report jsonb;
begin
  assert not has_function_privilege('anon', 'public.service_health(text)', 'EXECUTE'), 'anonymous service health access';
  assert not has_function_privilege('authenticated', 'public.service_health(text)', 'EXECUTE'), 'client service health access';
  assert has_function_privilege('service_role', 'public.service_health(text)', 'EXECUTE'), 'server cannot read service health';

  delete from public.activity_events;

  -- Without pg_cron the report still works and names the missing scheduler.
  report := public.service_health();
  assert not (report->>'healthy')::boolean, 'missing scheduler reported healthy';
  assert report->'issues' = '["The worker scheduler is not installed."]'::jsonb, 'missing scheduler issue: ' || report::text;
end;
$$;

-- A stand-in for the pg_cron tables the report reads.
create schema cron;
create table cron.job (jobid bigserial primary key, jobname text, active boolean not null default true);
create table cron.job_run_details (runid bigserial primary key, jobid bigint, status text, start_time timestamptz);

do $$
declare
  report jsonb;
  worker bigint;
begin
  report := public.service_health();
  assert report->'issues' = '["Expected one active worker schedule."]'::jsonb, 'no schedule: ' || report::text;

  insert into cron.job (jobname, active) values ('strauto-process-events', false) returning jobid into worker;
  report := public.service_health();
  assert report->'issues' = '["Expected one active worker schedule."]'::jsonb, 'paused schedule: ' || report::text;

  update cron.job set active = true where jobid = worker;
  insert into cron.job (jobname) values ('strauto-process-events');
  report := public.service_health();
  assert report->'issues' = '["Expected one active worker schedule."]'::jsonb, 'duplicate schedules: ' || report::text;
  delete from cron.job where jobid <> worker;

  report := public.service_health();
  assert report->'issues' = '["No worker scheduler run in the last three minutes."]'::jsonb, 'never ran: ' || report::text;

  insert into cron.job_run_details (jobid, status, start_time) values (worker, 'succeeded', now() - interval '5 minutes');
  report := public.service_health();
  assert report->'issues' = '["No worker scheduler run in the last three minutes."]'::jsonb, 'stale run: ' || report::text;

  -- A run still starting is not a failure; only the newest run counts.
  insert into cron.job_run_details (jobid, status, start_time) values (worker, 'failed', now() - interval '2 minutes');
  insert into cron.job_run_details (jobid, status, start_time) values (worker, 'starting', now() - interval '10 seconds');
  report := public.service_health();
  assert (report->>'healthy')::boolean and report->'issues' = '[]'::jsonb, 'healthy: ' || report::text;
  assert report->'scheduler'->>'last_status' = 'starting' and (report->'scheduler'->>'seconds_since_last_run')::int = 10,
    'scheduler details: ' || report::text;

  insert into cron.job_run_details (jobid, status, start_time) values (worker, 'failed', now() - interval '5 seconds');
  report := public.service_health();
  assert report->'issues' = '["Latest worker scheduler run failed."]'::jsonb, 'failed run: ' || report::text;
  insert into cron.job_run_details (jobid, status, start_time) values (worker, 'succeeded', now());

  -- Another job's runs do not count for the worker.
  insert into cron.job (jobname) values ('strauto-cleanup-events');
  insert into cron.job_run_details (jobid, status, start_time)
    select jobid, 'failed', now() from cron.job where jobname = 'strauto-cleanup-events';
  report := public.service_health();
  assert (report->>'healthy')::boolean, 'cleanup job affected worker health: ' || report::text;

  -- Queue problems: work due for nine minutes is fine, eleven is overdue; exhausted retries alert.
  insert into public.activity_events (owner_id, activity_id, subscription_id, event_time, status, next_attempt_at)
    values (2, 301, 9, 1, 'pending', now() - interval '9 minutes'),
           (2, 302, 9, 1, 'pending', now() + interval '1 hour');
  report := public.service_health();
  assert (report->>'healthy')::boolean and (report->'queue'->>'due')::int = 1, 'recent work flagged: ' || report::text;

  insert into public.activity_events (owner_id, activity_id, subscription_id, event_time, status, next_attempt_at)
    values (2, 303, 9, 1, 'processing', now() - interval '11 minutes'),
           (2, 304, 9, 1, 'failed', now() - interval '1 day');
  report := public.service_health();
  assert report->'issues' = '["Events exhausted their retries.", "Queued work is more than ten minutes overdue."]'::jsonb,
    'queue issues: ' || report::text;
  assert (report->'queue'->>'failed')::int = 1 and (report->'queue'->>'oldest_due_seconds')::int = 660,
    'queue details: ' || report::text;

  -- A custom job name is honored.
  report := public.service_health('another-worker');
  assert report->'issues' ? 'Expected one active worker schedule.', 'custom job name ignored: ' || report::text;
end;
$$;
rollback;
