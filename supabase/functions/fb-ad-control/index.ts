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
        const a = await graph(id, "GET", { fields: "status,effective_status,adset{status},campaign{status}" }).catch(() => null);
        if (a) ads[id] = { status: a.status, effective_status: a.effective_status, adset_status: a.adset?.status ?? null, campaign_status: a.campaign?.status ?? null };
      }));
      return json(200, { ads });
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
