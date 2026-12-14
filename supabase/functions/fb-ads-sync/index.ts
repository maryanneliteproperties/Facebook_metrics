// Copies ad-level daily Facebook Ads metrics into fb_ad_insights_daily (telecaller Supabase project).
// Started once a day by pg_cron (supabase/cron.sql) with the x-run-key header, or by a signed-in
// dashboard viewer with the Refresh button (Authorization: Bearer <user JWT>).
// Body: {"days": 3} re-reads the last N days (default 3, max 400). {"check": true} reports the token and saves nothing.
// Token: FB_ADS_ACCESS_TOKEN (needs ads_read) if set, otherwise META_PAGE_ACCESS_TOKEN.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const APP_ID = "1767502310965495";
const env = (key: string) => Deno.env.get(key) ?? "";
const version = () => env("META_GRAPH_VERSION") || "v23.0";
const token = () => env("FB_ADS_ACCESS_TOKEN") || env("META_PAGE_ACCESS_TOKEN");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });

// Error text comes from Meta's error fields only, so tokens never reach the logs.
class GraphError extends Error {
  constructor(message: string, public code: number) { super(message); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Codes 1 / 2 are Meta's "unknown" / "temporarily unavailable" (often a request too heavy to answer),
// 4 / 17 / 80000+ are rate limits: these are retried with a pause.
const transient = (code: number) => code === 1 || code === 2 || code === 4 || code === 17 || code >= 80000;

async function graph(path: string, params: Record<string, string>, auth = token()) {
  const url = path.startsWith("https://") ? new URL(path) : new URL(`https://graph.facebook.com/${version()}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(60000) })
      .catch(() => null);
    const body = response ? await response.json().catch(() => ({})) : {};
    if (response?.ok) return body;
    const code = response ? Number(body?.error?.code ?? response.status) : 0;
    const err = new GraphError(response ? `Facebook error ${code}: ${String(body?.error?.message ?? "").slice(0, 300)}` : "Facebook not reachable", code);
    if (attempt < 2 && (!response || transient(code))) { await sleep(3000 * (attempt + 1)); continue; }
    throw err;
  }
}
// Reads every page. If Facebook keeps failing on a page, the page size is halved (down to 25) and retried.
async function all(path: string, params: Record<string, string>) {
  const rows: any[] = [];
  let limit = Number(params.limit ?? 100);
  for (let after = "", page = 0; page < 400; page++) {
    let body: any;
    for (;;) {
      try {
        body = await graph(path, { ...params, limit: String(limit), ...(after ? { after } : {}) });
        break;
      } catch (e) {
        if (e instanceof GraphError && (e.code === 1 || e.code === 2) && limit > 25) { limit = Math.max(25, Math.floor(limit / 2)); continue; }
        throw e;
      }
    }
    rows.push(...(body.data ?? []));
    after = body.paging?.next ? body.paging.cursors?.after ?? "" : "";
    if (!after) return rows;
  }
  throw Error("Too many pages from Facebook");
}

// Names which part of the sync failed, so the dashboard error says where.
async function stage<T>(name: string, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { throw Error(`${name}: ${e instanceof Error ? e.message : String(e)}`); }
}

const num = (v: unknown) => (v == null || v === "" ? 0 : Number(v) || 0);
const action = (list: any[] | undefined, ...types: string[]) => {
  for (const type of types) {
    const hit = list?.find((a) => a.action_type === type);
    if (hit) return num(hit.value);
  }
  return 0;
};
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const { data: state } = await db.from("fb_metrics_state").select("*").maybeSingle();
  if (!state) return json(500, { error: "fb_metrics_state missing" });

  // Either the cron key, or a signed-in user on the viewer list.
  let allowed = request.headers.get("x-run-key") === state.run_key;
  if (!allowed) {
    const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data } = jwt ? await db.auth.getUser(jwt) : { data: null };
    const email = data?.user?.email?.toLowerCase();
    if (email) {
      const { data: viewer } = await db.from("fb_metrics_viewers").select("email").eq("email", email).maybeSingle();
      allowed = !!viewer;
    }
  }
  if (!allowed) return json(403, { error: "Forbidden" });

  const input = await request.json().catch(() => ({}));
  const account = `act_${state.ad_account_id}`;

  if (input?.check === true) {
    const debug = await graph("debug_token", { input_token: token() }, `${APP_ID}|${env("META_APP_SECRET")}`)
      .then((r) => ({ type: r.data?.type, valid: r.data?.is_valid, expires_at: r.data?.expires_at, scopes: r.data?.scopes }))
      .catch((e) => e.message);
    const using = env("FB_ADS_ACCESS_TOKEN") ? "FB_ADS_ACCESS_TOKEN" : "META_PAGE_ACCESS_TOKEN";
    const accountInfo = await graph(account, { fields: "name,currency,timezone_name,account_status" }).catch((e) => e.message);
    return json(200, { using, token: debug, account: accountInfo });
  }

  const started = new Date();
  const days = Math.min(Math.max(Number.isInteger(input?.days) ? input.days : 3, 1), 400);
  const until = new Date(started.getTime() + 5.5 * 3600000); // IST "today"
  const since = new Date(until.getTime() - (days - 1) * 86400000);

  try {
    // 1. Ad details (name, status, campaign, ad set, thumbnail).
    const ads = await stage("Ad list", () => all(`${account}/ads`, {
      fields: "id,name,status,effective_status,created_time,campaign{id,name,objective,status},adset{id,name,status},creative{thumbnail_url}",
      limit: "100",
    }));
    const adRows = ads.map((a) => ({
      ad_id: a.id, name: a.name, status: a.status, effective_status: a.effective_status,
      campaign_id: a.campaign?.id ?? null, campaign_name: a.campaign?.name ?? null, objective: a.campaign?.objective ?? null,
      adset_id: a.adset?.id ?? null, adset_name: a.adset?.name ?? null, adset_status: a.adset?.status ?? null, campaign_status: a.campaign?.status ?? null, thumbnail_url: a.creative?.thumbnail_url ?? null,
      created_time: a.created_time ?? null, updated_at: started.toISOString(),
    }));
    for (let i = 0; i < adRows.length; i += 200) {
      const { error } = await db.from("fb_ads").upsert(adRows.slice(i, i + 200), { onConflict: "ad_id" });
      if (error) throw Error(`Database error ${error.code}: ${error.message}`);
    }

    // 2. Daily metrics per ad, in 30-day windows so long backfills stay small.
    let saved = 0;
    for (let from = new Date(since); from <= until; from = new Date(from.getTime() + 30 * 86400000)) {
      const to = new Date(Math.min(from.getTime() + 29 * 86400000, until.getTime()));
      const rows = await stage(`Daily metrics ${isoDay(from)}..${isoDay(to)}`, () => all(`${account}/insights`, {
        level: "ad",
        time_increment: "1",
        time_range: JSON.stringify({ since: isoDay(from), until: isoDay(to) }),
        fields: "ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,date_start,spend,impressions,reach,clicks,inline_link_clicks,actions,video_thruplay_watched_actions",
        limit: "500",
      }));
      const out = rows.map((r) => ({
        ad_id: r.ad_id, date: r.date_start, ad_name: r.ad_name, campaign_id: r.campaign_id, campaign_name: r.campaign_name,
        adset_id: r.adset_id, adset_name: r.adset_name,
        spend: num(r.spend), impressions: num(r.impressions), reach: num(r.reach), clicks: num(r.clicks),
        link_clicks: num(r.inline_link_clicks),
        leads: action(r.actions, "lead", "onsite_conversion.lead_grouped", "leadgen_grouped"),
        video_3s_views: action(r.actions, "video_view"),
        thruplays: action(r.video_thruplay_watched_actions, "video_view"),
        post_engagement: action(r.actions, "post_engagement"),
        messaging_started: action(r.actions, "onsite_conversion.messaging_conversation_started_7d"),
        actions: r.actions ?? null,
        synced_at: started.toISOString(),
      }));
      for (let i = 0; i < out.length; i += 500) {
        const { error } = await db.from("fb_ad_insights_daily").upsert(out.slice(i, i + 500), { onConflict: "ad_id,date" });
        if (error) throw Error(`Database error ${error.code}: ${error.message}`);
      }
      saved += out.length;
    }

    // 3. True reach and frequency per ad over the last 7 and 30 days (daily reach cannot be summed).
    for (const [preset, reachCol, freqCol] of [["last_7d", "reach_7d", "frequency_7d"], ["last_30d", "reach_30d", "frequency_30d"]] as const) {
      const rows = await stage(`Reach ${preset}`, () => all(`${account}/insights`, { level: "ad", date_preset: preset, fields: "ad_id,reach,frequency", limit: "500" }));
      const seen = new Set(rows.map((r) => r.ad_id));
      for (const r of rows) {
        const { error } = await db.from("fb_ads").update({ [reachCol]: num(r.reach), [freqCol]: num(r.frequency) }).eq("ad_id", r.ad_id);
        if (error) throw Error(`Database error ${error.code}: ${error.message}`);
      }
      const stale = adRows.map((a) => a.ad_id).filter((id) => !seen.has(id));
      for (let i = 0; i < stale.length; i += 200) {
        await db.from("fb_ads").update({ [reachCol]: 0, [freqCol]: 0 }).in("ad_id", stale.slice(i, i + 200));
      }
    }

    const result = { ads: adRows.length, rows: saved, since: isoDay(since), until: isoDay(until), seconds: Math.round((Date.now() - started.getTime()) / 1000) };
    await db.from("fb_metrics_state").update({ last_run_at: started.toISOString(), last_ok_at: started.toISOString(), last_error: null, last_result: result }).eq("id", true);
    return json(200, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("fb-ads-sync failed", message);
    await db.from("fb_metrics_state").update({ last_run_at: started.toISOString(), last_error: message.slice(0, 500) }).eq("id", true);
    return json(500, { error: message });
  }
});
