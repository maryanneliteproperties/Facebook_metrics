-- Performance targets shared by every viewer and device, and used by the morning notification.
alter table public.fb_metrics_state
  add column if not exists min_spend numeric not null default 1000,
  add column if not exists targets_updated_by text,
  add column if not exists targets_updated_at timestamptz;

update public.fb_metrics_state set target_cpl = 200, min_spend = 1500, targets_updated_by = 'setup', targets_updated_at = now() where id = true;

create or replace function public.fb_metrics_get_targets()
returns table (target_cpl numeric, min_spend numeric, updated_by text, updated_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_fb_metrics_viewer() then raise exception 'not allowed'; end if;
  return query select s.target_cpl, s.min_spend, s.targets_updated_by, s.targets_updated_at from public.fb_metrics_state s limit 1;
end $$;

create or replace function public.fb_metrics_set_targets(p_target_cpl numeric, p_min_spend numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_fb_metrics_viewer() then raise exception 'not allowed'; end if;
  if p_target_cpl is null or p_target_cpl < 1 or p_target_cpl > 100000 then raise exception 'target CPL must be 1 to 100000'; end if;
  if p_min_spend is null or p_min_spend < 0 or p_min_spend > 10000000 then raise exception 'minimum spend must be 0 to 10000000'; end if;
  update public.fb_metrics_state set target_cpl = p_target_cpl, min_spend = p_min_spend,
    targets_updated_by = lower(auth.jwt() ->> 'email'), targets_updated_at = now()
  where id = true;
end $$;

revoke all on function public.fb_metrics_get_targets() from public, anon;
revoke all on function public.fb_metrics_set_targets(numeric, numeric) from public, anon;
grant execute on function public.fb_metrics_get_targets() to authenticated;
grant execute on function public.fb_metrics_set_targets(numeric, numeric) to authenticated;
