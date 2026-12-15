-- Run only in a fresh, disposable PostgreSQL database with role creation rights:
-- psql -v ON_ERROR_STOP=1 -f supabase/tests/more_actions.sql DATABASE_URL
-- Includes every earlier suite, then applies 008 twice.
\ir service_health.sql
\ir ../008_more_actions.sql
\ir ../008_more_actions.sql

begin;
do $$
declare
  legacy bigint;
  sport bigint;
  gear bigint;
  other_rule bigint;
  item record;
  overview jsonb;
  bad record;
begin
  assert not has_function_privilege('anon', 'public.save_automation_v2(bigint,bigint,text,text,text,text,text,boolean)', 'EXECUTE'), 'anonymous save_automation_v2';
  assert not has_function_privilege('authenticated', 'public.save_automation_v2(bigint,bigint,text,text,text,text,text,boolean)', 'EXECUTE'), 'client save_automation_v2';
  assert has_function_privilege('service_role', 'public.save_automation_v2(bigint,bigint,text,text,text,text,text,boolean)', 'EXECUTE'), 'server cannot save';

  -- Existing rules gain an empty label and keep their history.
  select * into strict item from public.automation_dashboard_v2(2);
  assert item.activities_checked = 2 and item.activities_updated = 1, 'migration changed existing history';
  assert not exists (select 1 from public.automation_subscriptions where action_label <> ''), 'existing rules gained labels';

  insert into public.athletes (id, access_token, refresh_token, expires_at, granted_scopes)
    values (6, 'test', 'test', 9999999999, 'activity:read,activity:write');
  select id into strict legacy from public.automation_subscriptions where owner_id = 6;
  select id into strict other_rule from public.automation_subscriptions where owner_id = 3 limit 1;

  -- The previous release's save function still refuses the new actions.
  begin
    perform public.save_automation(6, 0, 'Old client', 'mark_trainer', 'Ride', '', false);
    raise exception 'old save accepted a new action';
  exception when sqlstate 'PT400' then null; end;

  -- Invalid definitions all fail as PT400, so the API answers 400.
  for bad in select * from (values
    ('set_sport_type', 'Run', 'Run', ''),            -- target equals condition
    ('set_sport_type', 'Run', '*', ''),              -- "any" is not a sport
    ('set_sport_type', 'Run', 'Kitesurf', ''),       -- not in the supported list
    ('set_sport_type', 'Run', '', ''),
    ('mark_trainer', 'Ride', 'yes', ''),
    ('mark_trainer', 'Ride', '', 'Label'),           -- labels are for gear only
    ('rename_activity', 'Run', 'Easy', 'Label'),
    ('set_gear', 'Ride', 'b123', ''),                -- gear needs its name
    ('set_gear', 'Ride', 'b-1 23', 'Road bike'),     -- not a gear ID
    ('set_gear', 'Ride', '', 'Road bike'),
    ('set_gear', 'Ride', 'b123', repeat('x', 101)),
    ('unknown', 'Ride', '', '')
  ) as t(rule_type, sport_type, action_value, action_label) loop
    begin
      perform public.save_automation_v2(6, 0, 'Bad', bad.rule_type, bad.sport_type, bad.action_value, bad.action_label, false);
      raise exception 'invalid definition accepted: %', row_to_json(bad);
    exception when sqlstate 'PT400' then null; end;
  end loop;

  select * into strict item from public.save_automation_v2(6, 0, ' Trail days ', 'set_sport_type', 'Run', 'TrailRun', '', true);
  sport := item.id;
  assert item.name = 'Trail days' and item.action_value = 'TrailRun' and item.action_label = '', 'sport rule saved wrongly';
  begin
    perform public.save_automation_v2(6, 0, 'Overlap', 'set_sport_type', '*', 'Hike', '', true);
    raise exception 'overlapping sport change accepted';
  exception when sqlstate 'PT409' then null; end;
  perform public.save_automation_v2(6, 0, 'Rides indoors', 'set_sport_type', 'Ride', 'VirtualRide', '', true);
  perform public.save_automation_v2(6, 0, 'Trainer rides', 'mark_trainer', 'VirtualRide', '', '', true);
  begin
    perform public.save_automation_v2(6, 0, 'Trainer all', 'mark_trainer', '*', '', '', true);
    raise exception 'overlapping trainer rule accepted';
  exception when sqlstate 'PT409' then null; end;

  select * into strict item from public.save_automation_v2(6, 0, 'Road bike', 'set_gear', 'Ride', 'b1234567', ' Trek Domane ', true);
  gear := item.id;
  assert item.action_value = 'b1234567' and item.action_label = 'Trek Domane', 'gear rule saved wrongly';
  begin
    perform public.save_automation_v2(6, 0, 'Other bike', 'set_gear', '*', 'b7654321', 'Gravel bike', true);
    raise exception 'overlapping gear rule accepted';
  exception when sqlstate 'PT409' then null; end;

  -- Switching a gear rule to another action must drop its label.
  begin
    perform public.save_automation_v2(6, gear, 'Road bike', 'mark_commute', 'Ride', '', 'Trek Domane', true);
    raise exception 'label kept on a non-gear rule';
  exception when sqlstate 'PT400' then null; end;
  select * into strict item from public.save_automation_v2(6, gear, 'Shoes', 'set_gear', 'Run', 'g42', 'Pegasus', false);
  assert item.id = gear and item.sport_type = 'Run' and item.action_label = 'Pegasus' and not item.enabled, 'gear rule edit';

  -- The legacy rule keeps its identity through the new save function.
  select * into strict item from public.save_automation_v2(6, legacy, 'Quiet weights', 'mute_activity', 'WeightTraining', '', '', true);
  assert item.id = legacy and item.rule_type = 'mute_weight_training', 'legacy rule identity changed';

  begin
    perform public.save_automation_v2(6, other_rule, 'Not mine', 'mark_trainer', 'Ride', '', '', false);
    raise exception 'cross-account edit accepted';
  exception when sqlstate 'PT404' then null; end;

  overview := public.automation_overview(6);
  assert jsonb_array_length(overview->'automations') = 5, 'overview rule count: ' || overview::text;
  assert (select a->>'action_label' from jsonb_array_elements(overview->'automations') a where (a->>'id')::bigint = gear) = 'Pegasus',
    'overview lacks the gear label';
  assert (select a->>'action_label' from jsonb_array_elements(overview->'automations') a where (a->>'id')::bigint = sport) = '',
    'overview label for a sport rule';
  assert (select count(*) from jsonb_array_elements(overview->'automations') a where a ? 'activities_checked' and a ? 'last_outcome') = 5,
    'overview lost dashboard fields';

  -- The table itself refuses a label outside gear rules, whatever writes it.
  begin
    update public.automation_subscriptions set action_label = 'x' where id = sport;
    raise exception 'constraint allowed a label on a sport rule';
  exception when check_violation then null; end;
end;
$$;
rollback;
