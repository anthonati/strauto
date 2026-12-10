-- Apply after 005_automation_builder.sql, before deploying the release that
-- records run details. Additive: the previous release keeps working because
-- the earlier recording functions are unchanged and the new columns are nullable.
begin;

-- Enough context to recognize an activity in recent runs without opening
-- Strava: its title and sport type when it was checked, and why a rule
-- made no change. Activity descriptions and tokens are still never stored.
alter table public.automation_runs
  add column if not exists activity_name text,
  add column if not exists activity_sport_type text,
  add column if not exists skip_reason text;

alter table public.automation_runs drop constraint if exists automation_runs_details_check;
alter table public.automation_runs add constraint automation_runs_details_check check (
  (activity_name is null or char_length(activity_name) <= 255)
  and (activity_sport_type is null or char_length(activity_sport_type) <= 64)
  and (skip_reason is null or (outcome = 'skipped' and skip_reason in ('sport_mismatch', 'already_set')))
);

-- Records a batch through record_automation_run, so counting and retry rules
-- stay in one place, then saves the activity details on the same rows.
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
    if reason is not null and reason not in ('sport_mismatch', 'already_set') then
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

-- Keeps saved details current when the athlete edits an activity in Strava.
-- Fed by Strava's activity update webhook, so it costs no API calls. It only
-- changes runs that already exist and never re-runs rules. A skip reason
-- still describes the activity as it was when the rule checked it.
create or replace function public.update_run_activity(
  p_owner_id bigint, p_activity_id bigint, p_activity_name text, p_activity_sport_type text
)
returns integer language sql security definer set search_path = public
as $$
  with changed as (
    update public.automation_runs r set
      activity_name = coalesce(left(nullif(btrim(p_activity_name), ''), 255), r.activity_name),
      activity_sport_type = coalesce(left(nullif(btrim(p_activity_sport_type), ''), 64), r.activity_sport_type)
    from public.automation_subscriptions s
    where s.id = r.subscription_id and s.owner_id = p_owner_id and r.activity_id = p_activity_id
    returning 1
  )
  select count(*)::integer from changed;
$$;

-- Same shape as 005 plus the run details and the rule they were checked against.
create or replace function public.automation_overview(p_owner_id bigint)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object(
    'automations', coalesce((select jsonb_agg(to_jsonb(d) order by d.id)
      from public.automation_dashboard_v2(p_owner_id) d), '[]'::jsonb),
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

revoke all on function public.record_automation_runs_v2(bigint, bigint, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_overview(bigint) from public, anon, authenticated;
revoke all on function public.update_run_activity(bigint, bigint, text, text) from public, anon, authenticated;
grant execute on function public.update_run_activity(bigint, bigint, text, text) to service_role;
grant execute on function public.record_automation_runs_v2(bigint, bigint, text, text, jsonb) to service_role;
grant execute on function public.automation_overview(bigint) to service_role;

commit;
