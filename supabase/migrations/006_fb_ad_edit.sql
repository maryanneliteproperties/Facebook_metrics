-- Edits of ads / ad sets / campaigns from the dashboard are logged with the other actions.
alter table public.fb_ad_actions drop constraint if exists fb_ad_actions_action_check;
alter table public.fb_ad_actions add constraint fb_ad_actions_action_check
  check (action in ('pause', 'resume', 'delete_ad', 'delete_adset', 'delete_campaign', 'edit_ad', 'edit_adset', 'edit_campaign'));
