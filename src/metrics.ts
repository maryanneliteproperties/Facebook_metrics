import { supabase } from "./supabase";

export type DailyRow = {
  ad_id: string;
  date: string;
  ad_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  adset_name: string | null;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  link_clicks: number;
  leads: number;
  video_3s_views: number;
  thruplays: number;
  post_engagement: number;
  messaging_started: number;
};

export type AdInfo = {
  ad_id: string;
  name: string | null;
  status: string | null;
  effective_status: string | null;
  adset_status: string | null;
  campaign_status: string | null;
  campaign_name: string | null;
  adset_name: string | null;
  thumbnail_url: string | null;
  created_time: string | null;
  reach_7d: number | null;
  frequency_7d: number | null;
  reach_30d: number | null;
  frequency_30d: number | null;
};

export type CrmRow = { ad_id: string; crm_leads: number; assigned: number; contacted: number; site_visits: number };

export type Totals = {
  spend: number;
  impressions: number;
  clicks: number;
  link_clicks: number;
  leads: number;
  video_3s_views: number;
  thruplays: number;
  post_engagement: number;
  messaging_started: number;
  crm_leads: number;
  contacted: number;
  site_visits: number;
};

export type AdStats = Totals & {
  ad_id: string;
  name: string;
  campaign: string;
  adset: string;
  status: string;
  ownStatus: string | null;
  parentPaused: boolean;
  active: boolean;
  thumbnail: string | null;
  frequency_7d: number | null;
  days: number;
  hiring: boolean;
};

// Hiring / recruitment ads are not sent to the CRM on purpose, and their CPL is not a land-lead CPL.
export const isHiring = (...names: (string | null | undefined)[]) => names.some((n) => /hiring|recruit|vacancy|job/i.test(n ?? ""));

export type Settings = { targetCpl: number; minSpend: number };

export const defaultSettings: Settings = { targetCpl: 150, minSpend: 1000 };

export function loadSettings(): Settings {
  try {
    return { ...defaultSettings, ...JSON.parse(localStorage.getItem("fb-metrics-settings") || "{}") };
  } catch {
    return defaultSettings;
  }
}
// Shared targets (same for every viewer and device; the morning notification uses them too).
export type SharedTargets = Settings & { updatedBy: string | null; updatedAt: string | null; canEdit: boolean };
export async function loadSharedTargets(): Promise<SharedTargets | null> {
  const { data, error } = await supabase.rpc("fb_metrics_get_targets");
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row) return null;
  return { targetCpl: Number(row.target_cpl), minSpend: Number(row.min_spend), updatedBy: row.updated_by ?? null, updatedAt: row.updated_at ?? null, canEdit: row.can_edit === true };
}
export async function saveSharedTargets(s: Settings) {
  const { error } = await supabase.rpc("fb_metrics_set_targets", { p_target_cpl: s.targetCpl, p_min_spend: s.minSpend });
  if (error) throw error;
}

// Admin PIN path (for a viewer who knows the PIN). The PIN is checked on the server; it is kept only in memory.
async function adminCall(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("fb-metrics-admin", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return data;
}
export const checkAdminPin = (pin: string) => adminCall({ action: "check", pin });
export const saveTargetsWithPin = (pin: string, s: Settings) => adminCall({ action: "set_targets", pin, target_cpl: s.targetCpl, min_spend: s.minSpend });

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem("fb-metrics-settings", JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// ---------- derived numbers ----------
const div = (a: number, b: number) => (b > 0 ? a / b : null);
export const cpl = (t: Totals) => div(t.spend, t.leads);
export const ctr = (t: Totals) => div(t.link_clicks * 100, t.impressions);
export const cpc = (t: Totals) => div(t.spend, t.link_clicks);
export const cpm = (t: Totals) => div(t.spend * 1000, t.impressions);
export const hookRate = (t: Totals) => div(t.video_3s_views * 100, t.impressions);
export const holdRate = (t: Totals) => div(t.thruplays * 100, t.video_3s_views);
// Image ads also report a few stray "video views"; call it a video ad only when 3-sec views are at least 2% of impressions.
export const isVideoAd = (t: Totals) => t.video_3s_views >= 50 && t.video_3s_views >= t.impressions * 0.02;
export const costPerVisit = (t: Totals) => div(t.spend, t.site_visits);
export const contactRate = (t: Totals) => div(t.contacted * 100, t.crm_leads);

export const emptyTotals = (): Totals => ({
  spend: 0, impressions: 0, clicks: 0, link_clicks: 0, leads: 0, video_3s_views: 0, thruplays: 0,
  post_engagement: 0, messaging_started: 0, crm_leads: 0, contacted: 0, site_visits: 0,
});

const metricKeys = ["spend", "impressions", "clicks", "link_clicks", "leads", "video_3s_views", "thruplays", "post_engagement", "messaging_started"] as const;

export function addRow(t: Totals, r: DailyRow) {
  for (const k of metricKeys) t[k] += Number(r[k]) || 0;
}

// ---------- formatting (Indian style) ----------
const inr0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
export const money = (v: number | null | undefined, decimals = false) =>
  v == null || !isFinite(v) ? "—" : "₹" + (decimals ? inr2 : inr0).format(v);
export const count = (v: number | null | undefined) => (v == null ? "—" : inr0.format(v));
export const pct = (v: number | null | undefined) => (v == null ? "—" : v.toFixed(2) + "%");
export const compact = (v: number) =>
  v >= 1e7 ? (v / 1e7).toFixed(2) + " Cr" : v >= 1e5 ? (v / 1e5).toFixed(2) + " L" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K" : inr0.format(v);

// ---------- dates (IST) ----------
export const istToday = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export const dayLabel = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

// ---------- loading ----------
async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function loadData(since: string, until: string) {
  const [daily, ads, crm] = await Promise.all([
    pageAll<DailyRow>((a, b) =>
      supabase
        .from("fb_ad_insights_daily")
        .select("ad_id,date,ad_name,campaign_id,campaign_name,adset_name,spend,impressions,reach,clicks,link_clicks,leads,video_3s_views,thruplays,post_engagement,messaging_started")
        .gte("date", since)
        .lte("date", until)
        .order("date")
        .range(a, b),
    ),
    pageAll<AdInfo>((a, b) =>
      supabase
        .from("fb_ads")
        .select("ad_id,name,status,effective_status,adset_status,campaign_status,campaign_name,adset_name,thumbnail_url,created_time,reach_7d,frequency_7d,reach_30d,frequency_30d")
        .range(a, b),
    ),
    supabase.rpc("fb_metrics_crm_stats", { p_since: since, p_until: until }).then(({ data, error }) => {
      if (error) throw error;
      return (data ?? []) as CrmRow[];
    }),
  ]);
  return { daily, ads, crm };
}

export function buildAdStats(daily: DailyRow[], ads: AdInfo[], crm: CrmRow[]): AdStats[] {
  const info = new Map(ads.map((a) => [a.ad_id, a]));
  const crmMap = new Map(crm.map((c) => [c.ad_id, c]));
  const map = new Map<string, AdStats>();
  const daysSeen = new Map<string, Set<string>>();
  for (const r of daily) {
    let s = map.get(r.ad_id);
    if (!s) {
      const a = info.get(r.ad_id);
      const status = a?.effective_status ?? "UNKNOWN";
      s = {
        ...emptyTotals(),
        ad_id: r.ad_id,
        name: a?.name ?? r.ad_name ?? r.ad_id,
        campaign: a?.campaign_name ?? r.campaign_name ?? "—",
        adset: a?.adset_name ?? r.adset_name ?? "—",
        status,
        ownStatus: a?.status ?? null,
        parentPaused: a?.campaign_status === "PAUSED" || a?.adset_status === "PAUSED" || status === "CAMPAIGN_PAUSED" || status === "ADSET_PAUSED",
        active: status === "ACTIVE",
        thumbnail: a?.thumbnail_url ?? null,
        frequency_7d: a?.frequency_7d ?? null,
        days: 0,
        hiring: isHiring(a?.campaign_name ?? r.campaign_name, a?.adset_name ?? r.adset_name, a?.name ?? r.ad_name),
      };
      map.set(r.ad_id, s);
      daysSeen.set(r.ad_id, new Set());
    }
    addRow(s, r);
    if (Number(r.impressions) > 0) daysSeen.get(r.ad_id)!.add(r.date);
  }
  for (const [id, s] of map) {
    s.days = daysSeen.get(id)!.size;
    const c = crmMap.get(id);
    if (c) {
      s.crm_leads = Number(c.crm_leads);
      s.contacted = Number(c.contacted);
      s.site_visits = Number(c.site_visits);
    }
  }
  return [...map.values()];
}

export type Alert = { level: "high" | "medium"; ad: AdStats; title: string; detail: string };

export function buildAlerts(stats: AdStats[], s: Settings): Alert[] {
  const out: Alert[] = [];
  for (const ad of stats) {
    if (!ad.active) continue;
    const adCpl = cpl(ad);
    if (ad.spend >= s.minSpend && ad.leads === 0)
      out.push({ level: "high", ad, title: "Spend aagudhu, lead illa", detail: `${money(ad.spend)} selavu, 0 leads. Pause pannunga illa creative maathunga.` });
    else if (adCpl != null && ad.spend >= s.minSpend && adCpl > s.targetCpl * 1.5)
      out.push({ level: "high", ad, title: "CPL romba adhigam", detail: `CPL ${money(adCpl)} — target ${money(s.targetCpl)} vida 50%+ adhigam.` });
    else if (adCpl != null && ad.spend >= s.minSpend && adCpl > s.targetCpl)
      out.push({ level: "medium", ad, title: "CPL target-a thaandiduchu", detail: `CPL ${money(adCpl)} vs target ${money(s.targetCpl)}.` });
    if ((ad.frequency_7d ?? 0) >= 3.5)
      out.push({ level: "medium", ad, title: "Ad fatigue (Frequency)", detail: `Last 7 days frequency ${ad.frequency_7d?.toFixed(2)}. Pudhu creative podunga illa audience maathunga.` });
    const adCtr = ctr(ad);
    if (adCtr != null && ad.impressions >= 2000 && adCtr < 1)
      out.push({ level: "medium", ad, title: "CTR kammi", detail: `Link CTR ${pct(adCtr)} (1% ku keezha). Hook / first 3 seconds / headline maathunga.` });
    const hook = hookRate(ad);
    if (hook != null && isVideoAd(ad) && ad.impressions >= 2000 && hook < 20)
      out.push({ level: "medium", ad, title: "Video hook weak", detail: `Hook rate ${pct(hook)} (25% mela irukanum). Video starting maathunga.` });
    if (!ad.hiring && ad.leads >= 10 && ad.crm_leads < ad.leads * 0.7)
      out.push({ level: "medium", ad, title: "CRM la leads missing", detail: `Facebook ${ad.leads} leads solludhu, CRM la ${ad.crm_leads} mattum. Form mapping check pannunga.` });
  }
  return out.sort((a, b) => (a.level === b.level ? b.ad.spend - a.ad.spend : a.level === "high" ? -1 : 1));
}

// ---------- pause / resume ----------
export type AdAction = "pause" | "resume";
export type ActionLog = { id: number; ad_name: string | null; action: string; include_parents: boolean; by_email: string; ok: boolean; error: string | null; status_after: string | null; created_at: string };

// Which button an ad gets: Pause when it is running, Resume when it (or its campaign / ad set) is paused.
export function availableAction(ad: AdStats): AdAction | null {
  if (ad.status === "ACTIVE") return "pause";
  if (ad.ownStatus === "PAUSED" || ad.parentPaused) return "resume";
  return null;
}

export async function runAdAction(adId: string, action: AdAction, includeParents: boolean) {
  const { data, error } = await supabase.functions.invoke("fb-ad-control", { body: { ad_id: adId, action, include_parents: includeParents } });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return data as { effective_status: string };
}

export async function loadActions(): Promise<ActionLog[]> {
  const { data, error } = await supabase.from("fb_ad_actions").select("id,ad_name,action,include_parents,by_email,ok,error,status_after,created_at").order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  return (data ?? []) as ActionLog[];
}
