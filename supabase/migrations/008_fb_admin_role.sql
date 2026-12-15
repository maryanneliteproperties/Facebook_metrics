-- Viewer roles: only an admin can change the shared performance targets.
alter table public.fb_metrics_viewers add column if not exists role text not null default 'viewer';
alter table public.fb_metrics_viewers drop constraint if exists fb_metrics_viewers_role_check;
alter table public.fb_metrics_viewers add constraint fb_metrics_viewers_role_check check (role in ('admin', 'viewer'));
insert into public.fb_metrics_viewers (email, role) values ('maryannsalesteam@gmail.com', 'admin')
  on conflict (email) do update set role = 'admin';

create or replace function public.is_fb_metrics_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.fb_metrics_viewers v where v.email = lower(auth.jwt() ->> 'email') and v.role = 'admin');
$$;
revoke all on function public.is_fb_metrics_admin() from public, anon;
grant execute on function public.is_fb_metrics_admin() to authenticated;

drop function if exists public.fb_metrics_get_targets();
create function public.fb_metrics_get_targets()
returns table (target_cpl numeric, min_spend numeric, updated_by text, updated_at timestamptz, can_edit boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_fb_metrics_viewer() then raise exception 'not allowed'; end if;
  return query select s.target_cpl, s.min_spend, s.targets_updated_by, s.targets_updated_at, public.is_fb_metrics_admin() from public.fb_metrics_state s limit 1;
end $$;
revoke all on function public.fb_metrics_get_targets() from public, anon;
grant execute on function public.fb_metrics_get_targets() to authenticated;

create or replace function public.fb_metrics_set_targets(p_target_cpl numeric, p_min_spend numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_fb_metrics_admin() then raise exception 'Only the admin can change targets'; end if;
  if p_target_cpl is null or p_target_cpl < 1 or p_target_cpl > 100000 then raise exception 'target CPL must be 1 to 100000'; end if;
  if p_min_spend is null or p_min_spend < 0 or p_min_spend > 10000000 then raise exception 'minimum spend must be 0 to 10000000'; end if;
  update public.fb_metrics_state set target_cpl = p_target_cpl, min_spend = p_min_spend,
    targets_updated_by = lower(auth.jwt() ->> 'email'), targets_updated_at = now()
  where id = true;
end $$;
