-- 2026-12-14  subscriptions, plans and search limits ------------------------------------------
-- Plans and subscriptions are managed from ZULU HQ (server function hq-leads).
-- Search limits are enforced by the server function lh-api, which is the only way the website
-- can reach FMCSA data. Every table: RLS on, no direct API access (anon/authenticated revoked).
-- Users read only their own data through security-definer functions that use auth.uid().

create table if not exists public.lh_settings (
  id int primary key default 1 check (id = 1),
  guest_lookups int not null default 5 check (guest_lookups between 0 and 1000),
  pay_info text not null default '',          -- how to pay (Zelle, bank...), written in HQ
  contact text not null default '',            -- who to contact about plans, written in HQ
  updated_at timestamptz not null default now()
);
insert into public.lh_settings(id) values (1) on conflict do nothing;

create table if not exists public.lh_plans (
  id text primary key check (id ~ '^[a-z0-9_-]{2,30}$'),
  name text not null check (length(name) between 1 and 60),
  tagline text not null default '',
  price_month numeric(10,2),                   -- null = not sold monthly
  price_year numeric(10,2),                    -- null = not sold yearly
  searches_per_day int check (searches_per_day is null or searches_per_day >= 0), -- null = unlimited
  features text[] not null default '{}',
  benefits text[] not null default '{}',
  highlight boolean not null default false,
  active boolean not null default true,
  sort int not null default 10,
  updated_at timestamptz not null default now()
);
-- The free plan every signed-in user has. Its limit can be changed in HQ; it cannot be deleted.
insert into public.lh_plans(id, name, tagline, price_month, price_year, searches_per_day, features, benefits, sort)
values ('free', 'Free', 'For trying Leads Hunter', 0, 0, 5,
  array['Unlimited carrier look ups','5 new-authority lead searches a day','Email carriers from your Gmail','Saved call lists','Fuel prices'],
  array['No card needed'], 0)
on conflict (id) do nothing;

create table if not exists public.lh_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references public.lh_plans(id),
  billing text not null check (billing in ('month','year','custom')),
  starts_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'active' check (status in ('active','cancelled')),
  amount numeric(10,2),
  note text not null default '',
  created_at timestamptz not null default now(),
  check (expires_at > starts_at)
);
create index if not exists lh_subscriptions_user on public.lh_subscriptions(user_id, expires_at desc);

create table if not exists public.lh_sub_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references public.lh_plans(id),
  billing text not null check (billing in ('month','year')),
  message text not null default '' check (length(message) <= 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  hq_note text not null default ''
);
create unique index if not exists lh_sub_requests_one_pending on public.lh_sub_requests(user_id) where status = 'pending';

create table if not exists public.lh_usage_day (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  searches int not null default 0,
  primary key (user_id, day)
);

-- Guests (not signed in). key = 'ip:<sha256 of IP>' or 'id:<random browser id>'. No personal data stored.
create table if not exists public.lh_guest (
  key text primary key check (length(key) <= 100),
  lookups int not null default 0,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now()
);

alter table public.lh_settings enable row level security;
alter table public.lh_plans enable row level security;
alter table public.lh_subscriptions enable row level security;
alter table public.lh_sub_requests enable row level security;
alter table public.lh_usage_day enable row level security;
alter table public.lh_guest enable row level security;
revoke all on public.lh_settings, public.lh_plans, public.lh_subscriptions, public.lh_sub_requests,
  public.lh_usage_day, public.lh_guest from anon, authenticated;
grant select, insert, update, delete on public.lh_settings, public.lh_plans, public.lh_subscriptions,
  public.lh_sub_requests, public.lh_usage_day, public.lh_guest to service_role;
grant usage, select on all sequences in schema public to service_role;

-- today's date in New York (daily limits reset at midnight New York time)
create or replace function public.lh_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'America/New_York')::date $$;

-- Subscription and limits of one user (internal)
create or replace function public.lh_sub_of(p_uid uuid) returns json
language plpgsql stable security definer set search_path = '' as $$
declare s record; p record; f record; used int; lim int; st text; days int;
begin
  select * into f from public.lh_plans where id = 'free';
  select * into s from public.lh_subscriptions
    where user_id = p_uid and status = 'active' and starts_at <= now()
    order by expires_at desc limit 1;
  if s.id is not null and s.expires_at > now() then
    select * into p from public.lh_plans where id = s.plan_id;
    days := greatest(0, ceil(extract(epoch from (s.expires_at - now())) / 86400)::int);
    st := case when days <= 7 then 'expiring' else 'active' end;
    lim := p.searches_per_day;
  else
    p := f; lim := f.searches_per_day;
    st := case when s.id is not null then 'expired' else 'free' end;
    days := null;
  end if;
  select coalesce(searches, 0) into used from public.lh_usage_day where user_id = p_uid and day = public.lh_today();
  used := coalesce(used, 0);
  return json_build_object(
    'status', st,                                  -- free | active | expiring | expired
    'plan_id', p.id, 'plan_name', p.name,
    'billing', case when st in ('active','expiring') then s.billing end,
    'limit', lim,                                  -- lead searches per day, null = unlimited
    'used', used,
    'remaining', case when lim is null then null else greatest(0, lim - used) end,
    'starts_at', case when s.id is not null then s.starts_at end,
    'expires_at', case when s.id is not null then s.expires_at end,
    'expired_plan', case when st = 'expired' then (select name from public.lh_plans where id = s.plan_id) end,
    'days_left', days,
    'resets_at', ((public.lh_today() + 1)::timestamp at time zone 'America/New_York'),
    'pending', (select json_build_object('id', r.id, 'plan_id', r.plan_id, 'plan_name', pl.name, 'billing', r.billing, 'created_at', r.created_at)
                  from public.lh_sub_requests r join public.lh_plans pl on pl.id = r.plan_id
                  where r.user_id = p_uid and r.status = 'pending' limit 1)
  );
end $$;

-- Signed-in user: own subscription only
create or replace function public.lh_my_sub() returns json
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  return public.lh_sub_of(auth.uid());
end $$;

-- Plans for the plans page (public information)
create or replace function public.lh_plans_list() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'plans', coalesce((select json_agg(json_build_object('id', id, 'name', name, 'tagline', tagline,
        'price_month', price_month, 'price_year', price_year, 'searches_per_day', searches_per_day,
        'features', features, 'benefits', benefits, 'highlight', highlight) order by sort, price_month nulls last)
      from public.lh_plans where active), '[]'::json),
    'pay_info', (select pay_info from public.lh_settings where id = 1),
    'contact', (select contact from public.lh_settings where id = 1),
    'guest_lookups', (select guest_lookups from public.lh_settings where id = 1)
  );
$$;

-- Ask for a plan. HQ activates it after payment is received.
create or replace function public.lh_request_plan(p_plan text, p_billing text, p_message text default '') returns json
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); pl record;
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_billing not in ('month','year') then raise exception 'bad billing'; end if;
  select * into pl from public.lh_plans where id = p_plan and active and id <> 'free';
  if pl.id is null then raise exception 'This plan is not available.'; end if;
  if p_billing = 'month' and pl.price_month is null then raise exception 'This plan is not sold monthly.'; end if;
  if p_billing = 'year' and pl.price_year is null then raise exception 'This plan is not sold yearly.'; end if;
  update public.lh_sub_requests set status = 'cancelled', handled_at = now() where user_id = uid and status = 'pending';
  insert into public.lh_sub_requests(user_id, plan_id, billing, message) values (uid, p_plan, p_billing, left(coalesce(p_message,''), 500));
  return public.lh_sub_of(uid);
end $$;

create or replace function public.lh_cancel_request() returns json
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in'; end if;
  update public.lh_sub_requests set status = 'cancelled', handled_at = now() where user_id = uid and status = 'pending';
  return public.lh_sub_of(uid);
end $$;

-- Used only by server function lh-api: take one lead search from today's limit (atomic)
create or replace function public.lh_take_search(p_uid uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare s json; lim int; n int;
begin
  s := public.lh_sub_of(p_uid);
  lim := (s->>'limit')::int;
  if lim is null then
    insert into public.lh_usage_day(user_id, day, searches) values (p_uid, public.lh_today(), 1)
      on conflict (user_id, day) do update set searches = public.lh_usage_day.searches + 1 returning searches into n;
  else
    insert into public.lh_usage_day(user_id, day, searches) select p_uid, public.lh_today(), 1 where lim > 0
      on conflict (user_id, day) do update set searches = public.lh_usage_day.searches + 1
      where public.lh_usage_day.searches < lim
      returning searches into n;
  end if;
  return json_build_object('ok', n is not null, 'sub', public.lh_sub_of(p_uid));
end $$;

-- Used only by lh-api: guest look ups. All keys of one guest share the highest count.
create or replace function public.lh_guest_take(p_keys text[], p_take boolean) returns json
language plpgsql security definer set search_path = '' as $$
declare lim int; used int; k text;
begin
  select guest_lookups into lim from public.lh_settings where id = 1;
  foreach k in array (select array_agg(x order by x) from unnest(p_keys) x) loop
    perform pg_advisory_xact_lock(hashtext('lh_guest:' || k));
  end loop;
  select coalesce(max(lookups), 0) into used from public.lh_guest where key = any(p_keys);
  if p_take then
    if used >= lim then return json_build_object('ok', false, 'used', used, 'limit', lim); end if;
    used := used + 1;
    insert into public.lh_guest(key, lookups) select x, used from unnest(p_keys) x
      on conflict (key) do update set lookups = greatest(public.lh_guest.lookups, excluded.lookups), last_at = now();
  end if;
  return json_build_object('ok', true, 'used', used, 'limit', lim);
end $$;

-- HQ (through server function hq-leads only): users with their subscription
create or replace function public.lh_hq_users() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(x order by x.created_at desc), '[]'::json) from (
    select u.id, u.email, coalesce(p.full_name, '') as name, u.created_at, u.last_sign_in_at, p.last_seen,
      public.lh_sub_of(u.id) as sub
    from auth.users u left join public.lh_profiles p on p.user_id = u.id
  ) x;
$$;

revoke execute on function public.lh_sub_of(uuid), public.lh_my_sub(), public.lh_plans_list(),
  public.lh_request_plan(text,text,text), public.lh_cancel_request(), public.lh_take_search(uuid),
  public.lh_guest_take(text[],boolean), public.lh_hq_users(), public.lh_today() from public, anon, authenticated;
grant execute on function public.lh_my_sub(), public.lh_request_plan(text,text,text), public.lh_cancel_request() to authenticated;
grant execute on function public.lh_plans_list() to anon, authenticated;
grant execute on function public.lh_sub_of(uuid), public.lh_take_search(uuid), public.lh_guest_take(text[],boolean),
  public.lh_hq_users(), public.lh_today(), public.lh_plans_list() to service_role;
