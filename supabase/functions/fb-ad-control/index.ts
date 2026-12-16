// Pauses or resumes one Facebook ad for a signed-in dashboard viewer, and logs it in fb_ad_actions.
// Body: {"ad_id": "...", "action": "pause" | "resume", "include_parents": false, "validate_only": false}
// include_parents (resume only): also turns the ad set and campaign back on, which restarts their whole budget.
// validate_only: Facebook checks the request without changing anything (used for testing).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const env = (key: string) => Deno.env.get(key) ?? "";
const version = () => env("META_GRAPH_VERSION") || "v23.0";
const token = () => env("FB_ADS_ACCESS_TOKEN") || env("META_PAGE_ACCESS_TOKEN");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });

async function graph(path: string, method: "GET" | "POST", params: Record<string, string>) {
  const url = new URL(`https://graph.facebook.com/${version()}/${path}`);
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(30000) };
  if (method === "GET") for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  else init.body = new URLSearchParams(params);
  const response = await fetch(url, init).catch(() => { throw Error("Facebook not reachable"); });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(`Facebook error ${body?.error?.code ?? response.status}: ${String(body?.error?.error_user_msg ?? body?.error?.message ?? "").slice(0, 300)}`);
  return body;
}

const validateOnlyDelete = (input: any) => input?.validate_only === true;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

  const input = await request.json().catch(() => ({}));
  let email: string | undefined;
  // The cron run key may only run validate_only checks (nothing changes on Facebook).
  const runKey = request.headers.get("x-run-key");
  if (runKey && input?.validate_only === true) {
    const { data: state } = await db.from("fb_metrics_state").select("run_key").maybeSingle();
    if (state && runKey === state.run_key) email = "system-check";
  }
  if (!email) {
    const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: null };
    email = auth?.user?.email?.toLowerCase();
    if (!email) return json(401, { error: "Sign in again" });
    const { data: viewer } = await db.from("fb_metrics_viewers").select("email").eq("email", email).maybeSingle();
    if (!viewer) return json(403, { error: "Forbidden" });
  }

  // Live status of up to 25 ads (for the "Recently created" list): {"action": "status", "ad_ids": [...]}
  if (input?.action === "status") {
    const ids = (Array.isArray(input?.ad_ids) ? input.ad_ids : []).map(String).filter((x: string) => /^\d+$/.test(x)).slice(0, 25);
    if (!ids.length) return json(200, { ads: {} });
    try {
      const ads: Record<string, unknown> = {};
      await Promise.all(ids.map(async (id: string) => {
        const a = await graph(id, "GET", { fields: "name,status,effective_status,adset{name,status},campaign{name,status}" }).catch(() => null);
        if (a) ads[id] = { name: a.name ?? null, adset_name: a.adset?.name ?? null, campaign_name: a.campaign?.name ?? null,
          status: a.status, effective_status: a.effective_status, adset_status: a.adset?.status ?? null, campaign_status: a.campaign?.status ?? null };
      }));
      return json(200, { ads });
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : "Unknown error" });
    }
  }

  // Campaign list with live ad counts, and deleting a campaign directly (also empty ones).
  if (["campaigns", "campaign_tree", "delete_campaign", "delete_object"].includes(input?.action)) {
    const { data: state } = await db.from("fb_metrics_state").select("ad_account_id").maybeSingle();
    if (!state) return json(500, { error: "fb_metrics_state missing" });
    try {
      if (input.action === "campaigns") {
        const r = await graph(`act_${state.ad_account_id}/campaigns`, "GET", {
          fields: "id,name,effective_status,created_time,daily_budget,adsets.limit(100){effective_status},ads.limit(200){effective_status}",
          filtering: JSON.stringify([{ field: "effective_status", operator: "NOT_IN", value: ["DELETED", "ARCHIVED"] }]),
          limit: "200",
        });
        const live = (x: any) => (x?.data ?? []).filter((a: any) => !["DELETED", "ARCHIVED"].includes(a.effective_status));
        const campaigns = (r.data ?? []).map((c: any) => ({
          id: c.id, name: c.name, status: c.effective_status, created: c.created_time,
          daily_budget: c.daily_budget ? Number(c.daily_budget) / 100 : null,
          adsets: live(c.adsets).length, ads: live(c.ads).length,
          active_ads: (c.ads?.data ?? []).filter((a: any) => a.effective_status === "ACTIVE").length,
        }));
        return json(200, { campaigns });
      }
      if (input.action === "campaign_tree") {
        const id = String(input?.campaign_id ?? "");
        if (!/^\d+$/.test(id)) return json(400, { error: "Bad campaign id" });
        const c = await graph(id, "GET", { fields: "account_id" });
        if (String(c.account_id) !== String(state.ad_account_id)) return json(404, { error: "Campaign not found in this ad account" });
        const notGone = JSON.stringify([{ field: "effective_status", operator: "NOT_IN", value: ["DELETED", "ARCHIVED"] }]);
        const [sets, ads] = await Promise.all([
          graph(`${id}/adsets`, "GET", { fields: "id,name,effective_status,daily_budget,created_time", filtering: notGone, limit: "200" }),
          graph(`${id}/ads`, "GET", { fields: "id,name,effective_status,adset_id,created_time", filtering: notGone, limit: "500" }),
        ]);
        const adsets = (sets.data ?? []).map((a: any) => ({
          id: a.id, name: a.name, status: a.effective_status, daily_budget: a.daily_budget ? Number(a.daily_budget) / 100 : null, created: a.created_time ?? null,
          ads: (ads.data ?? []).filter((x: any) => x.adset_id === a.id).map((x: any) => ({ id: x.id, name: x.name, status: x.effective_status, created: x.created_time ?? null })),
        }));
        return json(200, { adsets });
      }
      // delete_campaign {campaign_id}, or delete_object {id, level: "campaign" | "adset" | "ad"}
      if (email === "system-check") return json(403, { error: "Forbidden" });
      const level = input.action === "delete_campaign" ? "campaign" : (["campaign", "adset", "ad"].includes(input?.level) ? input.level : "");
      const id = String(input.action === "delete_campaign" ? input?.campaign_id ?? "" : input?.id ?? "");
      if (!level || !/^\d+$/.test(id)) return json(400, { error: "Bad request" });
      const c = await graph(id, "GET", { fields: "name,account_id" });
      if (String(c.account_id) !== String(state.ad_account_id)) return json(404, { error: "Not found in this ad account" });
      try {
        await graph(id, "POST", { status: "DELETED" });
      } catch (e) {
        await db.from("fb_ad_actions").insert({ ad_id: id, ad_name: `${level}: ${c.name}`, action: `delete_${level}`, by_email: email, ok: false, error: (e instanceof Error ? e.message : "error").slice(0, 500) });
        throw e;
      }
      const col = level === "ad" ? "ad_id" : level === "adset" ? "adset_id" : "campaign_id";
      await db.from("fb_ads").update({ status: "DELETED", effective_status: "DELETED", updated_at: new Date().toISOString() }).eq(col, id);
      await db.from("fb_ad_actions").insert({ ad_id: id, ad_name: `${level}: ${c.name}`, action: `delete_${level}`, by_email: email, ok: true, status_after: "DELETED" });
      return json(200, { ok: true, id, level, name: c.name });
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : "Unknown error" });
    }
  }

  // Delete an ad, its ad set or its campaign. {"action": "delete_info" | "delete", "ad_id", "level": "ad" | "adset" | "campaign"}
  // delete_info only reads (names and how many ads would go). delete sets status DELETED on Facebook: it cannot be undone.
  if (input?.action === "delete_info" || input?.action === "delete") {
    const adId = String(input?.ad_id ?? "");
    if (!/^\d+$/.test(adId)) return json(400, { error: "Bad ad id" });
    const { data: state } = await db.from("fb_metrics_state").select("ad_account_id").maybeSingle();
    try {
      const ad = await graph(adId, "GET", { fields: "name,status,account_id,adset{id,name,status},campaign{id,name,status}" });
      if (!state || String(ad.account_id) !== String(state.ad_account_id)) return json(404, { error: "Ad not found in this ad account" });
      const live = async (edge: string) => {
        const r = await graph(edge, "GET", { fields: "id,effective_status", limit: "500" });
        return (r.data ?? []).filter((x: any) => !["DELETED", "ARCHIVED"].includes(x.effective_status)).length;
      };
      if (input.action === "delete_info") {
        const [adsetAds, campaignAds, campaignSets] = await Promise.all([
          live(`${ad.adset.id}/ads`), live(`${ad.campaign.id}/ads`), live(`${ad.campaign.id}/adsets`),
        ]);
        return json(200, {
          ad: { id: adId, name: ad.name, status: ad.status },
          adset: { id: ad.adset.id, name: ad.adset.name, status: ad.adset.status, ads: adsetAds },
          campaign: { id: ad.campaign.id, name: ad.campaign.name, status: ad.campaign.status, ads: campaignAds, adsets: campaignSets },
        });
      }
      if (validateOnlyDelete(input)) return json(400, { error: "validate_only is not supported for delete" });
      if (email === "system-check") return json(403, { error: "Forbidden" });
      const level = ["ad", "adset", "campaign"].includes(input?.level) ? input.level : "ad";
      const target = level === "ad" ? adId : level === "adset" ? ad.adset.id : ad.campaign.id;
      const targetName = level === "ad" ? ad.name : level === "adset" ? ad.adset.name : ad.campaign.name;
      try {
        await graph(target, "POST", { status: "DELETED" });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Unknown error";
        await db.from("fb_ad_actions").insert({ ad_id: adId, ad_name: `${level}: ${targetName}`, action: `delete_${level}`, by_email: email, ok: false, error: message.slice(0, 500) });
        throw e;
      }
      const col = level === "ad" ? "ad_id" : level === "adset" ? "adset_id" : "campaign_id";
      await db.from("fb_ads").update({ status: "DELETED", effective_status: "DELETED", updated_at: new Date().toISOString() }).eq(col, target);
      await db.from("fb_ad_actions").insert({ ad_id: adId, ad_name: `${level}: ${targetName}`, action: `delete_${level}`, by_email: email, ok: true, status_after: "DELETED" });
      return json(200, { ok: true, level, id: target, name: targetName });
    } catch (error) {
      return json(500, { error: error instanceof Error ? error.message : "Unknown error" });
    }
  }

  const adId = String(input?.ad_id ?? "");
  const action = input?.action;
  const includeParents = action === "resume" && input?.include_parents === true;
  const validateOnly = input?.validate_only === true;
  if (!/^\d+$/.test(adId) || (action !== "pause" && action !== "resume")) return json(400, { error: "Bad request" });

  // Only ads of this ad account: synced ones are in fb_ads; a just-created ad is checked on Facebook.
  let { data: known } = await db.from("fb_ads").select("ad_id,name").eq("ad_id", adId).maybeSingle();
  if (!known) {
    const { data: state } = await db.from("fb_metrics_state").select("ad_account_id").maybeSingle();
    const fbAd = await graph(adId, "GET", { fields: "name,account_id" }).catch(() => null);
    if (!fbAd || !state || String(fbAd.account_id) !== String(state.ad_account_id)) return json(404, { error: "Ad not found in this ad account" });
    known = { ad_id: adId, name: fbAd.name };
  }

  const status = action === "pause" ? "PAUSED" : "ACTIVE";
  const extra: Record<string, string> = validateOnly ? { execution_options: JSON.stringify(["validate_only"]) } : {};
  try {
    const ad = await graph(adId, "GET", { fields: "adset_id,campaign_id" });
    if (includeParents) {
      await graph(ad.campaign_id, "POST", { status: "ACTIVE", ...extra });
      await graph(ad.adset_id, "POST", { status: "ACTIVE", ...extra });
    }
    await graph(adId, "POST", { status, ...extra });

    const now = await graph(adId, "GET", { fields: "status,effective_status,adset{status},campaign{status}" });
    if (!validateOnly) {
      await db.from("fb_ads").update({
        status: now.status, effective_status: now.effective_status,
        adset_status: now.adset?.status ?? null, campaign_status: now.campaign?.status ?? null, updated_at: new Date().toISOString(),
      }).eq("ad_id", adId);
      await db.from("fb_ad_actions").insert({ ad_id: adId, ad_name: known.name, action, include_parents: includeParents, by_email: email, ok: true, status_after: now.effective_status });
    }
    return json(200, { ok: true, validate_only: validateOnly, status: now.status, effective_status: now.effective_status, adset_status: now.adset?.status, campaign_status: now.campaign?.status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("fb-ad-control failed", message);
    if (!validateOnly) await db.from("fb_ad_actions").insert({ ad_id: adId, ad_name: known.name, action, include_parents: includeParents, by_email: email, ok: false, error: message.slice(0, 500) });
    return json(500, { error: message });
  }
});
