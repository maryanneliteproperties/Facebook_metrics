import { createClient } from "@supabase/supabase-js";

// Publishable key only (safe in the browser). Row level security limits data to fb_metrics_viewers.
const url = import.meta.env.VITE_SUPABASE_URL || "https://hnxynndrarzruewchmfh.supabase.co";
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "sb_publishable_jJcWF0Do2v_29T0wGdsX4A_-H80ZcfK";

export const supabase = createClient(url, key, { auth: { storageKey: "fb-metrics-auth" } });
