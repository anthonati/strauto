-- Apply after 004_automation_chart.sql, before deploying the rule builder. Safe to rerun.
begin;

alter table public.automation_subscriptions
  add column if not exists name text not null default 'Mute weight training',
  add column if not exists sport_type text not null default 'WeightTraining',
  add column if not exists action_value text not null default '';

alter table public.automation_subscriptions
  drop constraint if exists automation_subscriptions_rule_type_check,
  drop constraint if exists automation_subscriptions_owner_id_rule_type_key,
  drop constraint if exists automation_subscriptions_definition_check;
alter table public.automation_subscriptions add constraint automation_subscriptions_definition_check check (
  char_length(btrim(name)) between 1 and 80
  and sport_type in ('*', 'Run', 'TrailRun', 'VirtualRun', 'Walk', 'Hike', 'Ride',
    'MountainBikeRide', 'GravelRide', 'EBikeRide', 'VirtualRide', 'Swim',
    'WeightTraining', 'Workout', 'Yoga', 'Pilates', 'Rowing', 'Elliptical',
    'StairStepper', 'Crossfit', 'RockClimbing', 'AlpineSki', 'NordicSki', 'Snowboard')
  and (
    (rule_type = 'mute_weight_training' and sport_type = 'WeightTraining' and action_value = '')
    or (rule_type in ('mute_activity', 'mark_commute') and action_value = '')
    or (rule_type = 'rename_activity' and char_length(btrim(action_value)) between 1 and 100)
  )
);
create unique index if not exists automation_subscriptions_legacy_mute_idx
  on public.automation_subscriptions (owner_id, rule_type) where rule_type = 'mute_weight_training';

-- Keep the previous worker and unedited mute preference working during rollout.
-- Reconnecting never recreates a deleted or converted rule.
create or replace function public.sync_mute_subscription()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.automation_subscriptions (owner_id, rule_type, enabled)
    values (new.id, 'mute_weight_training', new.mute_weight_training)
    on conflict (owner_id, rule_type) where rule_type = 'mute_weight_training' do nothing;
  else
    update public.automation_subscriptions set enabled = new.mute_weight_training
    where owner_id = new.id and rule_type = 'mute_weight_training';
  end if;
  return new;
end;
$$;
revoke all on function public.sync_mute_subscription() from public, anon, authenticated;

create or replace function public.save_automation(
  p_owner_id bigint, p_id bigint, p_name text, p_rule_type text,
  p_sport_type text, p_action_value text, p_enabled boolean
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
    or p_rule_type is null or p_rule_type not in ('mute_activity', 'rename_activity', 'mark_commute')
    or p_sport_type is null or p_action_value is null
    or (p_rule_type = 'rename_activity' and char_length(btrim(p_action_value)) not between 1 and 100)
    or (p_rule_type <> 'rename_activity' and p_action_value <> '') then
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
  if p_id = 0 then
    return query insert into public.automation_subscriptions
      (owner_id, name, rule_type, sport_type, action_value, enabled)
      values (p_owner_id, btrim(p_name), stored_type, p_sport_type, btrim(p_action_value), p_enabled)
      returning *;
  else
    return query update public.automation_subscriptions set
      name = btrim(p_name), rule_type = stored_type, sport_type = p_sport_type,
      action_value = btrim(p_action_value), enabled = p_enabled
      where id = p_id and owner_id = p_owner_id returning *;
  end if;
end;
$$;

create or replace function public.delete_automation(p_owner_id bigint, p_id bigint)
returns boolean language plpgsql security definer set search_path = public
as $$
begin
  perform 1 from public.athletes where id = p_owner_id for update;
  delete from public.automation_subscriptions where id = p_id and owner_id = p_owner_id;
  return found;
end;
$$;

create or replace function public.enqueue_activity_event(
  p_owner_id bigint, p_activity_id bigint, p_subscription_id bigint, p_event_time bigint
)
returns void language sql security definer set search_path = public
as $$
  insert into public.activity_events (owner_id, activity_id, subscription_id, event_time)
  select p_owner_id, p_activity_id, p_subscription_id, p_event_time
  where exists (select 1 from public.automation_subscriptions where owner_id = p_owner_id and enabled)
  on conflict (subscription_id, owner_id, activity_id, event_time) do nothing;
$$;

-- Retain the old dashboard RPC for the previous deployment during rollout.
create or replace function public.automation_dashboard_v2(p_owner_id bigint)
returns table (
  id bigint, rule_type text, name text, sport_type text, action_value text, enabled boolean,
  activities_checked bigint, activities_updated bigint, failed_activities bigint,
  last_run_at timestamptz, last_outcome text
)
language sql stable security definer set search_path = public
as $$
  select s.id, s.rule_type, s.name, s.sport_type, s.action_value, s.enabled,
    count(*) filter (where r.checked), count(*) filter (where r.updated),
    count(*) filter (where r.outcome = 'failed'), max(r.last_run_at),
    (array_agg(r.outcome order by r.last_run_at desc, r.activity_id desc)
      filter (where r.activity_id is not null))[1]
  from public.automation_subscriptions s
  left join public.automation_runs r on r.subscription_id = s.id
  where s.owner_id = p_owner_id
  group by s.id order by s.created_at, s.id;
$$;

-- One history request per activity, regardless of the number of enabled rules.
create or replace function public.automation_overview(p_owner_id bigint)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'automations', coalesce((select jsonb_agg(to_jsonb(d) order by d.id)
      from public.automation_dashboard_v2(p_owner_id) d), '[]'::jsonb),
    'recent_runs', coalesce((select jsonb_agg(to_jsonb(recent)) from (
      select s.id as automation_id, s.name as automation_name, r.activity_id,
        r.outcome, r.last_run_at, r.checked, r.updated
      from public.automation_runs r join public.automation_subscriptions s on s.id = r.subscription_id
      where s.owner_id = p_owner_id
      order by r.last_run_at desc, s.id, r.activity_id desc limit 20
    ) recent), '[]'::jsonb)
  );
$$;

create or replace function public.record_automation_runs(p_owner_id bigint, p_activity_id bigint, p_runs jsonb)
returns void language plpgsql security definer set search_path = public
as $$
declare run jsonb;
begin
  if jsonb_typeof(p_runs) <> 'array' or jsonb_array_length(p_runs) > 10 then
    raise sqlstate 'PT400' using message = 'Invalid run batch';
  end if;
  for run in select value from jsonb_array_elements(p_runs) loop
    perform public.record_automation_run(p_owner_id, (run->>'subscription_id')::bigint,
      p_activity_id, (run->>'checked')::boolean, run->>'outcome');
  end loop;
end;
$$;

revoke all on function public.save_automation(bigint, bigint, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.delete_automation(bigint, bigint) from public, anon, authenticated;
revoke all on function public.automation_dashboard_v2(bigint) from public, anon, authenticated;
revoke all on function public.automation_overview(bigint) from public, anon, authenticated;
revoke all on function public.record_automation_runs(bigint, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_automation(bigint, bigint, text, text, text, text, boolean) to service_role;
grant execute on function public.delete_automation(bigint, bigint) to service_role;
grant execute on function public.automation_dashboard_v2(bigint) to service_role;
grant execute on function public.automation_overview(bigint) to service_role;
grant execute on function public.record_automation_runs(bigint, bigint, jsonb) to service_role;

commit;
