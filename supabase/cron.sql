-- Daily Facebook Ads sync at 06:13 IST (00:43 UTC). Re-reads the last 3 days because Facebook keeps updating recent numbers.
select cron.unschedule('fb-ads-sync') where exists (select 1 from cron.job where jobname = 'fb-ads-sync');
select cron.schedule('fb-ads-sync', '43 0 * * *', $$
  select net.http_post(
    url := 'https://hnxynndrarzruewchmfh.supabase.co/functions/v1/fb-ads-sync',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-run-key', (select run_key from public.fb_metrics_state)),
    body := '{"days":3}'::jsonb,
    timeout_milliseconds := 150000);
$$);

-- Morning phone summary of yesterday at 07:03 IST (01:33 UTC), after the 06:13 sync. Admin devices of the CRM only.
select cron.unschedule('fb-daily-summary') where exists (select 1 from cron.job where jobname = 'fb-daily-summary');
select cron.schedule('fb-daily-summary', '33 1 * * *', $$
  select net.http_post(
    url := 'https://hnxynndrarzruewchmfh.supabase.co/functions/v1/fb-daily-summary',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-run-key', (select run_key from public.fb_metrics_state)),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
$$);
