-- Apply after 007_service_health.sql, before deploying the release with the
-- new actions. Safe to rerun. The previous release keeps working: its
-- save_automation still accepts only the original three actions.
begin;

-- The display name of the chosen gear, filled in by the server from Strava.
alter table public.automation_subscriptions
  add column if not exists action_label text not null default '';

alter table public.automation_subscriptions
  drop constraint if exists automation_subscriptions_definition_check;
alter table public.automation_subscriptions add constraint automation_subscriptions_definition_check check (
  char_length(btrim(name)) between 1 and 80
  and sport_type in ('*', 'Run', 'TrailRun', 'VirtualRun', 'Walk', 'Hike', 'Ride',
    'MountainBikeRide', 'GravelRide', 'EBikeRide', 'VirtualRide', 'Swim',
    'WeightTraining', 'Workout', 'Yoga', 'Pilates', 'Rowing', 'Elliptical',
    'StairStepper', 'Crossfit', 'RockClimbing', 'AlpineSki', 'NordicSki', 'Snowboard')
  and char_length(action_label) <= 100
  and (action_label = '' or rule_type = 'set_gear')
  and (
    (rule_type = 'mute_weight_training' and sport_type = 'WeightTraining' and action_value = '')
    or (rule_type in ('mute_activity', 'mark_commute', 'mark_trainer') and action_value = '')
    or (rule_type = 'rename_activity' and char_length(btrim(action_value)) between 1 and 100)
    or (rule_type = 'set_sport_type' and action_value <> sport_type and action_value in ('Run', 'TrailRun',
      'VirtualRun', 'Walk', 'Hike', 'Ride', 'MountainBikeRide', 'GravelRide', 'EBikeRide', 'VirtualRide',
      'Swim', 'WeightTraining', 'Workout', 'Yoga', 'Pilates', 'Rowing', 'Elliptical', 'StairStepper',
      'Crossfit', 'RockClimbing', 'AlpineSki', 'NordicSki', 'Snowboard'))
    or (rule_type = 'set_gear' and action_value ~ '^[A-Za-z0-9]{1,40}$')
  )
);

-- As save_automation in 005, plus the new actions and the gear label. The
-- server checks that gear belongs to the athlete before calling this.
create or replace function public.save_automation_v2(
  p_owner_id bigint, p_id bigint, p_name text, p_rule_type text,
  p_sport_type text, p_action_value text, p_action_label text, p_enabled boolean
)
returns setof public.automation_subscriptions
language plpgsql security definer set search_path = public
as $$
declare
  stored_type text := p_rule_type;
begin
  -- Serialize edits for this owner so concurrent requests cannot bypass limits
  -- or enable two rules that target the same field on overlapping activities.
  perform 1 from public.athletes where id = p_owner_id for update;
  if not found then raise sqlstate 'PT404' using message = 'Account not found'; end if;
  if p_id is null or p_id < 0 or p_enabled is null
    or p_name is null or char_length(btrim(p_name)) not between 1 and 80
    or p_rule_type is null or p_rule_type not in ('mute_activity', 'rename_activity', 'mark_commute',
      'set_sport_type', 'mark_trainer', 'set_gear')
    or p_sport_type is null or p_action_value is null or p_action_label is null
    or (p_rule_type = 'rename_activity' and char_length(btrim(p_action_value)) not between 1 and 100)
    or (p_rule_type in ('mute_activity', 'mark_commute', 'mark_trainer') and p_action_value <> '')
    or (p_rule_type = 'set_gear' and char_length(btrim(p_action_label)) not between 1 and 100)
    or (p_rule_type <> 'set_gear' and p_action_label <> '') then
    raise sqlstate 'PT400' using message = 'Invalid automation';
  end if;
  if p_id > 0 then
    perform 1 from public.automation_subscriptions where id = p_id and owner_id = p_owner_id;
    if not found then raise sqlstate 'PT404' using message = 'Automation not found'; end if;
    if p_rule_type = 'mute_activity' and p_sport_type = 'WeightTraining'
      and exists (select 1 from public.automation_subscriptions where id = p_id and rule_type = 'mute_weight_training') then
      stored_type := 'mute_weight_training';
    end if;
  elsif (select count(*) from public.automation_subscriptions where owner_id = p_owner_id) >= 10 then
    raise sqlstate 'PT422' using message = 'Automation limit reached';
  end if;
  if p_enabled and exists (
    select 1 from public.automation_subscriptions s
    where s.owner_id = p_owner_id and s.id <> p_id and s.enabled
      and (case when s.rule_type = 'mute_weight_training' then 'mute_activity' else s.rule_type end) = p_rule_type
      and (s.sport_type = p_sport_type or s.sport_type = '*' or p_sport_type = '*')
  ) then
    raise sqlstate 'PT409' using message = 'Overlapping automation';
  end if;
  -- The table constraint rejects any other invalid value (sport targets, gear IDs).
  begin
    if p_id = 0 then
      return query insert into public.automation_subscriptions
        (owner_id, name, rule_type, sport_type, action_value, action_label, enabled)
        values (p_owner_id, btrim(p_name), stored_type, p_sport_type, btrim(p_action_value), btrim(p_action_label), p_enabled)
        returning *;
    else
      return query update public.automation_subscriptions set
        name = btrim(p_name), rule_type = stored_type, sport_type = p_sport_type,
        action_value = btrim(p_action_value), action_label = btrim(p_action_label), enabled = p_enabled
        where id = p_id and owner_id = p_owner_id returning *;
    end if;
  exception when check_violation then
    raise sqlstate 'PT400' using message = 'Invalid automation';
  end;
end;
$$;

-- Same shape as 006, with each rule's gear label.
create or replace function public.automation_overview(p_owner_id bigint)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'automations', coalesce((select jsonb_agg(to_jsonb(d) || jsonb_build_object('action_label', s.action_label) order by d.id)
      from public.automation_dashboard_v2(p_owner_id) d
      join public.automation_subscriptions s on s.id = d.id), '[]'::jsonb),
    'recent_runs', coalesce((select jsonb_agg(to_jsonb(recent)) from (
      select s.id as automation_id, s.name as automation_name, s.rule_type,
        s.sport_type as rule_sport_type, r.activity_id, r.outcome, r.last_run_at,
        r.checked, r.updated, r.activity_name, r.activity_sport_type, r.skip_reason
      from public.automation_runs r join public.automation_subscriptions s on s.id = r.subscription_id
      where s.owner_id = p_owner_id
      order by r.last_run_at desc, s.id, r.activity_id desc limit 20
    ) recent), '[]'::jsonb)
  );
$$;

revoke all on function public.save_automation_v2(bigint, bigint, text, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.automation_overview(bigint) from public, anon, authenticated;
grant execute on function public.save_automation_v2(bigint, bigint, text, text, text, text, text, boolean) to service_role;
grant execute on function public.automation_overview(bigint) to service_role;

commit;
