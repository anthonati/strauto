-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/run_details.sql DATABASE_URL
-- Includes every earlier suite, then applies 006 twice.
\ir automation_builder.sql
\ir ../006_run_details.sql
\ir ../006_run_details.sql

begin;
do $$
declare
  mute bigint;
  rename bigint;
  other_rule bigint;
  item record;
  overview jsonb;
  recent jsonb;
  changed integer;
begin
  -- Rows recorded before 006 keep their counts and have no details.
  select * into strict item from public.automation_dashboard_v2(2);
  assert item.activities_checked = 2 and item.activities_updated = 1,
    'run details migration changed existing history';
  assert not exists (select 1 from public.automation_runs where activity_name is not null),
    'existing runs gained details';

  insert into public.athletes (id, access_token, refresh_token, expires_at, granted_scopes)
    values (5, 'test', 'test', 9999999999, 'activity:read,activity:write');
  select id into strict mute from public.automation_subscriptions where owner_id = 5;
  perform public.save_automation(5, mute, 'Quiet weights', 'mute_activity', 'WeightTraining', '', true);
  select id into strict rename from public.save_automation(5, 0, 'Name runs', 'rename_activity', 'Run', 'Easy run', true);
  select id into strict other_rule from public.automation_subscriptions where owner_id = 3 limit 1;

  -- A run that matches no rule sport, and one already in the wanted state.
  perform public.record_automation_runs_v2(5, 100, 'Lunch Ride', 'Ride', jsonb_build_array(
    jsonb_build_object('subscription_id', mute, 'checked', true, 'outcome', 'skipped', 'reason', 'sport_mismatch'),
    jsonb_build_object('subscription_id', rename, 'checked', true, 'outcome', 'skipped', 'reason', 'sport_mismatch')));
  perform public.record_automation_runs_v2(5, 101, 'Easy run', 'Run', jsonb_build_array(
    jsonb_build_object('subscription_id', rename, 'checked', true, 'outcome', 'skipped', 'reason', 'already_set')));
  select * into strict item from public.automation_runs where subscription_id = mute and activity_id = 100;
  assert item.activity_name = 'Lunch Ride' and item.activity_sport_type = 'Ride'
    and item.skip_reason = 'sport_mismatch' and item.checked and not item.updated,
    'skipped run details not saved';
  assert (select skip_reason from public.automation_runs where subscription_id = rename and activity_id = 101) = 'already_set',
    'already-set reason not saved';

  -- A failed fetch has no details and must not erase earlier ones; an
  -- applied retry clears the reason and keeps the counts at one.
  perform public.record_automation_runs_v2(5, 102, 'Morning Weights', 'WeightTraining', jsonb_build_array(
    jsonb_build_object('subscription_id', mute, 'checked', true, 'outcome', 'failed')));
  perform public.record_automation_runs_v2(5, 102, '', '', jsonb_build_array(
    jsonb_build_object('subscription_id', mute, 'checked', false, 'outcome', 'failed')));
  select * into strict item from public.automation_runs where subscription_id = mute and activity_id = 102;
  assert item.activity_name = 'Morning Weights' and item.skip_reason is null and item.outcome = 'failed',
    'failed retry erased details';
  perform public.record_automation_runs_v2(5, 102, 'Morning Weights', 'WeightTraining', jsonb_build_array(
    jsonb_build_object('subscription_id', mute, 'checked', true, 'outcome', 'applied')));
  perform public.record_automation_runs_v2(5, 102, 'Morning Weights', 'WeightTraining', jsonb_build_array(
    jsonb_build_object('subscription_id', mute, 'checked', true, 'outcome', 'skipped', 'reason', 'already_set')));
  select * into strict item from public.automation_runs where subscription_id = mute and activity_id = 102;
  assert item.outcome = 'applied' and item.updated and item.skip_reason is null,
    'duplicate delivery after an update changed its outcome';
  select * into strict item from public.automation_dashboard_v2(5) where id = mute;
  assert item.activities_checked = 2 and item.activities_updated = 1, 'details changed counts';

  -- Long titles are shortened; bad reasons and batches are refused.
  perform public.record_automation_runs_v2(5, 103, repeat('x', 400), 'Run', jsonb_build_array(
    jsonb_build_object('subscription_id', rename, 'checked', true, 'outcome', 'applied')));
  assert (select char_length(activity_name) from public.automation_runs where subscription_id = rename and activity_id = 103) = 255,
    'long title not shortened';
  begin
    perform public.record_automation_runs_v2(5, 104, 'Run', 'Run', jsonb_build_array(
      jsonb_build_object('subscription_id', rename, 'checked', true, 'outcome', 'skipped', 'reason', 'unknown')));
    raise exception 'unknown reason accepted';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.record_automation_runs_v2(5, 104, 'Run', 'Run', '{}'::jsonb);
    raise exception 'non-array batch accepted';
  exception when sqlstate 'PT400' then null; end;

  -- Another athlete's rule is ignored.
  perform public.record_automation_runs_v2(5, 105, 'Not mine', 'Run', jsonb_build_array(
    jsonb_build_object('subscription_id', other_rule, 'checked', true, 'outcome', 'skipped', 'reason', 'already_set')));
  assert not exists (select 1 from public.automation_runs where activity_id = 105),
    'cross-account run recorded';

  overview := public.automation_overview(5);
  select value into strict recent from jsonb_array_elements(overview->'recent_runs')
    where (value->>'activity_id')::bigint = 100 and (value->>'automation_id')::bigint = mute;
  assert recent->>'activity_name' = 'Lunch Ride' and recent->>'activity_sport_type' = 'Ride'
    and recent->>'skip_reason' = 'sport_mismatch' and recent->>'rule_sport_type' = 'WeightTraining'
    and recent ? 'rule_type', 'overview missing run details';
  assert not exists (select 1 from jsonb_array_elements(public.automation_overview(3)->'recent_runs') v
    where v->>'activity_name' = 'Lunch Ride'), 'overview exposed another athlete''s runs';

  -- Edits in Strava refresh every run of that activity, title and type separately.
  changed := public.update_run_activity(5, 100, 'Hill repeats', '');
  assert changed = 2, 'title edit did not reach every rule''s run';
  assert (select bool_and(activity_name = 'Hill repeats' and activity_sport_type = 'Ride')
    from public.automation_runs where activity_id = 100), 'title edit not saved or type lost';
  perform public.update_run_activity(5, 100, null, 'WeightTraining');
  select * into strict item from public.automation_runs where subscription_id = mute and activity_id = 100;
  assert item.activity_name = 'Hill repeats' and item.activity_sport_type = 'WeightTraining'
    and item.skip_reason = 'sport_mismatch' and item.outcome = 'skipped' and not item.updated,
    'type edit changed more than the details';
  assert public.update_run_activity(5, 999, 'Unknown', 'Run') = 0, 'edit created a run';
  assert public.update_run_activity(3, 100, 'Not mine', 'Run') = 0, 'another athlete edited these runs';
  assert not exists (select 1 from public.automation_runs where activity_id = 999), 'edit inserted a row';

  -- Disconnecting or deauthorizing deletes the athlete row; everything tied
  -- to the account goes with it, including work still queued for the worker.
  insert into public.activity_events (owner_id, activity_id, subscription_id, event_time)
    values (5, 106, 9, 1);
  delete from public.athletes where id = 5;
  assert not exists (select 1 from public.automation_runs where activity_name in ('Lunch Ride', 'Easy run', 'Morning Weights')),
    'disconnect kept run details';
  assert not exists (select 1 from public.automation_subscriptions where owner_id = 5), 'disconnect kept rules';
  assert not exists (select 1 from public.activity_events where owner_id = 5), 'disconnect kept queued work';
  assert exists (select 1 from public.athletes where id = 3), 'disconnect removed another athlete';
end;
$$;

set local role service_role;
select public.record_automation_runs_v2(999, 1, 'x', 'Run', '[]'::jsonb);
select public.update_run_activity(999, 1, 'x', 'Run');
reset role;
do $$
begin
  assert not has_function_privilege('anon', 'public.record_automation_runs_v2(bigint, bigint, text, text, jsonb)', 'execute'),
    'anonymous callers can record runs';
  assert not has_function_privilege('anon', 'public.update_run_activity(bigint, bigint, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.update_run_activity(bigint, bigint, text, text)', 'execute'),
    'clients can edit run details';
  assert not has_function_privilege('authenticated', 'public.automation_overview(bigint)', 'execute'),
    'signed-in database users can read overviews directly';
end;
$$;
rollback;
