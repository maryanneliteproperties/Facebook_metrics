-- Ad builder (applied): build log, video bucket, Page id.
create table if not exists public.fb_ad_builds (
  id bigint generated always as identity primary key,
  kind text not null, by_email text not null, source_ad_id text, ad_id text, adset_id text, campaign_id text,
  ok boolean not null, error text, created_at timestamptz not null default now()
);
alter table public.fb_ad_builds enable row level security;
revoke insert, update, delete on public.fb_ad_builds from anon, authenticated;
revoke all on public.fb_ad_builds from anon;
drop policy if exists fb_ad_builds_read on public.fb_ad_builds;
create policy fb_ad_builds_read on public.fb_ad_builds for select to authenticated using (public.is_fb_metrics_viewer());
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fb-ad-media', 'fb-ad-media', false, 524288000, array['video/mp4','video/quicktime','video/webm','video/x-m4v'])
on conflict (id) do nothing;
alter table public.fb_metrics_state add column if not exists page_id text;
