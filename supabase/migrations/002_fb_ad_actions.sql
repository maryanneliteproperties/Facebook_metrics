-- Pause / resume log for the dashboard (applied). Writes only through the fb-ad-control edge function.
create table if not exists public.fb_ad_actions (
  id bigint generated always as identity primary key,
  ad_id text not null,
  ad_name text,
  action text not null check (action in ('pause','resume')),
  include_parents boolean not null default false,
  by_email text not null,
  ok boolean not null,
  error text,
  status_after text,
  created_at timestamptz not null default now()
);
create index if not exists fb_ad_actions_created_idx on public.fb_ad_actions (created_at desc);
alter table public.fb_ad_actions enable row level security;
revoke insert, update, delete on public.fb_ad_actions from anon, authenticated;
revoke all on public.fb_ad_actions from anon;
drop policy if exists fb_ad_actions_read on public.fb_ad_actions;
create policy fb_ad_actions_read on public.fb_ad_actions for select to authenticated using (public.is_fb_metrics_viewer());
alter table public.fb_ads add column if not exists adset_status text, add column if not exists campaign_status text;
