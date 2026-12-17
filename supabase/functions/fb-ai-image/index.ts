// Makes the background photo for an image ad with Gemini (no text in the picture; the dashboard
// draws the Tamil text, price, logo and phone numbers on top so the spelling is always right).
// POST {action: "scene", scene, style?, ratio?: "1:1" | "4:5"} -> {image: base64 PNG/JPEG, mime, model}
// POST {action: "models"} -> image-capable Gemini models (also allowed with the cron run key, for checks).
// Caller: a signed-in dashboard viewer. Secret: GEMINI_API_KEY.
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
    if (input?.action === "models") return json(200, { models });
    if (!models.length) return json(502, { error: "No Gemini image model is available for this API key." });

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
