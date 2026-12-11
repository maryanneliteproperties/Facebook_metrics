-- Facebook Ads metrics module. Tables live in the telecaller Supabase project. Idempotent.

create table if not exists public.fb_metrics_viewers (
  email text primary key check (email = lower(email)),
  created_at timestamptz not null default now()
);

create table if not exists public.fb_metrics_state (
  id boolean primary key default true check (id),
  ad_account_id text not null,
  run_key text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  last_result jsonb
);
insert into public.fb_metrics_state (id, ad_account_id) values (true, '494221626659721') on conflict (id) do nothing;

create table if not exists public.fb_ads (
  ad_id text primary key,
  name text,
  status text,
  effective_status text,
  campaign_id text,
  campaign_name text,
  objective text,
  adset_id text,
  adset_name text,
  thumbnail_url text,
  created_time timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.fb_ad_insights_daily (
  ad_id text not null,
  date date not null,
  ad_name text,
  campaign_id text,
  campaign_name text,
  adset_id text,
  adset_name text,
  spend numeric(12,2) not null default 0,
  impressions bigint not null default 0,
  reach bigint not null default 0,
  clicks bigint not null default 0,
  link_clicks bigint not null default 0,
  leads bigint not null default 0,
  video_3s_views bigint not null default 0,
  thruplays bigint not null default 0,
  post_engagement bigint not null default 0,
  messaging_started bigint not null default 0,
  actions jsonb,
  synced_at timestamptz not null default now(),
  primary key (ad_id, date)
);
create index if not exists fb_ad_insights_daily_date_idx on public.fb_ad_insights_daily (date);

alter table public.fb_metrics_viewers enable row level security;
alter table public.fb_metrics_state enable row level security;
alter table public.fb_ads enable row level security;
alter table public.fb_ad_insights_daily enable row level security;
revoke all on public.fb_metrics_state from anon, authenticated;
revoke all on public.fb_metrics_viewers from anon;
revoke insert, update, delete on public.fb_ads, public.fb_ad_insights_daily, public.fb_metrics_viewers from anon, authenticated;

create or replace function public.is_fb_metrics_viewer() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.fb_metrics_viewers where email = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;
revoke all on function public.is_fb_metrics_viewer() from public, anon;
grant execute on function public.is_fb_metrics_viewer() to authenticated;

drop policy if exists fb_ads_read on public.fb_ads;
create policy fb_ads_read on public.fb_ads for select to authenticated using (public.is_fb_metrics_viewer());
drop policy if exists fb_insights_read on public.fb_ad_insights_daily;
create policy fb_insights_read on public.fb_ad_insights_daily for select to authenticated using (public.is_fb_metrics_viewer());
drop policy if exists fb_viewers_self on public.fb_metrics_viewers;
create policy fb_viewers_self on public.fb_metrics_viewers for select to authenticated using (email = lower(coalesce(auth.jwt() ->> 'email', '')));

-- Sync status for the dashboard (no run key).
create or replace function public.fb_metrics_status()
returns table (last_run_at timestamptz, last_ok_at timestamptz, last_error text, last_result jsonb)
language sql stable security definer set search_path = public as $$
  select s.last_run_at, s.last_ok_at, s.last_error, s.last_result from public.fb_metrics_state s where public.is_fb_metrics_viewer();
$$;
revoke all on function public.fb_metrics_status() from public, anon;
grant execute on function public.fb_metrics_status() to authenticated;

-- CRM side of each ad: leads that reached the telecaller CRM, and how far they went. Dates in IST.
create or replace function public.fb_metrics_crm_stats(p_since date, p_until date)
returns table (ad_id text, crm_leads bigint, assigned bigint, contacted bigint, site_visits bigint)
language sql stable security definer set search_path = public as $$
  select l.ad_id,
         count(*),
         count(*) filter (where l.assigned_to is not null),
         count(*) filter (where coalesce(l.status, 'New') <> 'New'),
         count(*) filter (where l.site_visit_date is not null)
  from public.facebook_leads l
  where public.is_fb_metrics_viewer()
    and l.ad_id is not null
    and (coalesce(l.meta_created_at, l.created_at) at time zone 'Asia/Kolkata')::date between p_since and p_until
  group by l.ad_id;
$$;
revoke all on function public.fb_metrics_crm_stats(date, date) from public, anon;
grant execute on function public.fb_metrics_crm_stats(date, date) to authenticated;
