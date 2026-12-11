-- Daily phone summary (applied). Target CPL used by the summary lives in fb_metrics_state.target_cpl.
alter table public.fb_metrics_state add column if not exists target_cpl numeric not null default 200, add column if not exists summary_min_spend numeric not null default 300;
create table if not exists public.fb_daily_summaries (
  date date primary key,
  title text not null,
  body text not null,
  data jsonb,
  sent int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.fb_daily_summaries enable row level security;
revoke insert, update, delete on public.fb_daily_summaries from anon, authenticated;
revoke all on public.fb_daily_summaries from anon;
drop policy if exists fb_daily_summaries_read on public.fb_daily_summaries;
create policy fb_daily_summaries_read on public.fb_daily_summaries for select to authenticated using (public.is_fb_metrics_viewer());
