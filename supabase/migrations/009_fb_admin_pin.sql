-- Failed / successful admin PIN attempts, so the PIN cannot be guessed (5 failures per 15 minutes per email).
create table if not exists public.fb_admin_pin_attempts (
  id bigint generated always as identity primary key,
  email text not null,
  ok boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists fb_admin_pin_attempts_email_time on public.fb_admin_pin_attempts (email, created_at desc);
alter table public.fb_admin_pin_attempts enable row level security;
-- No policies: only the fb-metrics-admin edge function (service role) reads and writes it.
