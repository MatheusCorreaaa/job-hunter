create schema if not exists job_hunter_private;

create table job_hunter_private.jooble_daily_requests (
  day date not null,
  user_id uuid not null,
  used integer not null check (used between 1 and 24),
  primary key (day, user_id)
);

alter table job_hunter_private.jooble_daily_requests enable row level security;
grant usage on schema job_hunter_private to service_role;
grant select, insert, update, delete on job_hunter_private.jooble_daily_requests to service_role;

create function public.reserve_jooble_requests(p_user_id uuid, p_requested integer)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_day date := (now() at time zone 'UTC')::date;
  v_total integer;
  v_user integer;
  v_allowed integer;
begin
  if p_user_id is null or p_requested is null or p_requested not between 1 and 4 then
    return 0;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('job_hunter_jooble_daily_requests'), v_day - date '2000-01-01');

  select coalesce(sum(used), 0), coalesce(max(used) filter (where user_id = p_user_id), 0)
    into v_total, v_user
    from job_hunter_private.jooble_daily_requests
    where day = v_day;

  v_allowed := greatest(0, least(p_requested, 100 - v_total, 24 - v_user));
  if v_allowed > 0 then
    insert into job_hunter_private.jooble_daily_requests as usage (day, user_id, used)
      values (v_day, p_user_id, v_allowed)
      on conflict (day, user_id) do update set used = usage.used + excluded.used;
    delete from job_hunter_private.jooble_daily_requests where day < v_day - 7;
  end if;

  return v_allowed;
end;
$$;

revoke all on function public.reserve_jooble_requests(uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_jooble_requests(uuid, integer) to service_role;
