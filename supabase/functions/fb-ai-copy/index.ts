// Writes Tamil lead-ad copy with Gemini, using the account's own best ads as style examples.
// POST {project, price?, points?, angle?, notes?} -> {variants: [{angle, primary_text, headline, description}], examples: n}
// POST {action: "names", level: "campaign" | "adset", project, context?} -> {names: [3]}
// Caller: a signed-in dashboard viewer. Secrets: GEMINI_API_KEY; FB_ADS_ACCESS_TOKEN or META_PAGE_ACCESS_TOKEN (to read the example ads' text).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const env = (key: string) => Deno.env.get(key) ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
const ANGLES: Record<string, string> = {
  mix: "three different angles: 1) price / value shock, 2) lifestyle (peace, family, weekend home), 3) NRI / investment for people living abroad",
  price: "all three on price / value, each with a different hook",
  lifestyle: "all three on lifestyle (peace, nature, family), each with a different hook",
  nri: "all three for NRIs living abroad (Gulf, Singapore), each with a different hook",
  investment: "all three on long-term investment value, without promising any returns",
};

// The account's best lead ads (lowest cost per lead, enough spend) in the last 90 days, with their text.
async function bestExamples(db: any) {
  const { data: state } = await db.from("fb_metrics_state").select("min_spend").maybeSingle();
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const { data: rows } = await db.from("fb_ad_insights_daily").select("ad_id,ad_name,spend,leads").gte("date", since).limit(20000);
  const by = new Map<string, { spend: number; leads: number; name: string }>();
  for (const r of rows ?? []) {
    const t = by.get(r.ad_id) ?? { spend: 0, leads: 0, name: r.ad_name };
    t.spend += Number(r.spend) || 0; t.leads += Number(r.leads) || 0;
    by.set(r.ad_id, t);
  }
  const minSpend = Math.min(Number(state?.min_spend ?? 1000), 1500);
  const top = [...by.entries()]
    .filter(([, t]) => t.spend >= minSpend && t.leads >= 5 && !/hiring|recruit|vacancy|job/i.test(t.name))
    .sort((a, b) => a[1].spend / a[1].leads - b[1].spend / b[1].leads)
    .slice(0, 5);
  const token = env("FB_ADS_ACCESS_TOKEN") || env("META_PAGE_ACCESS_TOKEN");
  const version = env("META_GRAPH_VERSION") || "v23.0";
  const out = await Promise.all(top.map(async ([id, t]) => {
    try {
      const url = new URL(`https://graph.facebook.com/${version}/${id}`);
      url.searchParams.set("fields", "creative{object_story_spec}");
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
      const b = await r.json();
      const spec = b?.creative?.object_story_spec ?? {};
      const link = spec.link_data ?? {}, video = spec.video_data ?? {};
      const text = link.message ?? video.message ?? "";
      if (!text) return null;
      return { cpl: Math.round(t.spend / t.leads), text: String(text).slice(0, 900), headline: String(link.name ?? video.title ?? "").slice(0, 120) };
    } catch { return null; }
  }));
  return out.filter(Boolean) as { cpl: number; text: string; headline: string }[];
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: null };
  const email = auth?.user?.email?.toLowerCase();
  if (!email) return json(401, { error: "Sign in again" });
  const { data: viewer } = await db.from("fb_metrics_viewers").select("email").eq("email", email).maybeSingle();
  if (!viewer) return json(403, { error: "Forbidden" });
  const key = env("GEMINI_API_KEY");
  if (!key) return json(503, { error: "AI is not set up yet: add the GEMINI_API_KEY secret in Supabase (Edge Functions → Secrets)." });

  const input = await request.json().catch(() => ({}));
  const project = str(input?.project, 200);
  if (!project) return json(400, { error: "Enter the project / location" });

  // Name suggestions for a campaign or an ad set (English, short, easy to find in Ads Manager).
  if (input?.action === "names") {
    const level = input?.level === "adset" ? "ad set" : "campaign";
    const context = str(input?.context, 600);
    const month = new Date(Date.now() + 5.5 * 3600000).toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
    const p = `Suggest 3 short names for a Facebook ${level} of Mary Ann Elite Properties (land sales, Madurai).
Project / location: ${project}
${context ? `Details: ${context}
` : ""}Month: ${month}
Rules: English (place names in English letters), at most 45 characters, no emoji, words separated by " - ".
${level === "campaign" ? "Pattern idea: <Project / place> - <what is sold or the offer> - <Mon YYYY>." : "Pattern idea: <place + radius> - <age range> - <audience or angle>. Use the details given; do not invent targeting."}
Return JSON only: {"names":["...","...","..."]}`;
    for (const model of MODELS) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: p }] }], generationConfig: { temperature: 0.7, responseMimeType: "application/json" } }),
          signal: AbortSignal.timeout(30000),
        });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) { if (r.status === 400 || r.status === 401 || r.status === 403) break; continue; }
        const text = b?.candidates?.[0]?.content?.parts?.map((x: any) => x.text ?? "").join("") ?? "";
        const names = (JSON.parse(text.replace(/^```(json)?|```$/g, "").trim())?.names ?? []).map((n: unknown) => str(n, 80)).filter(Boolean).slice(0, 3);
        if (names.length) return json(200, { names });
      } catch { /* next model */ }
    }
    return json(502, { error: "AI could not suggest names right now." });
  }
  const price = str(input?.price, 300), points = str(input?.points, 1200), notes = str(input?.notes, 600);
  const angle = ANGLES[String(input?.angle)] ? String(input.angle) : "mix";

  const examples = await bestExamples(db);
  const exampleText = examples.length
    ? examples.map((e, i) => `Example ${i + 1} (cost per lead ₹${e.cpl}):\nHeadline: ${e.headline}\n${e.text}`).join("\n\n---\n\n")
    : "(no examples available)";

  const prompt = `You write Facebook / Instagram lead-form ad copy for Mary Ann Elite Properties, a land and plot seller in Madurai, Tamil Nadu.
Write in spoken Tamil the way people in Madurai talk, in Tamil script, mixing common English words (Farmhouse, Site visit, Plot, EMI, Weekend) as the examples do. Not literary Tamil.

FACTS YOU MAY USE (use only these; never invent anything else):
Project / location: ${project}
Price / offer: ${price || "(not given — do not mention any price)"}
Key points: ${points || "(none)"}
Extra notes: ${notes || "(none)"}

STRICT RULES:
- Never add a fact that is not listed above: no approvals (DTCP, RERA, patta), distances, landmarks, amenities, discounts, deadlines or numbers that were not given.
- Never promise returns, profit, price rise or "guaranteed" anything. No words like 100%, guaranteed, double.
- No phone numbers or links (the ad opens a lead form).
- The first line is the hook and must work on its own within about 125 characters.
- primary_text: 4 to 9 short lines, a few fitting emoji, ending with a call to fill the form (for example "I'm interested" / form fill பண்ணுங்க).
- headline: at most 40 characters. description: at most 60 characters.
- Write ${ANGLES[angle]}.

These are this company's own best-performing ads. Match their tone, rhythm and emoji use, but do not copy their facts:

${exampleText}

Return JSON only: {"variants":[{"angle":"short English label","primary_text":"...","headline":"...","description":"..."}]} with exactly 3 variants.`;

  let lastError = "";
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.9, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(60000),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) { lastError = `${model}: ${b?.error?.message ?? r.status}`; if (r.status === 400 || r.status === 401 || r.status === 403) break; continue; }
      const text = b?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
      const parsed = JSON.parse(text.replace(/^```(json)?|```$/g, "").trim());
      const banned = /guarantee|100\s*%|double|உத்தரவாத|இரட்டிப்பு/i;
      const variants = (parsed?.variants ?? []).slice(0, 3).map((v: any) => ({
        angle: str(v?.angle, 40), primary_text: str(v?.primary_text, 2200), headline: str(v?.headline, 60), description: str(v?.description, 120),
        warning: banned.test(`${v?.primary_text} ${v?.headline} ${v?.description}`) ? "Check: may contain a promise Meta does not allow" : undefined,
      })).filter((v: any) => v.primary_text);
      if (!variants.length) { lastError = `${model}: empty answer`; continue; }
      return json(200, { variants, examples: examples.length, model });
    } catch (e) {
      lastError = `${model}: ${e instanceof Error ? e.message : "error"}`;
    }
  }
  console.error("fb-ai-copy failed", lastError);
  return json(502, { error: `AI could not write the copy right now. ${lastError.slice(0, 200)}` });
});
