# Facebook Ads Metrics — Mary Ann Elite Properties

Admin dashboard for the Facebook ad account `494221626659721`: spend, impressions, clicks, CTR, CPC, CPM,
engagement, leads, cost per lead, best/worst ads and alerts — joined with the telecaller CRM leads
(CRM leads, contacted, site visits per ad).

## How it works
- **Database**: telecaller Supabase project (`hnxynndrarzruewchmfh`). Tables `fb_ads`, `fb_ad_insights_daily`,
  `fb_metrics_state`, `fb_metrics_viewers` and RPCs `fb_metrics_crm_stats`, `fb_metrics_status`,
  `is_fb_metrics_viewer` — see `supabase/migrations/001_fb_metrics.sql` (already applied).
- **Sync**: Edge Function `fb-ads-sync` (`supabase/functions/fb-ads-sync`) reads the Marketing API
  (ad-level, one row per ad per day) using the `META_PAGE_ACCESS_TOKEN` secret (has `ads_read`).
  Set `FB_ADS_ACCESS_TOKEN` to use a separate token instead.
- **Schedule**: pg_cron job `fb-ads-sync` every day at 06:13 IST re-reads the last 3 days (`supabase/cron.sql`).
  The dashboard's **Refresh from Facebook** button runs the same sync on demand.
- **Login**: Supabase Auth email + password. Only emails in `public.fb_metrics_viewers` can see data (RLS).

## Give someone access
1. Supabase → Authentication → Users → **Add user** (email + password).
2. SQL editor: `insert into public.fb_metrics_viewers (email) values ('name@example.com');` (lowercase)

## Deploy (Vercel)
Framework: Vite. Build `npm run build`, output `dist`. Env vars are optional (defaults point at the
telecaller project's publishable key): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.

## Local
```
npm install
npm run dev
```

## Create ads (＋ Create Ad tab)
Edge function `fb-ad-builder` (viewer login required). Everything is created **PAUSED**; the Publish button turns on ad, ad set and campaign.
- **Duplicate**: copies a proven ad (ad only, or ad set + ad) with optional new image/video/text.
- **Create from scratch**: new Leads campaign (campaign budget), ad set (locations, age, gender, interests, schedule), ad (image / video / carousel + lead form).
- Images go straight to Facebook; videos go through the private storage bucket `fb-ad-media`.
- Creating creatives needs a **System User token** with ads_management, pages_manage_ads, pages_read_engagement, leads_retrieval, business_management, saved as the secret `FB_ADS_ACCESS_TOKEN`. The Page id is in `fb_metrics_state.page_id`.
