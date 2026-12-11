-- Zulu Leads Hunter: Supabase project "leads-hunter" (ref tjrmfgaknoabduajlvrq)
-- All database changes, in the order they were applied.

-- 2026-11-25  leads_hunter_auth_usage -----------------------------------------
create table public.lh_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  created_at timestamptz not null default now(),
  last_seen timestamptz
);
create table public.lh_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('login','search','lookup','export','save_list')),
  created_at timestamptz not null default now()
);
create index lh_events_created_idx on public.lh_events(created_at);
create index lh_events_user_idx on public.lh_events(user_id);
create table public.lh_admins (email text primary key);
alter table public.lh_profiles enable row level security;
alter table public.lh_events enable row level security;
alter table public.lh_admins enable row level security;
revoke all on public.lh_profiles, public.lh_events, public.lh_admins from anon, authenticated;

-- Admins (see Usage tab). Add one: insert into public.lh_admins(email) values ('name@example.com');
insert into public.lh_admins(email) values ('andrewholland.zl020@gmail.com'),('allansam934@gmail.com');

create or replace function public.lh_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.lh_profiles(user_id, full_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'full_name',''),120))
  on conflict do nothing;
  return new;
end $$;
create trigger lh_on_auth_user_created after insert on auth.users
  for each row execute function public.lh_new_user();

create or replace function public.lh_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.lh_admins where email = lower(auth.jwt()->>'email'));
$$;

create or replace function public.lh_track(p_kind text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  insert into public.lh_profiles(user_id) values (uid) on conflict do nothing;
  update public.lh_profiles set last_seen = now() where user_id = uid;
  if p_kind is not null then
    if p_kind not in ('login','search','lookup','export','save_list') then raise exception 'bad kind'; end if;
    insert into public.lh_events(user_id, kind) values (uid, p_kind);
  end if;
end $$;

create or replace function public.lh_usage() returns json
language plpgsql stable security definer set search_path = '' as $$
declare tz text := 'America/New_York'; today date := (now() at time zone tz)::date; r json;
begin
  if not public.lh_is_admin() then raise exception 'admins only'; end if;
  select json_build_object(
    'total', (select count(*) from public.lh_profiles),
    'today', (select count(distinct user_id) from public.lh_events where (created_at at time zone tz)::date = today),
    'now', (select count(*) from public.lh_profiles where last_seen > now() - interval '5 minutes'),
    'week', (select count(*) from public.lh_profiles where created_at > now() - interval '7 days'),
    'searches', (select count(*) from public.lh_events where kind in ('search','lookup') and (created_at at time zone tz)::date = today),
    'daily', (select json_agg(json_build_object('d', d, 'n',
               (select count(distinct user_id) from public.lh_events e where (e.created_at at time zone tz)::date = d)) order by d)
              from generate_series(today - 13, today, interval '1 day') g(d0), lateral (select d0::date d) x),
    'new', (select json_agg(json_build_object('d', d, 'n',
               (select count(*) from public.lh_profiles p where (p.created_at at time zone tz)::date = d)) order by d)
              from generate_series(today - 13, today, interval '1 day') g(d0), lateral (select d0::date d) x)
  ) into r;
  return r;
end $$;

revoke execute on function public.lh_new_user(), public.lh_is_admin(), public.lh_track(text), public.lh_usage() from public, anon;
grant execute on function public.lh_is_admin(), public.lh_track(text), public.lh_usage() to authenticated;

-- 2026-11-25  revoke_rls_auto_enable_rpc --------------------------------------
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- 2026-11-25  avatars_bucket (profile photos) ---------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars','avatars', true, 1048576, array['image/webp','image/png','image/jpeg'])
on conflict (id) do update set public=excluded.public, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

create policy "lh avatar insert own" on storage.objects for insert to authenticated
  with check (bucket_id='avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh avatar update own" on storage.objects for update to authenticated
  using (bucket_id='avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id='avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh avatar delete own" on storage.objects for delete to authenticated
  using (bucket_id='avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh avatar read own" on storage.objects for select to authenticated
  using (bucket_id='avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- 2026-11-30  fuel_cache (saved EIA diesel prices) ----------------------------
create table public.lh_fuel_cache (id int primary key, data jsonb not null, fetched_at timestamptz not null default now());
alter table public.lh_fuel_cache enable row level security;
revoke all on public.lh_fuel_cache from anon, authenticated;

-- 2026-12-04  gmail_send (send carrier emails through the user's own Gmail) ----
create table public.lh_gmail (
  user_id uuid primary key references auth.users(id) on delete cascade,
  gmail text not null,
  refresh_token text not null,
  connected_at timestamptz not null default now()
);
create table public.lh_email_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  to_email text not null,
  gmail_id text,
  sent_at timestamptz not null default now()
);
create index lh_email_log_user_time on public.lh_email_log(user_id, sent_at);
alter table public.lh_gmail enable row level security;
alter table public.lh_email_log enable row level security;
revoke all on public.lh_gmail, public.lh_email_log from anon, authenticated;
alter table public.lh_events drop constraint if exists lh_events_kind_check;
alter table public.lh_events add constraint lh_events_kind_check check (kind in ('login','search','lookup','export','save_list','email'));
-- lh_usage() now also returns 'emails' (sent today) and 'gmail_users'. See the live function for the full body.

-- 2026-12-04  service_role grants (server functions could not read/write new tables) --
grant select, insert, update, delete on public.lh_gmail, public.lh_email_log, public.lh_fuel_cache, public.lh_events, public.lh_profiles to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;

-- 2026-12-11  mailfiles bucket (files saved with the email template, private, each user only their own folder) --
insert into storage.buckets (id, name, public, file_size_limit)
values ('mailfiles','mailfiles', false, 10485760)
on conflict (id) do nothing;
create policy "lh mailfiles insert own" on storage.objects for insert to authenticated
  with check (bucket_id='mailfiles' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh mailfiles update own" on storage.objects for update to authenticated
  using (bucket_id='mailfiles' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id='mailfiles' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh mailfiles delete own" on storage.objects for delete to authenticated
  using (bucket_id='mailfiles' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "lh mailfiles read own" on storage.objects for select to authenticated
  using (bucket_id='mailfiles' and (storage.foldername(name))[1] = (select auth.uid())::text);
