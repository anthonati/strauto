-- Apply after 008_more_actions.sql, before deploying the release with rule
-- conditions. Safe to rerun. The previous release keeps working: its save
-- functions, run recording and dashboard reads are unchanged or compatible.
begin;

-- Conditions are a list of {field, op, value}; all must match, on top of the
-- activity type. Distances are miles and moving times whole minutes, as the
-- athlete enters them. Start times compare with the activity's local start.
create or replace function public.automation_conditions_valid(c jsonb)
returns boolean language plpgsql immutable set search_path = public
as $$
declare
  item jsonb;
  v jsonb;
  k text;
  seen text[] := '{}';
  n numeric;
  min_distance numeric;
  max_distance numeric;
  min_time numeric;
  max_time numeric;
begin
  if c is null or jsonb_typeof(c) <> 'array' or jsonb_array_length(c) > 10 then
    return false;
  end if;
  for item in select value from jsonb_array_elements(c) loop
    if jsonb_typeof(item) <> 'object' or not (item ? 'field' and item ? 'op' and item ? 'value')
      or (select count(*) from jsonb_object_keys(item)) <> 3 then
      return false;
    end if;
    k := (item->>'field') || ':' || (item->>'op');
    if k = any(seen) then return false; end if;
    seen := seen || k;
    v := item->'value';
    if k in ('distance:gte', 'distance:lte', 'moving_time:gte', 'moving_time:lte') then
      if jsonb_typeof(v) <> 'number' then return false; end if;
      n := (v #>> '{}')::numeric;
      if k like 'distance:%' and (n <= 0 or n > 1000 or n <> round(n, 2)) then return false; end if;
      if k like 'moving_time:%' and (n < 1 or n > 2880 or n <> trunc(n)) then return false; end if;
      case k
        when 'distance:gte' then min_distance := n;
        when 'distance:lte' then max_distance := n;
        when 'moving_time:gte' then min_time := n;
        else max_time := n;
      end case;
    elsif k = 'weekday:in' then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not between 1 and 7
        or exists (select 1 from jsonb_array_elements(v) d
                   where jsonb_typeof(d) <> 'number' or (d #>> '{}') !~ '^[1-7]$')
        or (select count(distinct d #>> '{}') from jsonb_array_elements(v) d) <> jsonb_array_length(v) then
        return false;
      end if;
    elsif k = 'start_time:between' then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 2
        or (v->>0) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or (v->>1) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        or v->>0 = v->>1 then
        return false;
      end if;
    elsif k in ('trainer:is', 'commute:is', 'manual:is') then
      if jsonb_typeof(v) <> 'boolean' then return false; end if;
    elsif k = 'device_name:contains' then
      if jsonb_typeof(v) <> 'string' or char_length(btrim(v #>> '{}')) not between 1 and 60
        or v #>> '{}' <> btrim(v #>> '{}') then
        return false;
      end if;
    else
      return false;
    end if;
  end loop;
  return (min_distance is null or max_distance is null or min_distance <= max_distance)
    and (min_time is null or max_time is null or min_time <= max_time);
end;
$$;

alter table public.automation_subscriptions
  add column if not exists conditions jsonb not null default '[]',
  add column if not exists position integer;
alter table public.automation_subscriptions drop constraint if exists automation_subscriptions_conditions_check;
alter table public.automation_subscriptions add constraint automation_subscriptions_conditions_check
  check (public.automation_conditions_valid(conditions));

-- Rules run in the order the athlete sees. Existing rules keep their current
-- order (creation time); new rules, from either release, go last.
update public.automation_subscriptions s set position = ordered.n
from (
  select id, row_number() over (partition by owner_id order by created_at, id) as n
  from public.automation_subscriptions
) ordered
where s.id = ordered.id and s.position is null;

create or replace function public.set_automation_position()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.position is null then
    select coalesce(max(position), 0) + 1 into new.position
    from public.automation_subscriptions where owner_id = new.owner_id;
  end if;
  return new;
end;
$$;
revoke all on function public.set_automation_position() from public, anon, authenticated;
drop trigger if exists set_automation_position on public.automation_subscriptions;
create trigger set_automation_position before insert on public.automation_subscriptions
for each row execute function public.set_automation_position();

-- Two new reasons a rule made no change: its conditions did not match, or an
-- earlier rule set the same field to something else.
alter table public.automation_runs drop constraint if exists automation_runs_details_check;
alter table public.automation_runs add constraint automation_runs_details_check check (
  (activity_name is null or char_length(activity_name) <= 255)
  and (activity_sport_type is null or char_length(activity_sport_type) <= 64)
  and (skip_reason is null or (outcome = 'skipped'
    and skip_reason in ('sport_mismatch', 'already_set', 'condition_mismatch', 'overridden')))
);

-- As in 006, accepting the new reasons.
create or replace function public.record_automation_runs_v2(
  p_owner_id bigint, p_activity_id bigint, p_activity_name text,
  p_activity_sport_type text, p_runs jsonb
)
returns void language plpgsql security definer set search_path = public
as $$
declare
  run jsonb;
  reason text;
begin
  if jsonb_typeof(p_runs) <> 'array' or jsonb_array_length(p_runs) > 10 then
    raise sqlstate 'PT400' using message = 'Invalid run batch';
  end if;
  for run in select value from jsonb_array_elements(p_runs) loop
    reason := nullif(run->>'reason', '');
    if reason is not null and reason not in ('sport_mismatch', 'already_set', 'condition_mismatch', 'overridden') then
      raise sqlstate 'PT400' using message = 'Invalid skip reason';
    end if;
    perform public.record_automation_run(p_owner_id, (run->>'subscription_id')::bigint,
      p_activity_id, (run->>'checked')::boolean, run->>'outcome');
    update public.automation_runs r set
      activity_name = coalesce(left(nullif(btrim(p_activity_name), ''), 255), r.activity_name),
      activity_sport_type = coalesce(left(nullif(btrim(p_activity_sport_type), ''), 64), r.activity_sport_type),
      skip_reason = case when r.outcome = 'skipped' then reason end
    from public.automation_subscriptions s
    where s.id = r.subscription_id and s.owner_id = p_owner_id
      and r.subscription_id = (run->>'subscription_id')::bigint and r.activity_id = p_activity_id;
  end loop;
end;
$$;

-- As save_automation_v2, plus conditions, and without the overlap check:
-- overlapping rules are allowed and resolved by order when they run.
create or replace function public.save_automation_v3(
  p_owner_id bigint, p_id bigint, p_name text, p_rule_type text, p_sport_type text,
  p_action_value text, p_action_label text, p_conditions jsonb, p_enabled boolean
)
returns setof public.automation_subscriptions
language plpgsql security definer set search_path = public
as $$
declare
  stored_type text := p_rule_type;
begin
  -- Serialize edits for this owner so concurrent requests cannot bypass the limit.
  perform 1 from public.athletes where id = p_owner_id for update;
  if not found then raise sqlstate 'PT404' using message = 'Account not found'; end if;
  if p_id is null or p_id < 0 or p_enabled is null
    or p_name is null or char_length(btrim(p_name)) not between 1 and 80
    or p_rule_type is null or p_rule_type not in ('mute_activity', 'rename_activity', 'mark_commute',
      'set_sport_type', 'mark_trainer', 'set_gear')
    or p_sport_type is null or p_action_value is null or p_action_label is null
    or not public.automation_conditions_valid(p_conditions)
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
  -- The table constraints reject any other invalid value (sport targets, gear IDs).
  begin
    if p_id = 0 then
      return query insert into public.automation_subscriptions
        (owner_id, name, rule_type, sport_type, action_value, action_label, conditions, enabled)
        values (p_owner_id, btrim(p_name), stored_type, p_sport_type, btrim(p_action_value),
          btrim(p_action_label), p_conditions, p_enabled)
        returning *;
    else
      return query update public.automation_subscriptions set
        name = btrim(p_name), rule_type = stored_type, sport_type = p_sport_type,
        action_value = btrim(p_action_value), action_label = btrim(p_action_label),
        conditions = p_conditions, enabled = p_enabled
        where id = p_id and owner_id = p_owner_id returning *;
    end if;
  exception when check_violation then
    raise sqlstate 'PT400' using message = 'Invalid automation';
  end;
end;
$$;

-- Sets the order of all of an athlete's rules. p_ids must list each of their
-- rules exactly once, so a stale page cannot drop or duplicate a rule.
create or replace function public.reorder_automations(p_owner_id bigint, p_ids bigint[])
returns void language plpgsql security definer set search_path = public
as $$
begin
  perform 1 from public.athletes where id = p_owner_id for update;
  if not found then raise sqlstate 'PT404' using message = 'Account not found'; end if;
  if p_ids is null or cardinality(p_ids) <> (select count(distinct x) from unnest(p_ids) x)
    or (select coalesce(array_agg(id order by id), '{}') from public.automation_subscriptions where owner_id = p_owner_id)
      <> (select coalesce(array_agg(x order by x), '{}') from unnest(p_ids) x) then
    raise sqlstate 'PT409' using message = 'Automation list changed';
  end if;
  update public.automation_subscriptions s set position = o.n
  from unnest(p_ids) with ordinality as o(id, n)
  where s.id = o.id and s.owner_id = p_owner_id;
end;
$$;

-- Same shape as 008, in the athlete's order, with each rule's conditions.
create or replace function public.automation_overview(p_owner_id bigint)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'automations', coalesce((select jsonb_agg(to_jsonb(d) || jsonb_build_object(
        'action_label', s.action_label, 'conditions', s.conditions, 'position', s.position)
        order by s.position, s.created_at, s.id)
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

-- automation_conditions_valid stays callable: the table constraint runs it as
-- whichever role writes a rule, and it only inspects its argument.
revoke all on function public.save_automation_v3(bigint, bigint, text, text, text, text, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.reorder_automations(bigint, bigint[]) from public, anon, authenticated;
revoke all on function public.record_automation_runs_v2(bigint, bigint, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_overview(bigint) from public, anon, authenticated;
grant execute on function public.save_automation_v3(bigint, bigint, text, text, text, text, text, jsonb, boolean) to service_role;
grant execute on function public.reorder_automations(bigint, bigint[]) to service_role;
grant execute on function public.record_automation_runs_v2(bigint, bigint, text, text, jsonb) to service_role;
grant execute on function public.automation_overview(bigint) to service_role;

commit;
