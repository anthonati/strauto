-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/rule_conditions.sql DATABASE_URL
-- Includes every earlier suite. Rules created before 009 test the backfill.
\ir more_actions.sql

insert into public.athletes (id, access_token, refresh_token, expires_at, granted_scopes)
  values (7, 'test', 'test', 9999999999, 'activity:read,activity:write');
select public.save_automation_v2(7, 0, 'Second', 'mark_commute', 'Ride', '', '', false);
select public.save_automation_v2(7, 0, 'Third', 'mark_trainer', 'VirtualRide', '', '', false);

\ir ../009_rule_conditions.sql
\ir ../009_rule_conditions.sql

begin;
do $$
declare
  legacy bigint;
  second bigint;
  third bigint;
  short_rides bigint;
  long_rides bigint;
  other_rule bigint;
  item record;
  overview jsonb;
  bad jsonb;
  good jsonb;
  other_position integer;
begin
  assert not has_function_privilege('anon', 'public.save_automation_v3(bigint,bigint,text,text,text,text,text,jsonb,boolean)', 'EXECUTE'), 'anonymous save_automation_v3';
  assert not has_function_privilege('authenticated', 'public.save_automation_v3(bigint,bigint,text,text,text,text,text,jsonb,boolean)', 'EXECUTE'), 'client save_automation_v3';
  assert not has_function_privilege('authenticated', 'public.reorder_automations(bigint,bigint[])', 'EXECUTE'), 'client reorder';
  assert has_function_privilege('service_role', 'public.reorder_automations(bigint,bigint[])', 'EXECUTE'), 'server cannot reorder';

  -- Existing rules keep their creation order and have no conditions.
  select id into strict legacy from public.automation_subscriptions where owner_id = 7 and rule_type = 'mute_weight_training';
  select id into strict second from public.automation_subscriptions where owner_id = 7 and name = 'Second';
  select id into strict third from public.automation_subscriptions where owner_id = 7 and name = 'Third';
  assert (select array_agg(id order by position) from public.automation_subscriptions where owner_id = 7) = array[legacy, second, third],
    'backfilled order is not creation order';
  assert not exists (select 1 from public.automation_subscriptions where conditions <> '[]' or position is null), 'backfill left gaps';
  select * into strict item from public.automation_dashboard_v2(2);
  assert item.activities_checked = 2 and item.activities_updated = 1, 'migration changed existing history';

  -- Valid conditions.
  for good in select * from (values
    ('[]'::jsonb),
    ('[{"field":"distance","op":"gte","value":5},{"field":"distance","op":"lte","value":12.25}]'),
    ('[{"field":"distance","op":"gte","value":10},{"field":"distance","op":"lte","value":10}]'),
    ('[{"field":"moving_time","op":"gte","value":30},{"field":"moving_time","op":"lte","value":2880}]'),
    ('[{"field":"weekday","op":"in","value":[1,2,3,4,5]}]'),
    ('[{"field":"start_time","op":"between","value":["22:00","02:00"]}]'),
    ('[{"field":"trainer","op":"is","value":true},{"field":"commute","op":"is","value":false},{"field":"manual","op":"is","value":false}]'),
    ('[{"field":"device_name","op":"contains","value":"Zwift"}]')
  ) as t(c) loop
    assert public.automation_conditions_valid(good), 'valid conditions rejected: ' || good::text;
  end loop;

  -- Invalid conditions.
  for bad in select * from (values
    ('{}'::jsonb),
    ('[{"field":"distance","op":"gte"}]'),
    ('[{"field":"distance","op":"gte","value":5,"extra":1}]'),
    ('[{"field":"distance","op":"gte","value":"5"}]'),
    ('[{"field":"distance","op":"gte","value":0}]'),
    ('[{"field":"distance","op":"gte","value":1001}]'),
    ('[{"field":"distance","op":"gte","value":1.005}]'),
    ('[{"field":"distance","op":"gte","value":5},{"field":"distance","op":"gte","value":6}]'),
    ('[{"field":"distance","op":"gte","value":12},{"field":"distance","op":"lte","value":5}]'),
    ('[{"field":"moving_time","op":"gte","value":1.5}]'),
    ('[{"field":"moving_time","op":"lte","value":0}]'),
    ('[{"field":"moving_time","op":"gte","value":60},{"field":"moving_time","op":"lte","value":30}]'),
    ('[{"field":"weekday","op":"in","value":[]}]'),
    ('[{"field":"weekday","op":"in","value":[0]}]'),
    ('[{"field":"weekday","op":"in","value":[1,1]}]'),
    ('[{"field":"weekday","op":"in","value":["1"]}]'),
    ('[{"field":"start_time","op":"between","value":["7:00","09:00"]}]'),
    ('[{"field":"start_time","op":"between","value":["24:00","09:00"]}]'),
    ('[{"field":"start_time","op":"between","value":["09:00","09:00"]}]'),
    ('[{"field":"trainer","op":"is","value":"true"}]'),
    ('[{"field":"device_name","op":"contains","value":""}]'),
    ('[{"field":"device_name","op":"contains","value":" Zwift"}]'),
    ('[{"field":"name","op":"contains","value":"Zwift"}]'),
    ('[{"field":"distance","op":"gt","value":5}]'),
    ((select jsonb_agg(jsonb_build_object('field', 'weekday', 'op', 'in', 'value', jsonb_build_array(1))) from generate_series(1, 11)))
  ) as t(c) loop
    assert not public.automation_conditions_valid(bad), 'invalid conditions accepted: ' || bad::text;
    begin
      perform public.save_automation_v3(7, 0, 'Bad', 'mark_commute', 'Ride', '', '', bad, false);
      raise exception 'save accepted invalid conditions: %', bad;
    exception when sqlstate 'PT400' then null; end;
  end loop;

  -- Overlapping rules for the same field are allowed now; order decides at run time.
  select * into strict item from public.save_automation_v3(7, 0, 'Short rides', 'rename_activity', 'Ride', 'Spin', '',
    '[{"field":"distance","op":"lte","value":10}]', true);
  short_rides := item.id;
  assert item.conditions = '[{"field":"distance","op":"lte","value":10}]' and item.position = 4, 'new rule: ' || row_to_json(item)::text;
  select id into strict long_rides from public.save_automation_v3(7, 0, 'Long rides', 'rename_activity', '*', 'Big day', '',
    '[{"field":"distance","op":"gte","value":10}]', true);
  -- The previous release's save function still blocks the overlap.
  begin
    perform public.save_automation_v2(7, 0, 'Old client', 'rename_activity', 'Ride', 'Other', '', true);
    raise exception 'old save accepted an overlap';
  exception when sqlstate 'PT409' then null; end;
  -- Old saves leave conditions alone, and new rules from them go last.
  perform public.save_automation_v2(7, short_rides, 'Short rides', 'rename_activity', 'Ride', 'Spin', '', false);
  assert (select conditions from public.automation_subscriptions where id = short_rides) = '[{"field":"distance","op":"lte","value":10}]',
    'old save cleared conditions';
  select * into strict item from public.save_automation_v2(7, 0, 'Old client rule', 'mute_activity', 'Yoga', '', '', false);
  assert item.position = 6 and item.conditions = '[]', 'old-release rule position: ' || row_to_json(item)::text;
  delete from public.automation_subscriptions where id = item.id;

  -- Edits keep identity, including the legacy mute rule, and replace conditions.
  select * into strict item from public.save_automation_v3(7, legacy, 'Quiet weights', 'mute_activity', 'WeightTraining', '', '',
    '[{"field":"weekday","op":"in","value":[6,7]}]', true);
  assert item.id = legacy and item.rule_type = 'mute_weight_training' and item.position = 1, 'legacy edit';
  select * into strict item from public.save_automation_v3(7, short_rides, 'Short rides', 'rename_activity', 'Ride', 'Spin', '', '[]', true);
  assert item.conditions = '[]' and item.position = 4, 'conditions not replaced';
  select id into strict other_rule from public.automation_subscriptions where owner_id = 3 limit 1;
  begin
    perform public.save_automation_v3(7, other_rule, 'Not mine', 'mark_commute', 'Ride', '', '', '[]', false);
    raise exception 'cross-account edit accepted';
  exception when sqlstate 'PT404' then null; end;

  -- Reordering needs the complete current list.
  select position into strict other_position from public.automation_subscriptions where id = other_rule;
  perform public.reorder_automations(7, array[long_rides, short_rides, legacy, third, second]);
  overview := public.automation_overview(7);
  assert (select array_agg((a->>'id')::bigint order by ord) from jsonb_array_elements(overview->'automations') with ordinality as t(a, ord))
    = array[long_rides, short_rides, legacy, third, second], 'overview not in the new order: ' || (overview->'automations')::text;
  assert (select a->'conditions' from jsonb_array_elements(overview->'automations') a where (a->>'id')::bigint = legacy)
    = '[{"field":"weekday","op":"in","value":[6,7]}]', 'overview lacks conditions';
  assert (select count(*) from jsonb_array_elements(overview->'automations') a where a ? 'action_label' and a ? 'activities_checked') = 5,
    'overview lost fields';
  for bad in select * from (values
    (to_jsonb(array[long_rides, short_rides, legacy, third])),
    (to_jsonb(array[long_rides, short_rides, legacy, third, second, second])),
    (to_jsonb(array[long_rides, short_rides, legacy, third, other_rule]))
  ) as t(ids) loop
    begin
      perform public.reorder_automations(7, array(select (x #>> '{}')::bigint from jsonb_array_elements(bad) x));
      raise exception 'stale reorder accepted: %', bad;
    exception when sqlstate 'PT409' then null; end;
  end loop;
  begin
    perform public.reorder_automations(7, null);
    raise exception 'null reorder accepted';
  exception when sqlstate 'PT409' then null; end;
  assert (select position from public.automation_subscriptions where id = other_rule) = other_position, 'reorder touched another account';

  -- The new skip reasons are recorded; unknown ones are still refused.
  perform public.record_automation_runs_v2(7, 900, 'Lunch Ride', 'Ride', jsonb_build_array(
    jsonb_build_object('subscription_id', long_rides, 'checked', true, 'outcome', 'skipped', 'reason', 'condition_mismatch'),
    jsonb_build_object('subscription_id', short_rides, 'checked', true, 'outcome', 'skipped', 'reason', 'overridden')));
  assert (select array_agg(skip_reason order by skip_reason) from public.automation_runs where activity_id = 900 and subscription_id in (long_rides, short_rides))
    = array['condition_mismatch', 'overridden'], 'new reasons not saved';
  begin
    perform public.record_automation_runs_v2(7, 901, 'x', 'Ride', jsonb_build_array(
      jsonb_build_object('subscription_id', long_rides, 'checked', true, 'outcome', 'skipped', 'reason', 'made_up')));
    raise exception 'unknown reason accepted';
  exception when sqlstate 'PT400' then null; end;

  -- The table refuses invalid conditions however they are written.
  begin
    update public.automation_subscriptions set conditions = '[{"field":"distance","op":"gte","value":-1}]' where id = legacy;
    raise exception 'constraint allowed invalid conditions';
  exception when check_violation then null; end;
end;
$$;
rollback;
