// Makes the background photo for an image ad with Gemini (no text in the picture; the dashboard
// draws the Tamil text, price, logo and phone numbers on top so the spelling is always right).
// POST {action: "scene", scene, style?, ratio?: "1:1" | "4:5"} -> {image: base64 PNG/JPEG, mime, model}
// POST {action: "poster", ...facts, look, ref, ratio} -> full poster designed by AI (text included), then a
//   second model reads the poster back and lists any spelling / number mistakes -> {image, mime, model, issues}
// POST {action: "edit", image, mime, instruction} -> the same poster with one change made
// POST {action: "models"} -> image-capable Gemini models (also allowed with the cron run key, for checks).
//   poster / edit take provider: "openai" (gpt-image-2.6, default when OPENAI_API_KEY is set) or "gemini".
// Caller: a signed-in dashboard viewer. Secrets: GEMINI_API_KEY (also used for the spelling check), OPENAI_API_KEY.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const env = (key: string) => Deno.env.get(key) ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-run-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const API = "https://generativelanguage.googleapis.com/v1beta";
const STYLES: Record<string, string> = {
  farmland: "a wide, sunny agricultural farm land plot in rural Madurai, Tamil Nadu: red soil, rows of young coconut trees and mango trees, a clear blue sky, a dirt road at the edge",
  plots: "a freshly laid out residential plot layout near Madurai, Tamil Nadu: neat plot boundary stones, a new tar road through the middle, street lights, open sky, a few distant houses",
  farmhouse: "a small, pretty tiled-roof farmhouse with a verandah in the middle of green farm land with coconut trees near Madurai, Tamil Nadu, golden morning light",
  villa: "a modern independent house / villa in a gated layout in Madurai, Tamil Nadu, with a compound wall, plants and a clean road, evening light",
};


const SITE = "https://fbmetrics.vercel.app";
const REFS: Record<string, string> = { gold: "/ad-styles/gold-family.jpg", redgreen: "/ad-styles/red-green-poster.jpg" };
const LOOKS: Record<string, string> = {
  gold: "rich dark green and shiny gold, a glowing golden frame or ribbon around the price, a warm sunset sky",
  redgreen: "bold maroon red, bright yellow and green on a cream background, a big framed price box, a stamped badge",
  blue: "fresh sky blue, white and red, clean bright daylight",
};
async function fetchB64(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Could not load ${url}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { data: btoa(bin), mimeType: r.headers.get("content-type")?.split(";")[0] || "image/jpeg" };
}
// Pro models write text best, so they go first for posters.
const posterOrder = (models: string[]) => [...models.filter((m) => /pro/.test(m)), ...models.filter((m) => !/pro/.test(m))];

async function genImage(key: string, models: string[], parts: unknown[], ratio: string) {
  let lastError = "";
  for (const model of models.slice(0, 3)) {
    const r = await fetch(`${API}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratio } } }),
      signal: AbortSignal.timeout(120000),
    });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { lastError = `${model}: ${b?.error?.message ?? r.status}`; continue; }
    const part = (b?.candidates?.[0]?.content?.parts ?? []).find((p: any) => p.inlineData?.data || p.inline_data?.data);
    const data = part?.inlineData ?? part?.inline_data;
    if (!data?.data) { lastError = `${model}: no image returned`; continue; }
    return { image: data.data as string, mime: (data.mimeType ?? data.mime_type ?? "image/png") as string, model };
  }
  throw new Error(`AI could not make the image right now. ${lastError.slice(0, 200)}`);
}

// OpenAI image models (newest first). With images, the edits endpoint takes them as references / the base.
const OPENAI_MODELS = ["gpt-image-2.6-sunburst", "gpt-image-2.6-flare", "gpt-image-2.5-sunburst"];
const OPENAI_SIZE: Record<string, string> = { "1:1": "1024x1024", "4:5": "1024x1280", "3:4": "1008x1344" };
async function openaiImage(okey: string, prompt: string, images: { data: string; mime: string }[], ratio: string) {
  let lastError = "";
  for (const model of OPENAI_MODELS) {
    let r: Response;
    const common = { model, prompt, size: OPENAI_SIZE[ratio] ?? "1024x1024", quality: "high", output_format: "jpeg", output_compression: 92 };
    if (images.length) {
      const form = new FormData();
      for (const [k, v] of Object.entries(common)) form.append(k, String(v));
      images.forEach((im, i) => form.append("image[]", new Blob([Uint8Array.from(atob(im.data), (c) => c.charCodeAt(0))], { type: im.mime }), `ref-${i}.${im.mime.includes("png") ? "png" : "jpg"}`));
      r = await fetch("https://api.openai.com/v1/images/edits", { method: "POST", headers: { Authorization: `Bearer ${okey}` }, body: form, signal: AbortSignal.timeout(180000) });
    } else {
      r = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST", headers: { Authorization: `Bearer ${okey}`, "content-type": "application/json" },
        body: JSON.stringify(common), signal: AbortSignal.timeout(180000),
      });
    }
    const b = await r.json().catch(() => ({}));
    if (!r.ok) {
      lastError = `${model}: ${b?.error?.message ?? r.status}`;
      if (r.status === 401 || r.status === 429 || /billing|quota|safety|moderation/i.test(lastError)) break;
      continue;
    }
    const data = b?.data?.[0]?.b64_json;
    if (!data) { lastError = `${model}: no image returned`; continue; }
    return { image: data as string, mime: "image/jpeg", model };
  }
  throw new Error(`OpenAI could not make the image. ${lastError.slice(0, 220)}`);
}

// A text model reads the poster and compares it with the facts it should show.
async function checkPoster(key: string, image: { image: string; mime: string }, expected: string[]) {
  const prompt = `This is a real estate advertisement poster. It should show exactly these texts (Tamil and English):
${expected.map((t) => `- ${t}`).join("\n")}
Read every text in the poster. List only real problems: a word misspelt (wrong or missing Tamil letters, broken letters), a wrong digit in a price or phone number, a required text missing, or extra claims not in the list (approvals, distances, discounts, percentages).
Return JSON only: {"issues":["short English sentence", ...]} — an empty list if everything is correct.`;
  for (const model of ["gemini-3.8-flash", "gemini-3.6-flash"]) {
    try {
      const r = await fetch(`${API}/models/${model}:generateContent`, {
        method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ inlineData: { mimeType: image.mime, data: image.image } }, { text: prompt }] }], generationConfig: { temperature: 0, responseMimeType: "application/json" } }),
        signal: AbortSignal.timeout(40000),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) continue;
      const text = b?.candidates?.[0]?.content?.parts?.map((x: any) => x.text ?? "").join("") ?? "";
      const issues = JSON.parse(text.replace(/^```(json)?|```$/g, "").trim())?.issues;
      if (Array.isArray(issues)) return issues.map((i: unknown) => str(i, 200)).filter(Boolean).slice(0, 8);
    } catch { /* next */ }
  }
  return null; // check could not run
}

// Image-capable Gemini models, newest first.
async function imageModels(key: string): Promise<string[]> {
  const r = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(20000) });
  const b = await r.json().catch(() => ({}));
  const names: string[] = (b?.models ?? [])
    .filter((m: any) => /image/i.test(m.name) && !/imagen/i.test(m.name) && (m.supportedGenerationMethods ?? []).includes("generateContent"))
    .map((m: any) => String(m.name).replace(/^models\//, ""));
  const ver = (n: string) => Number((n.match(/(\d+(?:\.\d+)?)/) ?? [0, 0])[1]);
  return names.sort((a, b) => ver(b) - ver(a) || (a.includes("preview") ? 1 : 0) - (b.includes("preview") ? 1 : 0));
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: cors });
  if (request.method !== "POST") return json(405, { error: "Method not allowed" });
  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  const input = await request.json().catch(() => ({}));
  const key = env("GEMINI_API_KEY");
  if (!key) return json(503, { error: "AI is not set up yet: add the GEMINI_API_KEY secret in Supabase (Edge Functions → Secrets)." });

  let allowed = false;
  if (input?.action === "models") {
    const { data: state } = await db.from("fb_metrics_state").select("run_key").maybeSingle();
    allowed = !!state && request.headers.get("x-run-key") === state.run_key;
  }
  if (!allowed) {
    const jwt = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: null };
    const email = auth?.user?.email?.toLowerCase();
    if (!email) return json(401, { error: "Sign in again" });
    const { data: viewer } = await db.from("fb_metrics_viewers").select("email").eq("email", email).maybeSingle();
    if (!viewer) return json(403, { error: "Forbidden" });
  }

  try {
    const models = await imageModels(key);
    const okey = env("OPENAI_API_KEY");
    if (input?.action === "models") {
      let openai: unknown = okey ? "key set" : "no key";
      if (okey) {
        const r = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${okey}` }, signal: AbortSignal.timeout(20000) });
        const b = await r.json().catch(() => ({}));
        openai = r.ok ? (b?.data ?? []).map((m: any) => m.id).filter((id: string) => /image/.test(id)) : `error ${r.status}: ${b?.error?.message ?? ""}`.slice(0, 160);
      }
      return json(200, { models, openai });
    }
    if (!models.length) return json(502, { error: "No Gemini image model is available for this API key." });

    if (input?.action === "poster" || input?.action === "edit") {
      const ratio = ["1:1", "4:5", "3:4"].includes(input?.ratio) ? input.ratio : "1:1";
      const f = {
        project: str(input?.project, 80), place: str(input?.place, 120), headline: str(input?.headline, 120),
        tagline: str(input?.tagline, 120), priceLabel: str(input?.price_label, 80), price: str(input?.price, 40),
        points: (Array.isArray(input?.points) ? input.points : []).map((x: unknown) => str(x, 50)).filter(Boolean).slice(0, 4),
        badge: str(input?.badge, 40), phone: str(input?.phone, 40) || "88382 86576",
      };
      const expected = [f.headline, f.project, f.place, f.tagline, f.priceLabel, f.price, ...f.points, f.badge, f.phone].filter(Boolean);
      const provider = input?.provider === "gemini" || !okey ? "gemini" : "openai";
      let parts: unknown[];
      if (input?.action === "edit") {
        const img = str(input?.image, 12_000_000), instruction = str(input?.instruction, 500);
        if (!img || !instruction) return json(400, { error: "Image and change are needed" });
        parts = [{ inlineData: { mimeType: str(input?.mime, 40) || "image/png", data: img } },
          { text: `Edit this advertisement poster: ${instruction}\nKeep everything else exactly the same: layout, all other texts and their spelling, colours, and keep the top-left square (25% of the width) empty for the logo. Never draw a logo.` }];
      } else {
        if (!f.project || !f.price) return json(400, { error: "Project name and price are needed" });
        const look = LOOKS[String(input?.look)] ? String(input.look) : "gold";
        const scene = STYLES[String(input?.style)] ?? STYLES.plots;
        const family = input?.family ? "A happy young Tamil family (husband, wife in a saree, small child) smiling inside a circular golden frame in the centre, photo-realistic." : "No people.";
        const refKey = REFS[String(input?.ref)] ? String(input.ref) : "";
        parts = [];
        if (refKey) parts.push({ inlineData: await fetchB64(SITE + REFS[refKey]) });
        const custom = str(input?.ref_image, 3_000_000);
        if (custom) parts.push({ inlineData: { mimeType: str(input?.ref_mime, 40) || "image/jpeg", data: custom } });
        parts.push({ text: `Design a premium, eye-catching Facebook / Instagram advertisement poster for a land / plot sale by Mary Ann Elite Properties, Madurai, Tamil Nadu. Quality of a top professional designer: bold 3D lettering with depth and shadow, glossy price box, clear hierarchy, readable on a phone.
${parts.length ? "Use the attached poster(s) ONLY as a guide for the design style, quality and layout feel. Do not copy any of their texts, names, numbers or logos.\n" : ""}Colour look: ${LOOKS[look]}.
Background: ${scene}. ${family}

TEXT TO SHOW — spell every Tamil and English word EXACTLY as given, character for character, and show no other words:
${f.headline ? `Top headline (Tamil, very big): ${f.headline}\n` : ""}Project name (big): ${f.project}
${f.place ? `Location: ${f.place}\n` : ""}${f.tagline ? `Small line above the price: ${f.tagline}\n` : ""}${f.priceLabel ? `Price label: ${f.priceLabel}\n` : ""}Price (the biggest, most striking element): ${f.price}
${f.points.length ? `Feature strip with simple icons: ${f.points.join(" | ")}\n` : ""}${f.badge ? `Round badge / seal: ${f.badge}\n` : ""}Phone number in a bold pill at the bottom with a phone icon: ${f.phone}

RULES:
- RESERVED LOGO AREA: the top-left square (left 25% of the poster width, top 25% of the poster width) must contain ONLY plain background — no text, no badge, no seal, no icon, no frame. The company logo is placed there afterwards. Start the headline to the right of or below that square, and put any badge / seal somewhere else. Do not draw any logo yourself.
- Do not add any other text, approval, discount, distance, percentage, website or second phone number.
- Tamil text must use correct Tamil script with every letter complete and correctly joined.` });
      }
      let out;
      let note = "";
      if (provider === "openai") {
        const imgs = parts.filter((p: any) => p.inlineData).map((p: any) => p.inlineData as { data: string; mime: string });
        const text = (parts.find((p: any) => p.text) as any)?.text ?? "";
        const prompt = input?.action === "edit" ? text : (imgs.length ? "Create a NEW poster (do not edit the attached image). " : "") + text;
        try {
          out = await openaiImage(okey, prompt, imgs.map((i: any) => ({ data: i.data, mime: i.mimeType ?? i.mime ?? "image/jpeg" })), ratio);
        } catch (e) {
          // OpenAI down or out of credits: make it with Gemini instead and say why.
          const why = e instanceof Error ? e.message : "OpenAI failed";
          note = /credit|billing|quota/i.test(why) ? "OpenAI has no credits left, so Gemini made this poster. Add credits at platform.openai.com → Billing to use OpenAI." : `OpenAI failed (${why.slice(0, 120)}), so Gemini made this poster.`;
          out = await genImage(key, posterOrder(models), parts, ratio);
        }
      } else {
        out = await genImage(key, posterOrder(models), parts, ratio);
      }
      const issues = await checkPoster(key, out, expected);
      return json(200, { ...out, issues, note });
    }

    const style = STYLES[String(input?.style)] ? String(input.style) : "farmland";
    const scene = str(input?.scene, 600);
    const ratio = input?.ratio === "4:5" ? "4:5" : "1:1";
    const prompt = `A realistic, bright, high-quality advertising photograph for a real estate land sale in Tamil Nadu, India.
Scene: ${STYLES[style]}.${scene ? `\nAlso: ${scene}.` : ""}
Composition: keep the top quarter and the bottom fifth fairly plain (sky at the top, ground at the bottom) because text will be placed there later; main subject in the middle.
Absolutely no text, letters, numbers, signs, logos, watermarks or people's faces in the image. Natural colours, sharp, sunny, inviting.`;

    let lastError = "";
    for (const model of models.slice(0, 3)) {
      const r = await fetch(`${API}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: ratio } },
        }),
        signal: AbortSignal.timeout(90000),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) { lastError = `${model}: ${b?.error?.message ?? r.status}`; continue; }
      const part = (b?.candidates?.[0]?.content?.parts ?? []).find((p: any) => p.inlineData?.data || p.inline_data?.data);
      const data = part?.inlineData ?? part?.inline_data;
      if (!data?.data) { lastError = `${model}: no image returned`; continue; }
      return json(200, { image: data.data, mime: data.mimeType ?? data.mime_type ?? "image/png", model });
    }
    console.error("fb-ai-image failed", lastError);
    return json(502, { error: `AI could not make the image right now. ${lastError.slice(0, 200)}` });
  } catch (e) {
    return json(500, { error: e instanceof Error ? e.message : "Unknown error" });
  }
});
