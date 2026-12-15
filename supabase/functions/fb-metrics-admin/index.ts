// Admin PIN for the shared performance targets.
// POST {"action": "check", "pin"} -> {ok}; {"action": "set_targets", "pin", "target_cpl", "min_spend"} -> {ok}.
// The caller must be a signed-in dashboard viewer; the PIN is the FB_METRICS_ADMIN_PIN secret (never sent to the browser).
// 5 wrong PINs within 15 minutes block that email for 15 minutes.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const env = (key: string) => Deno.env.get(key) ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => Response.json(body, { status, headers: cors });

// Compares SHA-256 digests so the time taken does not depend on how much of the PIN is right.
async function samePin(a: string, b: string) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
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

  const secret = env("FB_METRICS_ADMIN_PIN");
  if (secret.length < 4) return json(503, { error: "Admin PIN is not set up yet (FB_METRICS_ADMIN_PIN secret in Supabase)." });

  const since = new Date(Date.now() - 15 * 60000).toISOString();
  const { count } = await db.from("fb_admin_pin_attempts").select("id", { count: "exact", head: true }).eq("email", email).eq("ok", false).gte("created_at", since);
  if ((count ?? 0) >= 5) return json(429, { error: "Too many wrong PINs. Try again in 15 minutes." });

  const input = await request.json().catch(() => ({}));
  const pin = typeof input?.pin === "string" ? input.pin.trim().slice(0, 64) : "";
  const ok = !!pin && await samePin(pin, secret);
  await db.from("fb_admin_pin_attempts").insert({ email, ok });
  if (!ok) return json(403, { error: `Wrong PIN. ${Math.max(0, 4 - (count ?? 0))} tries left.` });

  if (input?.action === "check") return json(200, { ok: true });
  if (input?.action === "set_targets") {
    const target = Number(input?.target_cpl), min = Number(input?.min_spend);
    if (!(target >= 1 && target <= 100000)) return json(400, { error: "Target CPL must be 1 to 100000" });
    if (!(min >= 0 && min <= 10000000)) return json(400, { error: "Minimum spend must be 0 to 10000000" });
    const { error } = await db.from("fb_metrics_state").update({
      target_cpl: target, min_spend: min, targets_updated_by: `${email} (admin PIN)`, targets_updated_at: new Date().toISOString(),
    }).eq("id", true);
    if (error) return json(500, { error: `Database error ${error.code}` });
    return json(200, { ok: true });
  }
  return json(400, { error: "Unknown action" });
});
