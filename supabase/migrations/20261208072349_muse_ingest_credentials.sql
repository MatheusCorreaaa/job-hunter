create schema job_hunter_private;

revoke all on schema job_hunter_private from public, anon, authenticated;
grant usage on schema job_hunter_private to service_role;

create table job_hunter_private.muse_ingest_credentials (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null references auth.users (id) on delete cascade,
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$')
);

alter table job_hunter_private.muse_ingest_credentials enable row level security;
revoke all on table job_hunter_private.muse_ingest_credentials from public, anon, authenticated;
grant select on table job_hunter_private.muse_ingest_credentials to service_role;

create function public.read_muse_ingest_credentials()
returns table (user_id uuid, secret_hash text)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.user_id, c.secret_hash
  from job_hunter_private.muse_ingest_credentials as c
  where c.singleton;
$$;

revoke all on function public.read_muse_ingest_credentials() from public, anon, authenticated;
grant execute on function public.read_muse_ingest_credentials() to service_role;
