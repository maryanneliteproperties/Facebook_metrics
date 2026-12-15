import { createClient } from "@supabase/supabase-js";

// Publishable key only (safe in the browser). Row level security limits data to fb_metrics_viewers.
const url = import.meta.env.VITE_SUPABASE_URL || "https://hnxynndrarzruewchmfh.supabase.co";
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_jJcWF0Do2v_29T0wGdsX4A_-H80ZcfK";

// Read before the client consumes the URL: an invite or password-reset link means "ask for a new password".
const linkType = (() => {
  try {
    const h = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const q = new URLSearchParams(window.location.search);
    return h.get("type") ?? q.get("type") ?? "";
  } catch { return ""; }
})();
export const needsNewPassword = linkType === "invite" || linkType === "recovery";

export const supabase = createClient(url, key, { auth: { storageKey: "fb-metrics-auth" } });
