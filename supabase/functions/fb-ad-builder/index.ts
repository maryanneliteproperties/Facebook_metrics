// Creates Facebook lead-form ads for signed-in dashboard viewers. Everything is created PAUSED;
// publishing is a separate step (fb-ad-control "resume" with include_parents).
// POST {"action": ..., ...}. Actions:
//   options                      page, lead forms, campaigns of the ad account
//   geo_search {q}               cities / regions / countries for targeting
//   interest_search {q}          interests for targeting
//   upload_image {name, base64}  -> {hash, url}
//   video_upload_url {name}      -> signed upload URL in storage bucket fb-ad-media
//   register_video {path}        -> {video_id}  (Facebook downloads the file from a short-lived signed URL)
//   video_status {video_id}      -> {status, thumbnail}
//   duplicate {ad_id, level: "ad" | "adset", name?, daily_budget?, creative?}
//   create {campaign: {name, daily_budget, housing?}, adset: {name, start_time?, end_time?, targeting}, ad}
//   add_ad {adset_id, ad}        new ad (paused) inside an existing ad set
//   add_adset {campaign_id, adset, ad}  new ad set + first ad (paused) inside an existing campaign
//   edit_details {level, id} / edit {level, id, name?, daily_budget?, start_time?, end_time?, targeting?, creative?}
//   preview {ad_id}              -> {html}
// validate_only: true on create asks Facebook to check every step without creating anything.
// The cron run key may call only read actions and validate_only creates (used for testing).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const env = (key: string) => Deno.env.get(key) ?? "";
const version = () => env("META_GRAPH_VERSION") || "v23.0";
const token = () => env("FB_ADS_ACCESS_TOKEN") || env("META_PAGE_ACCESS_TOKEN");
// Page-only endpoints (lead forms) need the Page token even when a System User token is set.
const pageToken = () => env("META_PAGE_ACCESS_TOKEN") || token();
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });
const BUCKET = "fb-ad-media";
const LEAD_LINK = "http://fb.me/";
const CTAS = ["SIGN_UP", "LEARN_MORE", "APPLY_NOW", "GET_QUOTE", "CONTACT_US", "BOOK_NOW", "SUBSCRIBE", "DOWNLOAD"];

class FbError extends Error {
  constructor(message: string, public step?: string) { super(message); }
}

async function graph(path: string, method: "GET" | "POST" | "DELETE", params: Record<string, unknown> = {}, auth = token()) {
  const url = new URL(`https://graph.facebook.com/${version()}/${path}`);
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) flat[k] = typeof v === "string" ? v : JSON.stringify(v);
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(60000) };
  if (method === "GET") for (const [k, v] of Object.entries(flat)) url.searchParams.set(k, v);
  else init.body = new URLSearchParams(flat);
  const response = await fetch(url, init).catch(() => { throw new FbError("Facebook not reachable"); });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.error) {
    const e = body?.error ?? {};
    throw new FbError(`${e.error_user_title ? e.error_user_title + ": " : ""}${String(e.error_user_msg ?? e.message ?? response.status).slice(0, 400)} (code ${e.code ?? response.status}${e.error_subcode ? "/" + e.error_subcode : ""})`);
  }
  return body;
}

const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const int = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);

function buildTargeting(t: any) {
  const geo: any = {};
  const cities = (Array.isArray(t?.cities) ? t.cities : []).slice(0, 25).map((c: any) => ({ key: String(c.key), radius: Math.min(Math.max(int(c.radius) || 25, 17), 80), distance_unit: "kilometer" }));
  const regions = (Array.isArray(t?.regions) ? t.regions : []).slice(0, 25).map((r: any) => ({ key: String(r.key) }));
  const countries = (Array.isArray(t?.countries) ? t.countries : []).slice(0, 25).map((c: any) => String(c).toUpperCase()).filter((c: string) => /^[A-Z]{2}$/.test(c));
  const pins = (Array.isArray(t?.pins) ? t.pins : []).slice(0, 25).map((p: any) => ({ latitude: Number(p.latitude), longitude: Number(p.longitude), radius: Math.min(Math.max(int(p.radius) || 10, 1), 80), distance_unit: "kilometer" }));
  if (cities.length) geo.cities = cities;
  if (regions.length) geo.regions = regions;
  if (countries.length) geo.countries = countries;
  if (pins.length) geo.custom_locations = pins;
  if (!Object.keys(geo).length) geo.countries = ["IN"];
  geo.location_types = ["home", "recent"];
  const targeting: any = {
    geo_locations: geo,
    age_min: Math.min(Math.max(int(t?.age_min) || 25, 18), 65),
    age_max: Math.min(Math.max(int(t?.age_max) || 65, 18), 65),
    targeting_automation: { advantage_audience: t?.advantage_audience ? 1 : 0 },
  };
  if (t?.gender === "male") targeting.genders = [1];
  if (t?.gender === "female") targeting.genders = [2];
  const interests = (Array.isArray(t?.interests) ? t.interests : []).slice(0, 25).map((i: any) => ({ id: String(i.id), name: String(i.name ?? "") }));
  if (interests.length) targeting.flexible_spec = [{ interests }];
  return targeting;
}

function buildCreative(ad: any, pageId: string) {
  const formId = str(ad?.form_id, 40);
  if (!/^\d+$/.test(formId)) throw new FbError("Select a lead form");
  const cta = CTAS.includes(ad?.cta) ? ad.cta : "SIGN_UP";
  const message = str(ad?.message, 2200);
  const headline = str(ad?.headline, 120);
  const description = str(ad?.description, 200);
  const callToAction = { type: cta, value: { lead_gen_form_id: formId } };
  let spec: any;
  if (ad?.format === "video") {
    if (!/^\d+$/.test(String(ad?.video_id ?? ""))) throw new FbError("Upload a video");
    spec = { page_id: pageId, video_data: { video_id: String(ad.video_id), image_url: str(ad?.thumbnail_url, 1000) || undefined, message, title: headline, link_description: description, call_to_action: { type: cta, value: { lead_gen_form_id: formId, link: LEAD_LINK } } } };
  } else if (ad?.format === "carousel") {
    const cards = (Array.isArray(ad?.cards) ? ad.cards : []).filter((c: any) => c?.image_hash).slice(0, 10);
    if (cards.length < 2) throw new FbError("A carousel needs at least 2 images");
    spec = { page_id: pageId, link_data: { message, link: LEAD_LINK, multi_share_end_card: false, multi_share_optimized: true, call_to_action: callToAction,
      child_attachments: cards.map((c: any) => ({ link: LEAD_LINK, image_hash: String(c.image_hash), name: str(c.headline, 120) || headline, description: str(c.description, 200) || description, call_to_action: callToAction })) } };
  } else {
    if (!ad?.image_hash) throw new FbError("Upload an image");
    spec = { page_id: pageId, link_data: { message, link: LEAD_LINK, image_hash: String(ad.image_hash), name: headline, description, call_to_action: callToAction } };
  }
  return { name: str(ad?.name, 200) || headline || "Lead ad", object_story_spec: spec };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const input = await request.json().catch(() => ({}));
  const action = String(input?.action ?? "");
  const validateOnly = input?.validate_only === true;

  const { data: state } = await db.from("fb_metrics_state").select("ad_account_id,run_key,page_id").maybeSingle();
  if (!state) return json(500, { error: "fb_metrics_state missing" });
  let email: string | undefined;
  const readOnly = ["options", "geo_search", "interest_search", "preview", "ad_details", "edit_details"].includes(action) || (["create", "duplicate", "add_ad", "add_adset"].includes(action) && validateOnly);
  if (readOnly && request.headers.get("x-run-key") === state.run_key) email = "system-check";
  if (!email) {
    const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: null };
    email = auth?.user?.email?.toLowerCase();
    if (!email) return json(401, { error: "Sign in again" });
    const { data: viewer } = await db.from("fb_metrics_viewers").select("email").eq("email", email).maybeSingle();
    if (!viewer) return json(403, { error: "Forbidden" });
  }
  const account = `act_${state.ad_account_id}`;
  const vo = validateOnly ? { execution_options: ["validate_only"] } : {};

  try {
    // The Page comes from fb_metrics_state, so this works with a Page token or a System User token.
    const pageId = String(state.page_id ?? "");
    if (!/^\d+$/.test(pageId)) throw new FbError("Facebook Page id missing in fb_metrics_state");
    const page = action === "options" ? await graph(pageId, "GET", { fields: "id,name,picture{url}" }, pageToken()) : { id: pageId };

    if (action === "options") {
      const [forms, campaigns] = await Promise.all([
        graph(`${pageId}/leadgen_forms`, "GET", { fields: "id,name,status,leads_count,created_time,locale", limit: 100 }, pageToken()),
        graph(`${account}/campaigns`, "GET", { fields: "id,name,status,effective_status,objective,special_ad_categories,created_time,daily_budget,lifetime_budget", limit: 200 }),
      ]);
      return json(200, {
        page: { id: pageId, name: (page as any).name, picture: (page as any).picture?.data?.url ?? null },
        token: Deno.env.get("FB_ADS_ACCESS_TOKEN") ? "system_user" : "page",
        forms: (forms.data ?? []).filter((f: any) => f.status === "ACTIVE"),
        campaigns: (campaigns.data ?? []).filter((c: any) => c.effective_status !== "DELETED" && c.effective_status !== "ARCHIVED")
          .map((c: any) => ({ ...c, campaign_budget: !!(Number(c.daily_budget) || Number(c.lifetime_budget)), daily_budget: c.daily_budget ? Number(c.daily_budget) / 100 : null })),
      });
    }

    if (action === "geo_search") {
      const q = str(input?.q, 80);
      if (q.length < 2) return json(200, { results: [] });
      const r = await graph("search", "GET", { type: "adgeolocation", q, location_types: ["city", "region", "country"], limit: 15 });
      return json(200, { results: (r.data ?? []).map((g: any) => ({ key: g.key, name: g.name, type: g.type, region: g.region, country_code: g.country_code, country_name: g.country_name })) });
    }

    if (action === "interest_search") {
      const q = str(input?.q, 80);
      if (q.length < 2) return json(200, { results: [] });
      const r = await graph("search", "GET", { type: "adinterest", q, limit: 15 });
      return json(200, { results: (r.data ?? []).map((i: any) => ({ id: i.id, name: i.name, audience: i.audience_size_upper_bound ?? null, path: (i.path ?? []).join(" › ") })) });
    }

    if (action === "upload_image") {
      const b64 = String(input?.base64 ?? "").replace(/^data:[^,]+,/, "");
      if (!b64 || b64.length > 40 * 1024 * 1024) return json(400, { error: "Image missing or too large (max 30 MB)" });
      const r = await graph(`${account}/adimages`, "POST", { bytes: b64, name: str(input?.name, 100) || "image" });
      const first: any = Object.values(r.images ?? {})[0];
      if (!first?.hash) throw new FbError("Facebook did not return an image hash");
      return json(200, { hash: first.hash, url: first.url ?? null });
    }

    if (action === "video_upload_url") {
      const safe = (str(input?.name, 120) || "video.mp4").replace(/[^\w.\-]+/g, "_");
      const path = `videos/${crypto.randomUUID()}-${safe}`;
      const { data, error } = await db.storage.from(BUCKET).createSignedUploadUrl(path);
      if (error) throw new FbError(`Storage: ${error.message}`);
      return json(200, { path, token: data.token, signedUrl: data.signedUrl });
    }

    if (action === "register_video") {
      const path = str(input?.path, 300);
      if (!path.startsWith("videos/")) return json(400, { error: "Bad path" });
      const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 3600);
      if (error || !data) throw new FbError(`Storage: ${error?.message ?? "no URL"}`);
      const r = await graph(`${account}/advideos`, "POST", { file_url: data.signedUrl, name: str(input?.name, 100) || path.split("/").pop() });
      return json(200, { video_id: r.id });
    }

    if (action === "video_status") {
      const id = String(input?.video_id ?? "");
      if (!/^\d+$/.test(id)) return json(400, { error: "Bad video id" });
      const r = await graph(id, "GET", { fields: "status,picture,thumbnails{uri,is_preferred}" });
      const thumbs = r.thumbnails?.data ?? [];
      const thumb = (thumbs.find((t: any) => t.is_preferred) ?? thumbs[0])?.uri ?? r.picture ?? null;
      return json(200, { status: r.status?.video_status ?? "processing", progress: r.status?.processing_progress ?? null, thumbnail: thumb });
    }

    if (action === "preview") {
      const id = String(input?.ad_id ?? "");
      if (!/^\d+$/.test(id)) return json(400, { error: "Bad ad id" });
      const format = ["MOBILE_FEED_STANDARD", "DESKTOP_FEED_STANDARD", "INSTAGRAM_STANDARD", "INSTAGRAM_STORY"].includes(input?.format) ? input.format : "MOBILE_FEED_STANDARD";
      const r = await graph(`${id}/previews`, "GET", { ad_format: format });
      return json(200, { html: r.data?.[0]?.body ?? null });
    }

    if (action === "ad_details") {
      const id = String(input?.ad_id ?? "");
      if (!/^\d+$/.test(id)) return json(400, { error: "Bad ad id" });
      const r = await graph(id, "GET", { fields: "name,status,effective_status,campaign{id,name},adset{id,name,daily_budget,lifetime_budget,targeting,optimization_goal,destination_type,billing_event,promoted_object,bid_strategy},creative{id,name,object_story_spec,thumbnail_url,image_url}" });
      const spec = r.creative?.object_story_spec ?? {};
      const link = spec.link_data ?? {}, video = spec.video_data ?? {};
      const cta = link.call_to_action ?? video.call_to_action ?? {};
      return json(200, {
        name: r.name, status: r.effective_status, campaign: r.campaign, adset: { id: r.adset?.id, name: r.adset?.name, daily_budget: r.adset?.daily_budget ? Number(r.adset.daily_budget) / 100 : null, targeting: r.adset?.targeting ?? null, optimization_goal: r.adset?.optimization_goal, destination_type: r.adset?.destination_type, billing_event: r.adset?.billing_event, promoted_object: r.adset?.promoted_object, bid_strategy: r.adset?.bid_strategy },
        creative: {
          format: video.video_id ? "video" : link.child_attachments ? "carousel" : "image",
          message: link.message ?? video.message ?? "", headline: link.name ?? video.title ?? "", description: link.description ?? video.link_description ?? "",
          cta: cta.type ?? null, form_id: cta.value?.lead_gen_form_id ?? null, image_hash: link.image_hash ?? null, video_id: video.video_id ?? null,
          thumbnail_url: r.creative?.thumbnail_url ?? r.creative?.image_url ?? video.image_url ?? null,
          cards: (link.child_attachments ?? []).map((c: any) => ({ image_hash: c.image_hash, headline: c.name, description: c.description })),
        },
      });
    }

    if (action === "duplicate") {
      // Facebook's /copies on an ad re-posts its creative, and old creatives carry the deprecated
      // standard_enhancements field (error 3858504). So the new ad is created fresh, pointing at the source creative (or a rebuilt / new creative).
      const adId = String(input?.ad_id ?? "");
      if (!/^\d+$/.test(adId)) return json(400, { error: "Bad ad id" });
      const level = input?.level === "adset" ? "adset" : "ad";
      const src = await graph(adId, "GET", { fields: "name,adset_id,campaign_id,creative{id,name,object_story_spec}" });
      const adName = str(input?.ad_name, 200) || `${src.name} - Copy`;
      let newAdsetId = String(src.adset_id);
      let newCampaignId = "";
      if (level === "adset") {
        // The account's campaigns use campaign budget + "Quality lead" ad sets, which the API can neither
        // copy nor add to. So the ad set is rebuilt in a NEW paused campaign with the same audience.
        const budget = int(input?.daily_budget) || 200;
        if (budget < 100) throw new FbError("Daily budget must be at least ₹100");
        const srcSet = await graph(String(src.adset_id), "GET", { fields: "name,targeting,campaign{name,special_ad_categories,special_ad_category_country}" });
        const cats = srcSet.campaign?.special_ad_categories ?? [];
        const realCats = Array.isArray(cats) ? cats.filter((x: string) => x && x !== "NONE") : [];
        const camp = await graph(`${account}/campaigns`, "POST", {
          name: str(input?.campaign_name, 200) || `${srcSet.campaign?.name ?? "Campaign"} - Copy`, objective: "OUTCOME_LEADS", status: "PAUSED", buying_type: "AUCTION",
          daily_budget: budget * 100, bid_strategy: "LOWEST_COST_WITHOUT_CAP",
          special_ad_categories: realCats, special_ad_category_country: realCats.length ? (srcSet.campaign?.special_ad_category_country ?? ["IN"]) : undefined, ...vo,
        });
        if (!validateOnly) {
          newCampaignId = String(camp.id);
          try {
            const t = { ...(srcSet.targeting ?? {}) };
            const set = await graph(`${account}/adsets`, "POST", {
              name: str(input?.adset_name, 200) || `${srcSet.name} - Copy`, campaign_id: newCampaignId, status: "PAUSED",
              billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", destination_type: "ON_AD", promoted_object: { page_id: pageId }, targeting: t,
            });
            newAdsetId = String(set.id);
          } catch (e) {
            await graph(newCampaignId, "POST", { status: "DELETED" }).catch(() => {});
            throw e;
          }
        }
      }
      const makeAd = (creative: Record<string, unknown>) =>
        graph(`${account}/ads`, "POST", { name: adName, adset_id: newAdsetId, creative, status: "PAUSED", ...vo });
      let ad: any;
      try {
        if (input?.creative) {
          const cr = await graph(`${account}/adcreatives`, "POST", buildCreative(input.creative, pageId));
          ad = await makeAd({ creative_id: cr.id });
        } else {
          try {
            ad = await makeAd({ creative_id: src.creative?.id });
          } catch (e) {
            // Old creative refused: rebuild it from its story spec, without the enhancements field.
            const spec = src.creative?.object_story_spec;
            if (!spec) throw e;
            const clean = JSON.parse(JSON.stringify(spec));
            for (const k of ["link_data", "video_data"]) if (clean[k]) { delete clean[k].image_url; if (k === "link_data" && clean[k].picture && clean[k].image_hash) delete clean[k].picture; }
            const cr = await graph(`${account}/adcreatives`, "POST", { name: `${src.creative?.name ?? adName} - Copy`, object_story_spec: clean });
            ad = await makeAd({ creative_id: cr.id });
          }
        }
      } catch (e) {
        if (newCampaignId) await graph(newCampaignId, "POST", { status: "DELETED" }).catch(() => {});
        throw e;
      }
      if (validateOnly) return json(200, { ok: true, validate_only: true });
      const newAdId = String(ad.id);
      await db.from("fb_ad_builds").insert({ kind: `duplicate_${level}`, by_email: email, source_ad_id: adId, ad_id: newAdId, adset_id: newAdsetId, campaign_id: newCampaignId || src.campaign_id, ok: true });
      return json(200, { ad_id: newAdId, adset_id: newAdsetId, campaign_id: newCampaignId || String(src.campaign_id) });
    }

    if (action === "add_ad") {
      // A new ad inside an existing ad set (also an empty one). Created PAUSED.
      const adsetId = String(input?.adset_id ?? "");
      if (!/^\d+$/.test(adsetId)) return json(400, { error: "Bad ad set id" });
      const set = await graph(adsetId, "GET", { fields: "account_id,campaign_id,name" });
      if (String(set.account_id) !== String(state.ad_account_id)) return json(404, { error: "Ad set not found in this ad account" });
      const spec = buildCreative(input?.ad, pageId);
      if (validateOnly) {
        await graph(`${account}/adcreatives`, "POST", { ...spec, ...vo });
        return json(200, { ok: true, validate_only: true });
      }
      const cr = await graph(`${account}/adcreatives`, "POST", spec);
      const ad = await graph(`${account}/ads`, "POST", { name: str(input?.ad?.name, 200) || spec.name, adset_id: adsetId, creative: { creative_id: cr.id }, status: "PAUSED" });
      await db.from("fb_ad_builds").insert({ kind: "add_ad", by_email: email, ad_id: String(ad.id), adset_id: adsetId, campaign_id: String(set.campaign_id), ok: true });
      return json(200, { ad_id: String(ad.id), adset_id: adsetId, campaign_id: String(set.campaign_id) });
    }

    if (action === "add_adset") {
      // A new ad set (Leads, instant form) with its first ad inside an existing campaign. Both PAUSED.
      const campaignId = String(input?.campaign_id ?? "");
      if (!/^\d+$/.test(campaignId)) return json(400, { error: "Bad campaign id" });
      const camp = await graph(campaignId, "GET", { fields: "account_id,objective,daily_budget,lifetime_budget,name" });
      if (String(camp.account_id) !== String(state.ad_account_id)) return json(404, { error: "Campaign not found in this ad account" });
      if (!["OUTCOME_LEADS", "LEAD_GENERATION"].includes(camp.objective)) throw new FbError(`This campaign's objective is ${camp.objective}; lead-form ad sets need a Leads campaign`, "adset");
      const s = input?.adset ?? {};
      const cbo = !!(Number(camp.daily_budget) || Number(camp.lifetime_budget));
      const setBudget = int(s?.daily_budget);
      if (!cbo && setBudget < 100) throw new FbError("Ad set daily budget must be at least ₹100", "adset");
      const spec = buildCreative(input?.ad, pageId);
      const start = s?.start_time ? new Date(s.start_time) : null;
      const end = s?.end_time ? new Date(s.end_time) : null;
      const step = async <T,>(name: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { throw new FbError(e instanceof Error ? e.message : String(e), name); } };
      const set = await step("adset", () => graph(`${account}/adsets`, "POST", {
        name: str(s?.name, 200) || `${camp.name} - ad set`, campaign_id: campaignId, status: "PAUSED",
        billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", destination_type: "ON_AD", promoted_object: { page_id: pageId },
        daily_budget: cbo ? undefined : setBudget * 100, bid_strategy: cbo ? undefined : "LOWEST_COST_WITHOUT_CAP",
        start_time: start && !isNaN(+start) ? start.toISOString() : undefined, end_time: end && !isNaN(+end) ? end.toISOString() : undefined,
        targeting: buildTargeting(s?.targeting), ...vo,
      }));
      if (validateOnly) {
        await step("creative", () => graph(`${account}/adcreatives`, "POST", { ...spec, ...vo }));
        return json(200, { ok: true, validate_only: true });
      }
      const adsetId = String(set.id);
      try {
        const cr = await step("creative", () => graph(`${account}/adcreatives`, "POST", spec));
        const ad = await step("ad", () => graph(`${account}/ads`, "POST", { name: str(input?.ad?.name, 200) || spec.name, adset_id: adsetId, creative: { creative_id: cr.id }, status: "PAUSED" }));
        await db.from("fb_ad_builds").insert({ kind: "add_adset", by_email: email, ad_id: String(ad.id), adset_id: adsetId, campaign_id: campaignId, ok: true });
        return json(200, { ad_id: String(ad.id), adset_id: adsetId, campaign_id: campaignId });
      } catch (e) {
        // Leave nothing half-built: remove the ad set created a moment ago.
        await graph(adsetId, "POST", { status: "DELETED" }).catch(() => {});
        throw e;
      }
    }

    // Editing. edit_details {level, id} reads the current values; edit {level, id, ...} saves changes.
    if (action === "edit_details" || action === "edit") {
      const level = ["campaign", "adset", "ad"].includes(input?.level) ? input.level : "";
      const id = String(input?.id ?? "");
      if (!level || !/^\d+$/.test(id)) return json(400, { error: "Bad request" });
      const fields = level === "campaign" ? "account_id,name,effective_status,objective,daily_budget,lifetime_budget"
        : level === "adset" ? "account_id,name,effective_status,optimization_goal,daily_budget,lifetime_budget,start_time,end_time,targeting,campaign{id,name,daily_budget,lifetime_budget}"
        : "account_id,name,effective_status,campaign{id,name},adset{id,name},creative{id,name,object_story_spec,thumbnail_url,image_url}";
      const cur = await graph(id, "GET", { fields });
      if (String(cur.account_id) !== String(state.ad_account_id)) return json(404, { error: "Not found in this ad account" });
      if (["ARCHIVED", "DELETED"].includes(cur.effective_status)) throw new FbError(`This ${level} is ${cur.effective_status.toLowerCase()} and cannot be edited`);
      const rupees = (v: unknown) => (Number(v) ? Number(v) / 100 : null);

      if (action === "edit_details") {
        if (level === "campaign") return json(200, { name: cur.name, status: cur.effective_status, objective: cur.objective, daily_budget: rupees(cur.daily_budget), lifetime_budget: rupees(cur.lifetime_budget) });
        if (level === "adset") {
          const cbo = !!(Number(cur.campaign?.daily_budget) || Number(cur.campaign?.lifetime_budget));
          return json(200, { name: cur.name, status: cur.effective_status, optimization_goal: cur.optimization_goal, daily_budget: rupees(cur.daily_budget), lifetime_budget: rupees(cur.lifetime_budget),
            campaign_budget: cbo, campaign: cur.campaign, start_time: cur.start_time ?? null, end_time: cur.end_time ?? null, targeting: cur.targeting ?? {} });
        }
        const spec = cur.creative?.object_story_spec ?? {};
        const link = spec.link_data ?? {}, video = spec.video_data ?? {};
        const cta = link.call_to_action ?? video.call_to_action ?? {};
        return json(200, { name: cur.name, status: cur.effective_status, campaign: cur.campaign, adset: cur.adset, creative: {
          format: video.video_id ? "video" : link.child_attachments ? "carousel" : "image",
          message: link.message ?? video.message ?? "", headline: link.name ?? video.title ?? "", description: link.description ?? video.link_description ?? "",
          cta: cta.type ?? "SIGN_UP", form_id: cta.value?.lead_gen_form_id ?? "", image_hash: link.image_hash ?? "", video_id: video.video_id ?? "",
          thumbnail_url: cur.creative?.thumbnail_url ?? cur.creative?.image_url ?? video.image_url ?? "",
          cards: (link.child_attachments ?? []).map((c: any) => ({ image_hash: c.image_hash, headline: c.name, description: c.description })),
        } });
      }

      // edit: only the values that were sent are changed.
      const update: Record<string, unknown> = {};
      const name = str(input?.name, 200);
      if (name && name !== cur.name) update.name = name;
      const changed: string[] = [];
      if (level === "campaign") {
        const b = int(input?.daily_budget);
        if (b) {
          if (!Number(cur.daily_budget)) throw new FbError("This campaign has no daily campaign budget; change the budget on its ad sets");
          if (b < 100) throw new FbError("Daily budget must be at least ₹100");
          if (b * 100 !== Number(cur.daily_budget)) update.daily_budget = b * 100;
        }
      } else if (level === "adset") {
        const b = int(input?.daily_budget);
        if (b) {
          if (!Number(cur.daily_budget)) throw new FbError("This ad set uses the campaign budget; change the budget on the campaign");
          if (b < 100) throw new FbError("Daily budget must be at least ₹100");
          if (b * 100 !== Number(cur.daily_budget)) update.daily_budget = b * 100;
        }
        if (input?.start_time !== undefined) { const d = input.start_time ? new Date(input.start_time) : null; if (d && !isNaN(+d)) update.start_time = d.toISOString(); }
        if (input?.end_time !== undefined) { const d = input.end_time ? new Date(input.end_time) : null; update.end_time = d && !isNaN(+d) ? d.toISOString() : 0; }
        if (input?.targeting) {
          // Start from the ad set's own targeting so settings this form does not show (pins, exclusions,
          // languages, placements...) are kept; replace only what the form edits.
          const t = { ...(cur.targeting ?? {}) };
          const next = buildTargeting(input.targeting);
          const geo = { ...(t.geo_locations ?? {}) };
          for (const k of ["cities", "regions", "countries"]) { if (next.geo_locations[k]) geo[k] = next.geo_locations[k]; else delete geo[k]; }
          if (input.targeting.keep_pins === false) delete geo.custom_locations;
          if (input.targeting.countries?.length === 0 && geo.countries?.[0] === "IN" && (geo.cities || geo.regions || geo.custom_locations)) delete geo.countries;
          if (!geo.cities && !geo.regions && !geo.countries && !geo.custom_locations) throw new FbError("Add at least one location");
          t.geo_locations = geo;
          t.age_min = next.age_min; t.age_max = next.age_max;
          if (next.genders) t.genders = next.genders; else delete t.genders;
          if (next.flexible_spec) t.flexible_spec = next.flexible_spec; else delete t.flexible_spec;
          t.targeting_automation = { ...(t.targeting_automation ?? {}), advantage_audience: next.targeting_automation.advantage_audience };
          delete t.age_range;
          update.targeting = t;
        }
      } else if (input?.creative) {
        // A creative cannot be changed in place: a new one is made and the ad is pointed at it (Facebook reviews the ad again).
        const cr = await graph(`${account}/adcreatives`, "POST", buildCreative(input.creative, pageId));
        update.creative = { creative_id: cr.id };
        changed.push("creative");
      }
      if (!Object.keys(update).length) return json(200, { ok: true, unchanged: true });
      for (const k of Object.keys(update)) if (k !== "creative") changed.push(k);
      try {
        await graph(id, "POST", update);
      } catch (e) {
        await db.from("fb_ad_actions").insert({ ad_id: id, ad_name: `${level}: ${cur.name}`, action: `edit_${level}`, by_email: email, ok: false, error: (e instanceof Error ? e.message : "error").slice(0, 500) });
        throw e;
      }
      if (level === "ad" && update.name) await db.from("fb_ads").update({ name: update.name }).eq("ad_id", id);
      if (level === "adset" && update.name) await db.from("fb_ads").update({ adset_name: update.name }).eq("adset_id", id);
      if (level === "campaign" && update.name) await db.from("fb_ads").update({ campaign_name: update.name }).eq("campaign_id", id);
      await db.from("fb_ad_actions").insert({ ad_id: id, ad_name: `${level}: ${update.name ?? cur.name}`, action: `edit_${level}`, by_email: email, ok: true, status_after: changed.join(", ") });
      return json(200, { ok: true, changed });
    }

    if (action === "create") {
      // Always a new campaign, built like the account's own campaigns: campaign budget (CBO) on the
      // campaign, lead-form optimisation on the ad set. To add an ad to an existing campaign, use duplicate.
      const c = input?.campaign ?? {}, s = input?.adset ?? {}, a = input?.ad ?? {};
      const created: Record<string, string> = {};
      const step = async <T,>(name: string, fn: () => Promise<T>) => { try { return await fn(); } catch (e) { throw new FbError(e instanceof Error ? e.message : String(e), name); } };
      const budget = int(c?.daily_budget ?? s?.daily_budget);
      if (budget < 100) throw new FbError("Daily budget must be at least ₹100", "campaign");
      const creativeSpec = buildCreative(a, pageId); // check the ad's inputs before creating anything
      const countries = (Array.isArray(c?.special_countries) ? c.special_countries : []).map((x: any) => String(x).toUpperCase()).filter((x: string) => /^[A-Z]{2}$/.test(x));
      const housing = c?.housing === true;

      const campaign = await step("campaign", () => graph(`${account}/campaigns`, "POST", {
        name: str(c?.name, 200) || "Lead campaign", objective: "OUTCOME_LEADS", status: "PAUSED", buying_type: "AUCTION",
        daily_budget: budget * 100, bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        special_ad_categories: housing ? ["HOUSING"] : [], special_ad_category_country: housing ? (countries.length ? countries : ["IN"]) : undefined, ...vo,
      }));
      if (validateOnly) {
        // Facebook cannot check an ad set without a real campaign; check it against the campaign given for testing.
        const testCampaign = String(input?.validate_campaign_id ?? "");
        if (/^\d+$/.test(testCampaign)) {
          await step("adset", () => graph(`${account}/adsets`, "POST", {
            name: "validate", campaign_id: testCampaign, status: "PAUSED", billing_event: "IMPRESSIONS", optimization_goal: String(input?.validate_optimization ?? "LEAD_GENERATION"),
            destination_type: "ON_AD", promoted_object: { page_id: pageId }, targeting: buildTargeting(s?.targeting), ...vo,
          }));
        }
        await step("creative", () => graph(`${account}/adcreatives`, "POST", { ...creativeSpec, ...vo }));
        return json(200, { ok: true, validate_only: true });
      }
      created.campaign_id = String(campaign.id);

      const start = s?.start_time ? new Date(s.start_time) : null;
      const end = s?.end_time ? new Date(s.end_time) : null;
      try {
        const adset = await step("adset", () => graph(`${account}/adsets`, "POST", {
          name: str(s?.name, 200) || "Lead ad set", campaign_id: created.campaign_id, status: "PAUSED",
          billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", destination_type: "ON_AD", promoted_object: { page_id: pageId },
          start_time: start && !isNaN(+start) ? start.toISOString() : undefined, end_time: end && !isNaN(+end) ? end.toISOString() : undefined,
          targeting: buildTargeting(s?.targeting),
        }));
        created.adset_id = String(adset.id);
        const creative = await step("creative", () => graph(`${account}/adcreatives`, "POST", creativeSpec));
        created.creative_id = String(creative.id);
        const ad = await step("ad", () => graph(`${account}/ads`, "POST", { name: str(a?.name, 200) || "Lead ad", adset_id: created.adset_id, creative: { creative_id: creative.id }, status: "PAUSED" }));
        created.ad_id = String(ad.id);
      } catch (e) {
        // Leave nothing half-built: the paused campaign created a moment ago is removed with what is inside it.
        await graph(created.campaign_id, "POST", { status: "DELETED" }).catch(() => {});
        throw e;
      }
      await db.from("fb_ad_builds").insert({ kind: "create", by_email: email, ad_id: created.ad_id, adset_id: created.adset_id, campaign_id: created.campaign_id, ok: true });
      return json(200, created);
    }

    return json(400, { error: "Unknown action" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    const stepName = error instanceof FbError ? error.step : undefined;
    console.error("fb-ad-builder failed", action, stepName, message);
    if (!validateOnly && ["create", "duplicate", "add_ad", "add_adset"].includes(action)) {
      await db.from("fb_ad_builds").insert({ kind: action, by_email: email, ok: false, error: `${stepName ?? ""} ${message}`.trim().slice(0, 500) });
    }
    return json(500, { error: message, step: stepName });
  }
});
