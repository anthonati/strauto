-- Apply after 003_queue_operations.sql. Safe to rerun.
-- Records when each activity was first updated, so the dashboard can chart
-- successful automations over time. Compatible with the deployed worker:
-- record_automation_run keeps its signature.
begin;

alter table public.automation_runs add column if not exists applied_at timestamptz;

-- Existing updates have no exact time; last_run_at is the closest record.
update public.automation_runs set applied_at = last_run_at
where updated and applied_at is null;

alter table public.automation_runs drop constraint if exists automation_runs_applied_at_check;
alter table public.automation_runs add constraint automation_runs_applied_at_check
  check (updated = (applied_at is not null));

create index if not exists automation_runs_applied_idx
  on public.automation_runs (subscription_id, applied_at) where updated;

-- Same as 002, plus applied_at: set on the first confirmed update, never moved.
create or replace function public.record_automation_run(
  p_owner_id bigint, p_subscription_id bigint, p_activity_id bigint,
  p_checked boolean, p_outcome text
)
returns void language sql security definer set search_path = public
as $$
  insert into public.automation_runs as runs
    (subscription_id, activity_id, checked, updated, outcome, applied_at)
  select id, p_activity_id, p_checked, p_outcome = 'applied', p_outcome,
    case when p_outcome = 'applied' then now() end
  from public.automation_subscriptions
  where id = p_subscription_id and owner_id = p_owner_id
  on conflict (subscription_id, activity_id) do update set
    checked = runs.checked or excluded.checked,
    updated = runs.updated or excluded.updated,
    outcome = case when runs.updated then 'applied' else excluded.outcome end,
    applied_at = coalesce(runs.applied_at, excluded.applied_at),
    last_run_at = now();
$$;

-- Updated activities per rule per day, week or month in the athlete's time
-- zone. Every bucket in the range is returned, including empty ones.
create or replace function public.automation_updates_series(
  p_owner_id bigint, p_from timestamptz, p_to timestamptz, p_bucket text, p_tz text
)
returns table (bucket_start date, subscription_id bigint, updated_count bigint)
language plpgsql stable security definer set search_path = public
as $$
#variable_conflict use_column
declare
  zone text := coalesce((select z.name from pg_timezone_names z where z.name = p_tz), 'UTC');
begin
  if p_bucket is null or p_bucket not in ('day', 'week', 'month') then
    raise exception 'invalid bucket' using errcode = '22023';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'invalid range' using errcode = '22023';
  end if;

  return query
  with buckets as (
    select generate_series(
      date_trunc(p_bucket, p_from at time zone zone),
      date_trunc(p_bucket, (p_to - interval '1 microsecond') at time zone zone),
      ('1 ' || p_bucket)::interval
    ) as local_start
  ), subs as (
    select s.id from public.automation_subscriptions s where s.owner_id = p_owner_id
  ), hits as (
    select r.subscription_id as sub_id,
      date_trunc(p_bucket, r.applied_at at time zone zone) as local_start,
      count(*) as n
    from public.automation_runs r
    join subs on subs.id = r.subscription_id
    where r.updated and r.applied_at >= p_from and r.applied_at < p_to
    group by 1, 2
  )
  select b.local_start::date, subs.id, coalesce(h.n, 0)::bigint
  from buckets b
  cross join subs
  left join hits h on h.sub_id = subs.id and h.local_start = b.local_start
  order by 1, 2;
end;
$$;

revoke all on function public.record_automation_run(bigint, bigint, bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.record_automation_run(bigint, bigint, bigint, boolean, text) to service_role;
revoke all on function public.automation_updates_series(bigint, timestamptz, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.automation_updates_series(bigint, timestamptz, timestamptz, text, text) to service_role;

commit;
