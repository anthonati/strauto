-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/automation_chart.sql DATABASE_URL
-- Includes the history and queue suites, then applies 004 twice.
\ir queue_operations.sql

\ir ../004_automation_chart.sql
\ir ../004_automation_chart.sql

begin;
do $$
declare
  s50 bigint;
  s51 bigint;
  kept timestamptz := '2026-01-01 00:00Z';
  total bigint;
  n bigint;
begin
  -- Backfill: every updated row has applied_at, and only those rows.
  assert not exists (select 1 from public.automation_runs where updated <> (applied_at is not null)),
    'backfill left updated rows without applied_at';

  insert into public.athletes (id, access_token, refresh_token, expires_at, granted_scopes)
  values (50, 'test', 'test', 9999999999, 'activity:read,activity:write'),
         (51, 'test', 'test', 9999999999, 'activity:read,activity:write');
  select id into strict s50 from public.automation_subscriptions where owner_id = 50;
  select id into strict s51 from public.automation_subscriptions where owner_id = 51;

  -- applied_at is set on the first confirmed update and never moves.
  perform public.record_automation_run(50, s50, 900, false, 'failed');
  assert (select applied_at from public.automation_runs where subscription_id = s50 and activity_id = 900) is null,
    'failed run got applied_at';
  perform public.record_automation_run(50, s50, 900, true, 'applied');
  assert (select applied_at from public.automation_runs where subscription_id = s50 and activity_id = 900) is not null,
    'applied run missing applied_at';
  update public.automation_runs set applied_at = kept where subscription_id = s50 and activity_id = 900;
  perform public.record_automation_run(50, s50, 900, true, 'applied');
  perform public.record_automation_run(50, s50, 900, true, 'skipped');
  perform public.record_automation_run(50, s50, 900, false, 'failed');
  assert (select applied_at from public.automation_runs where subscription_id = s50 and activity_id = 900) = kept,
    'retry or duplicate moved applied_at';
  perform public.record_automation_run(50, s50, 901, true, 'skipped');
  assert (select applied_at from public.automation_runs where subscription_id = s50 and activity_id = 901) is null,
    'skipped run got applied_at';

  -- Fixed fixtures for bucketing.
  insert into public.automation_runs (subscription_id, activity_id, checked, updated, outcome, applied_at, last_run_at) values
    (s50, 1, true, true, 'applied', '2026-11-10 07:30Z', '2026-11-10 07:30Z'), -- Nov 9 in Los Angeles, Nov 10 UTC
    (s50, 2, true, true, 'applied', '2026-11-10 12:00Z', '2026-11-10 12:00Z'),
    (s50, 3, true, false, 'skipped', null, '2026-11-10 12:00Z'),
    (s51, 4, true, true, 'applied', '2026-11-10 12:00Z', '2026-11-10 12:00Z');

  -- Daily, UTC: Nov 9 = 0, Nov 10 = 2; skipped and other athletes' runs excluded.
  select count(*), sum(updated_count) into total, n
  from public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC');
  assert total = 2 and n = 2, format('utc daily: %s rows, %s updates', total, n);
  assert (select updated_count from public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC')
          where bucket_start = '2026-11-09') = 0, 'empty day not zero-filled';

  -- Daily, Los Angeles: the 07:30Z update lands on Nov 9 local time.
  assert (select updated_count from public.automation_updates_series(50, '2026-11-09 08:00Z', '2026-11-11 08:00Z', 'day', 'America/Los_Angeles')
          where bucket_start = '2026-11-09') = 1, 'time zone bucketing wrong for Nov 9';
  assert (select updated_count from public.automation_updates_series(50, '2026-11-09 08:00Z', '2026-11-11 08:00Z', 'day', 'America/Los_Angeles')
          where bucket_start = '2026-11-10') = 1, 'time zone bucketing wrong for Nov 10';

  -- Unknown zones fall back to UTC.
  assert (select updated_count from public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'Mars/Olympus')
          where bucket_start = '2026-11-10') = 2, 'unknown zone did not fall back to UTC';

  -- Weekly (weeks start Monday; Nov 9, 2026 is a Monday) and monthly.
  select count(*), sum(updated_count) into total, n
  from public.automation_updates_series(50, '2026-11-02Z', '2026-11-16Z', 'week', 'UTC');
  assert total = 2 and n = 2, format('weekly: %s rows, %s updates', total, n);
  select count(*), sum(updated_count) into total, n
  from public.automation_updates_series(50, '2026-10-01Z', '2026-12-01Z', 'month', 'UTC');
  assert total = 2 and n = 2, format('monthly: %s rows, %s updates', total, n);

  -- Account isolation: athlete 51 sees only its own update.
  select sum(updated_count) into n
  from public.automation_updates_series(51, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC');
  assert n = 1, format('isolation: athlete 51 saw %s updates', n);
  assert not exists (select 1 from public.automation_updates_series(51, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC')
                     where subscription_id = s50), 'athlete 51 saw another athlete''s rule';

  -- Bad input is rejected.
  begin
    perform public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'year', 'UTC');
    assert false, 'invalid bucket accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.automation_updates_series(50, '2025-01-01Z', '2026-11-11Z', 'month', 'UTC');
    assert false, 'range over 400 days accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.automation_updates_series(50, '2026-11-11Z', '2026-11-09Z', 'day', 'UTC');
    assert false, 'reversed range accepted';
  exception when invalid_parameter_value then null;
  end;

  -- The constraint keeps updated and applied_at in step.
  begin
    update public.automation_runs set applied_at = null where subscription_id = s50 and activity_id = 1;
    assert false, 'updated row without applied_at accepted';
  exception when check_violation then null;
  end;
end $$;

-- Client roles cannot read the series.
set local role anon;
do $$ begin
  perform public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC');
  assert false, 'anon could call automation_updates_series';
exception when insufficient_privilege then null;
end $$;
reset role;
set local role authenticated;
do $$ begin
  perform public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC');
  assert false, 'authenticated could call automation_updates_series';
exception when insufficient_privilege then null;
end $$;
reset role;
set local role service_role;
select count(*) as service_role_rows from public.automation_updates_series(50, '2026-11-09Z', '2026-11-11Z', 'day', 'UTC');
reset role;
rollback;

\echo 'automation chart tests passed'
