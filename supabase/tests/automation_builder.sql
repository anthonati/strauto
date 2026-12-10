-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/automation_builder.sql DATABASE_URL
-- Includes every earlier suite, then applies 005 twice.
\ir automation_chart.sql
\ir ../005_automation_builder.sql
\ir ../005_automation_builder.sql

begin;
do $$
declare
  legacy bigint;
  renamed bigint;
  commute bigint;
  other_rule bigint;
  item record;
  overview jsonb;
  function_name text;
begin
  select * into strict item from public.automation_dashboard_v2(2);
  assert item.activities_checked = 2 and item.activities_updated = 1 and not item.enabled,
    'builder migration lost existing history or opt-in';

  insert into public.athletes (id, access_token, refresh_token, expires_at, granted_scopes)
    values (4, 'test', 'test', 9999999999, 'activity:read,activity:write');
  select id into strict legacy from public.automation_subscriptions where owner_id = 4;
  select id into strict other_rule from public.automation_subscriptions where owner_id = 3;
  select * into strict item from public.save_automation(4, legacy, 'Quiet weights', 'mute_activity', 'WeightTraining', '', true);
  assert item.id = legacy and item.rule_type = 'mute_weight_training' and item.enabled,
    'existing rule identity or rollout compatibility changed';

  begin
    perform public.save_automation(4, 0, 'Overlap', 'mute_activity', '*', '', true);
    raise exception 'overlap accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.save_automation(4, other_rule, 'Not mine', 'mute_activity', 'Run', '', false);
    raise exception 'cross-account edit accepted';
  exception when sqlstate 'PT404' then null; end;
  assert not public.delete_automation(4, other_rule), 'cross-account deletion accepted';
  begin
    perform public.save_automation(4, 0, 'Bad type', 'unknown', 'Run', '', false);
    raise exception 'unsupported action accepted';
  exception when sqlstate 'PT400' then null; end;
  begin
    perform public.save_automation(4, 0, 'Bad sport', 'mute_activity', 'invalid', '', false);
    raise exception 'unsupported sport accepted';
  exception when check_violation then null; end;
  begin
    perform public.save_automation(4, 0, 'Blank title', 'rename_activity', 'Run', '  ', true);
    raise exception 'blank rename accepted';
  exception when sqlstate 'PT400' then null; end;

  select id into strict renamed from public.save_automation(4, 0, 'Name runs', 'rename_activity', 'Run', 'Morning miles', true);
  select id into strict commute from public.save_automation(4, 0, 'Bike commute', 'mark_commute', 'Ride', '', true);
  perform public.save_automation(4, 0, 'Quiet ride', 'mute_activity', 'Ride', '', true);
  perform public.save_automation(4, 0, 'Paused overlapping title', 'rename_activity', '*', 'Another title', false);
  begin
    perform public.save_automation(4, 0, 'Conflicting title', 'rename_activity', '*', 'Another title', true);
    raise exception 'overlapping title accepted';
  exception when sqlstate 'PT409' then null; end;

  perform public.record_automation_runs(4, 501, jsonb_build_array(
    jsonb_build_object('subscription_id', legacy, 'checked', true, 'outcome', 'applied'),
    jsonb_build_object('subscription_id', renamed, 'checked', true, 'outcome', 'skipped')));
  perform public.record_automation_runs(4, 501, jsonb_build_array(
    jsonb_build_object('subscription_id', legacy, 'checked', false, 'outcome', 'failed'),
    jsonb_build_object('subscription_id', renamed, 'checked', true, 'outcome', 'skipped')));
  perform public.record_automation_runs(4, 502, jsonb_build_array(
    jsonb_build_object('subscription_id', other_rule, 'checked', true, 'outcome', 'applied')));
  overview := public.automation_overview(4);
  assert jsonb_array_length(overview->'recent_runs') = 2, 'duplicate retries inflated recent runs';
  assert not exists (select 1 from public.automation_runs where subscription_id = other_rule), 'cross-account batch history write';
  select * into strict item from public.automation_dashboard_v2(4) where id = legacy;
  assert item.activities_checked = 1 and item.activities_updated = 1 and item.last_outcome = 'applied',
    'retry lost confirmed counts';
  assert jsonb_array_length(public.automation_overview(3)->'recent_runs') = 0, 'recent runs leaked across accounts';
  assert jsonb_array_length(public.automation_overview(-1)->'automations') = 0, 'missing account overview is not empty';

  -- Editing and pausing preserve the same history, including the legacy rule.
  perform public.save_automation(4, legacy, 'Quiet yoga', 'mute_activity', 'Yoga', '', false);
  select * into strict item from public.automation_dashboard_v2(4) where id = legacy;
  assert item.rule_type = 'mute_activity' and item.sport_type = 'Yoga' and not item.enabled
    and item.activities_updated = 1, 'edit or pause lost history';
  assert public.delete_automation(4, legacy), 'owned deletion failed';
  assert not exists (select 1 from public.automation_runs where subscription_id = legacy), 'deleted rule retained history';
  update public.athletes set access_token = 'reconnected', mute_weight_training = false where id = 4;
  assert not exists (select 1 from public.automation_subscriptions where owner_id = 4 and rule_type = 'mute_weight_training'),
    'reconnect resurrected a deleted or converted default rule';

  update public.automation_subscriptions set enabled = false where owner_id = 4;
  perform public.enqueue_activity_event(4, 503, 9, 1);
  assert not exists (select 1 from public.activity_events where owner_id = 4), 'paused account queued work';
  perform public.save_automation(4, commute, 'Bike commute', 'mark_commute', 'Ride', '', true);
  perform public.enqueue_activity_event(4, 504, 9, 1);
  assert exists (select 1 from public.activity_events where owner_id = 4), 'custom rule did not enqueue';

  while (select count(*) from public.automation_subscriptions where owner_id = 4) < 10 loop
    perform public.save_automation(4, 0, 'Paused template', 'mute_activity', 'Swim', '', false);
  end loop;
  begin
    perform public.save_automation(4, 0, 'Over limit', 'mute_activity', 'Walk', '', false);
    raise exception 'rule limit bypassed';
  exception when sqlstate 'PT422' then null; end;

  -- Newest twenty unique activity/rule results; counts remain lifetime totals.
  for activity_id in 600..624 loop
    perform public.record_automation_run(4, commute, activity_id, true, 'applied');
  end loop;
  overview := public.automation_overview(4);
  assert jsonb_array_length(overview->'recent_runs') = 20, 'recent feed was not bounded';
  select * into strict item from public.automation_dashboard_v2(4) where id = commute;
  assert item.activities_updated = 25, 'feed limit affected lifetime counts';

  foreach function_name in array array[
    'public.save_automation(bigint,bigint,text,text,text,text,boolean)',
    'public.delete_automation(bigint,bigint)', 'public.automation_dashboard_v2(bigint)',
    'public.automation_overview(bigint)', 'public.record_automation_runs(bigint,bigint,jsonb)'
  ] loop
    assert not has_function_privilege('anon', function_name, 'EXECUTE'), 'anonymous builder access';
    assert not has_function_privilege('authenticated', function_name, 'EXECUTE'), 'direct client builder access';
    assert has_function_privilege('service_role', function_name, 'EXECUTE'), 'server builder access missing';
  end loop;
end;
$$;
set local role service_role;
select jsonb_array_length(public.automation_overview(4)->'automations') as rule_count;
reset role;
rollback;

\echo 'automation builder tests passed'
