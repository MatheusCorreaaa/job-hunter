-- Muse jobs bridge for Job Hunter
-- New table, separate from public.job_hunter_state.
-- The app only reads this table. Writes go through the
-- muse-jobs-ingest Edge Function, which uses the service_role key.
-- Do NOT reuse job_hunter_state for this: it has optimistic
-- revision control and its payload only syncs saved/applied jobs.

create table public.muse_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_url text not null,
  apply_url text not null,
  title text not null,
  company text not null default 'Empresa não informada',
  type text not null default 'Estágio'
    check (type in ('Estágio', 'Júnior', 'Trainee', 'Jovem aprendiz', 'Analista', 'Pleno', 'Sênior', 'Outro')),
  mode text not null
    check (mode in ('Remoto', 'Híbrido', 'Presencial')),
  location text not null default '',
  city text not null default '',
  state text not null default '',
  published_at timestamptz not null,
  valid_through timestamptz,
  required text[] not null default '{}',
  preferred text[] not null default '{}',
  description text not null default '',
  score integer check (score is null or (score >= 0 and score <= 99)),
  reason text not null default '',
  source text not null default 'muse',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, source_url)
);

create index muse_jobs_user_published_idx
  on public.muse_jobs (user_id, published_at desc);

create index muse_jobs_user_created_idx
  on public.muse_jobs (user_id, created_at desc);

alter table public.muse_jobs enable row level security;

-- No direct grants for anon. Authenticated users can only read
-- their own rows. Inserts/updates/deletes are done by the
-- Edge Function with the service_role key, which bypasses RLS.
revoke all on table public.muse_jobs from anon, authenticated;
grant select on table public.muse_jobs to authenticated;

create policy "Ler as próprias vagas do Muse"
  on public.muse_jobs for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on table public.muse_jobs from public;
grant select, insert, update on table public.muse_jobs to service_role;

-- Each incoming row gets a fresh ID. The conflict path keeps the stored ID,
-- which lets the same statement count inserts and updates independently.
create function public.ingest_muse_jobs(p_user_id uuid, p_jobs jsonb)
returns table (inserted integer, updated integer)
language sql
security invoker
set search_path = ''
as $$
  with incoming as materialized (
    select gen_random_uuid() as new_id, job.*
    from jsonb_populate_recordset(null::public.muse_jobs, p_jobs) as job
  ), written as (
    insert into public.muse_jobs (
      id, user_id, source_url, apply_url, title, company, type, mode,
      location, city, state, published_at, valid_through, required, preferred,
      description, score, reason
    )
    select
      new_id, p_user_id, source_url, apply_url, title, company, type, mode,
      location, city, state, published_at, valid_through, required, preferred,
      description, score, reason
    from incoming order by source_url
    on conflict (user_id, source_url) do update set
      apply_url = excluded.apply_url,
      title = excluded.title,
      company = excluded.company,
      type = excluded.type,
      mode = excluded.mode,
      location = excluded.location,
      city = excluded.city,
      state = excluded.state,
      published_at = excluded.published_at,
      valid_through = excluded.valid_through,
      required = excluded.required,
      preferred = excluded.preferred,
      description = excluded.description,
      score = excluded.score,
      reason = excluded.reason,
      updated_at = now()
    returning id, source_url
  )
  select count(*) filter (where written.id = incoming.new_id)::integer,
         count(*) filter (where written.id <> incoming.new_id)::integer
  from written join incoming using (source_url);
$$;

revoke all on function public.ingest_muse_jobs(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_muse_jobs(uuid, jsonb) to service_role;
