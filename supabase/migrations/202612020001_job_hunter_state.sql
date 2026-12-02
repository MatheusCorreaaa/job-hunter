create table public.job_hunter_state (
  user_id uuid primary key references auth.users (id) on delete cascade default auth.uid(),
  revision integer not null default 1 check (revision > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 8388608)
);

alter table public.job_hunter_state enable row level security;

revoke all on table public.job_hunter_state from anon, authenticated;
grant select, insert, update on table public.job_hunter_state to authenticated;

create policy "Ler os dados da própria conta"
  on public.job_hunter_state for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Criar os dados da própria conta"
  on public.job_hunter_state for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Atualizar os dados da própria conta"
  on public.job_hunter_state for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
