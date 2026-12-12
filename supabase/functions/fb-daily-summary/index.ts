// Morning summary of yesterday's Facebook ads, sent as a phone notification to the CRM's admin devices
// (push_subscriptions with audience 'admin', VAPID keys from push_config). Saved in fb_daily_summaries.
// Started by pg_cron at 07:03 IST with x-run-key (supabase/cron.sql).
// Body: {"date": "YYYY-MM-DD"} (default yesterday IST), {"dry_run": true} builds it without sending or saving,
// {"force": true} sends again even if that day was already sent.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { createCipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";

const env = (key: string) => Deno.env.get(key) ?? "";
const json = (status: number, body: unknown) => Response.json(body, { status });
const DASHBOARD_URL = "https://fbmetrics.vercel.app/";

// ---------- Web Push (same scheme as the CRM's src/lib/web-push.server.ts) ----------
const b64url = (data: Buffer) => data.toString("base64url");
const fromB64url = (text: string) => Buffer.from(text, "base64url");
const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

// Signed with Web Crypto: it returns the raw r||s signature that ES256 JWTs need.
async function vapidHeader(endpoint: string, keys: { publicKey: string; privateKey: string }, subject: string) {
  const pub = fromB64url(keys.publicKey);
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)), ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (value: object) => b64url(Buffer.from(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(unsigned)));
  return `vapid t=${unsigned}.${b64url(signature)}, k=${keys.publicKey}`;
}
function encryptPayload(target: { p256dh: string; auth: string }, payload: string) {
  const salt = randomBytes(16);
  const serverKeys = createECDH("prime256v1"); serverKeys.generateKeys();
  const uaPublic = fromB64url(target.p256dh), authSecret = fromB64url(target.auth), asPublic = serverKeys.getPublicKey();
  const shared = serverKeys.computeSecret(uaPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(4096, 16); header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}
async function sendPush(target: { endpoint: string; p256dh: string; auth: string }, payload: string, keys: { publicKey: string; privateKey: string }) {
  const response = await fetch(target.endpoint, {
    method: "POST",
    headers: { TTL: "86400", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: await vapidHeader(target.endpoint, keys, "mailto:admin@maryanneliteproperties.com") },
    body: encryptPayload(target, payload),
  });
  if (!response.ok) console.error("push rejected", response.status, (await response.text().catch(() => "")).slice(0, 300));
  return response.status;
}

// ---------- summary ----------
const inr = (v: number) => "₹" + Math.round(v).toLocaleString("en-IN");
const short = (s: string, n = 28) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const isHiring = (...names: (string | null | undefined)[]) => names.some((n) => /hiring|recruit|vacancy|job/i.test(n ?? ""));
const istDay = (offset: number) => new Date(Date.now() + 5.5 * 3600000 + offset * 86400000).toISOString().slice(0, 10);
const label = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

Deno.serve(async (request) => {
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const { data: state } = await db.from("fb_metrics_state").select("run_key,target_cpl,summary_min_spend,last_error").maybeSingle();
  if (!state || request.headers.get("x-run-key") !== state.run_key) return json(403, { error: "Forbidden" });
  const input = await request.json().catch(() => ({}));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input?.date ?? "") ? input.date : istDay(-1);
  const dryRun = input?.dry_run === true;
  const target = Number(state.target_cpl) || 200;
  const minSpend = Number(state.summary_min_spend) || 300;

  if (!dryRun && !input?.force) {
    const { data: done } = await db.from("fb_daily_summaries").select("date").eq("date", date).maybeSingle();
    if (done) return json(200, { skipped: "already sent", date });
  }

  const [{ data: rows, error: e1 }, { data: ads, error: e2 }, { data: crm, error: e3 }] = await Promise.all([
    db.from("fb_ad_insights_daily").select("ad_id,ad_name,campaign_name,adset_name,spend,leads,impressions,link_clicks").eq("date", date),
    db.from("fb_ads").select("ad_id,name,effective_status,frequency_7d,campaign_name,adset_name"),
    db.from("facebook_leads").select("ad_id,meta_created_at,created_at").gte("created_at", new Date(Date.parse(date + "T00:00:00+05:30") - 86400000).toISOString()),
  ]);
  if (e1 || e2 || e3) return json(500, { error: (e1 ?? e2 ?? e3)!.message });

  const info = new Map((ads ?? []).map((a) => [a.ad_id, a]));
  const crmCount = (crm ?? []).filter((l) => {
    const t = new Date(Date.parse(l.meta_created_at ?? l.created_at) + 5.5 * 3600000).toISOString().slice(0, 10);
    return t === date;
  }).length;

  const perAd = (rows ?? []).map((r) => {
    const a = info.get(r.ad_id);
    const spend = Number(r.spend) || 0, leads = Number(r.leads) || 0;
    return { name: a?.name ?? r.ad_name ?? r.ad_id, spend, leads, cpl: leads ? spend / leads : null,
      ctr: Number(r.impressions) ? (Number(r.link_clicks) * 100) / Number(r.impressions) : null,
      hiring: isHiring(r.campaign_name, r.adset_name, a?.name ?? r.ad_name) };
  }).filter((a) => a.spend > 0);

  const spend = perAd.reduce((s, a) => s + a.spend, 0);
  const leads = perAd.reduce((s, a) => s + a.leads, 0);
  const cpl = leads ? spend / leads : null;

  // Same split as the dashboard: Best = CPL within target; Worst = 0 leads after minSpend, then CPL over target.
  const withLeads = perAd.filter((a) => a.leads > 0).sort((a, b) => a.cpl! - b.cpl!);
  const bestList = withLeads.filter((a) => Math.round(a.cpl!) <= target).slice(0, 10);
  const zeroList = perAd.filter((a) => a.leads === 0 && a.spend >= minSpend).sort((a, b) => b.spend - a.spend);
  const overList = withLeads.filter((a) => Math.round(a.cpl!) > target).reverse();
  const worstList = [...zeroList, ...overList].slice(0, 10);

  const alerts: string[] = [];
  for (const a of perAd) {
    if (a.leads === 0 && a.spend >= minSpend) alerts.push(`${short(a.name, 22)}: ${inr(a.spend)}, 0 leads`);
    else if (a.cpl != null && a.spend >= minSpend && a.cpl > target * 1.5) alerts.push(`${short(a.name, 22)}: CPL ${inr(a.cpl)}`);
  }
  for (const a of ads ?? []) if (a.effective_status === "ACTIVE" && Number(a.frequency_7d) >= 3.5) alerts.push(`${short(a.name ?? "", 22)}: frequency ${Number(a.frequency_7d).toFixed(1)}`);
  if (state.last_error) alerts.push("Facebook sync error — check the dashboard");

  const title = spend
    ? `📊 Yesterday (${label(date)}): ${inr(spend)} · ${leads} leads · CPL ${cpl ? inr(cpl) : "—"}`
    : `📊 Yesterday (${label(date)}): no ads ran`;
  const lines: string[] = [];
  if (spend) {
    lines.push(`${crmCount} leads reached the CRM`);
    lines.push(bestList.length ? `🏆 Best ${bestList.length} (within ${inr(target)} CPL):` : `🏆 Best: no ad within ${inr(target)} CPL`);
    bestList.forEach((a, i) => lines.push(`${i + 1}. ${short(a.name, 24)} — ${inr(a.cpl!)} (${a.leads})`));
    lines.push(worstList.length ? `⚠️ Worst ${worstList.length}:` : "⚠️ Worst: none 👍");
    worstList.forEach((a, i) => lines.push(`${i + 1}. ${short(a.name, 24)} — ${a.leads ? `${inr(a.cpl!)} (${a.leads})` : `${inr(a.spend)}, 0 leads`}`));
    lines.push(alerts.length ? `🔔 ${alerts.length} alert${alerts.length > 1 ? "s" : ""}: ${alerts.slice(0, 2).join("; ")}${alerts.length > 2 ? "…" : ""}` : "✅ No alerts");
  }
  const body = lines.join("\n");
  const data = { date, spend, leads, cpl, crm_leads: crmCount, target_cpl: target, best: bestList, worst: worstList, alerts };

  if (dryRun) return json(200, { title, body, data });

  const { data: cfg } = await db.from("push_config").select("vapid_public,vapid_private").eq("id", 1).maybeSingle();
  const { data: subs } = await db.from("push_subscriptions").select("endpoint,p256dh,auth").eq("audience", "admin");
  let sent = 0;
  if (cfg) {
    const keys = { publicKey: cfg.vapid_public, privateKey: cfg.vapid_private };
    for (const sub of subs ?? []) {
      const status = await sendPush(sub, JSON.stringify({ title, body, tag: "fb-daily-summary", url: DASHBOARD_URL }), keys).catch((e) => { console.error("push failed", e?.message); return 0; });
      if (status === 404 || status === 410) await db.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      if (status >= 200 && status < 300) sent += 1;
    }
  }
  await db.from("fb_daily_summaries").upsert({ date, title, body, data, sent, created_at: new Date().toISOString() });
  return json(200, { date, sent, devices: subs?.length ?? 0, title, body });
});
