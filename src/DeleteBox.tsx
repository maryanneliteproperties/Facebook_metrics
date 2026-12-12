import { useEffect, useState } from "react";
import { supabase } from "./supabase";

type Level = "ad" | "adset" | "campaign";
type Info = {
  ad: { id: string; name: string; status: string };
  adset: { id: string; name: string; status: string; ads: number };
  campaign: { id: string; name: string; status: string; ads: number; adsets: number };
};

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("fb-ad-control", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return data as T;
}

// Deletes an ad, its ad set or its whole campaign on Facebook. Deleting cannot be undone, so the
// user picks the level, sees what goes with it, and types DELETE before the button works.
export default function DeleteBox({ adId, adName, onClose, onDone }: {
  adId: string; adName: string; onClose: () => void; onDone: (text: string) => void;
}) {
  const [info, setInfo] = useState<Info | null>(null);
  const [level, setLevel] = useState<Level>("ad");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    call<Info>({ action: "delete_info", ad_id: adId }).then(setInfo).catch((e) => setError(e.message));
  }, [adId]);

  async function confirm() {
    setBusy(true); setError("");
    try {
      const r = await call<{ name: string }>({ action: "delete", ad_id: adId, level });
      onDone(`🗑 ${level === "ad" ? "Ad" : level === "adset" ? "Ad set" : "Campaign"} "${r.name}" delete aagiduchu.`);
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  const opts: { key: Level; title: string; name: string; note: string }[] = info ? [
    { key: "ad", title: "Ad mattum", name: info.ad.name, note: "Indha ad mattum pogum. Ad set, campaign appadiye irukum." },
    { key: "adset", title: "Ad set", name: info.adset.name, note: `Ad set-um adhula ulla ${info.adset.ads} ad${info.adset.ads === 1 ? "" : "s"}-um pogum.` },
    { key: "campaign", title: "Full campaign", name: info.campaign.name, note: `Campaign, ${info.campaign.adsets} ad set${info.campaign.adsets === 1 ? "" : "s"}, ${info.campaign.ads} ad${info.campaign.ads === 1 ? "" : "s"} ellaam pogum.` },
  ] : [];

  return (
    <div className="modal-bg" onClick={busy ? undefined : onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h3>🗑 Delete pannanumaa?</h3>
        <div className="muted small">Ad: <b>{adName}</b></div>
        {!info && !error && <div className="muted">Facebook la check panrom…</div>}
        {info && (
          <div className="del-opts">
            {opts.map((o) => (
              <label key={o.key} className={"radio-card" + (level === o.key ? " on" : "")}>
                <input type="radio" checked={level === o.key} onChange={() => { setLevel(o.key); setTyped(""); }} />
                <b>{o.title}</b>
                <span className="del-name">{o.name}</span>
                <span>{o.note}</span>
              </label>
            ))}
          </div>
        )}
        {info && (
          <>
            <p className="bad-text"><b>Thirumba kondu vara mudiyaadhu.</b> Facebook la delete aana apram restore panna option illa. Pazhaya spend / leads report dashboard la appadiye irukum.</p>
            <label className="del-type">Confirm panna <b>DELETE</b> nu type pannunga
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" autoFocus />
            </label>
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-btns">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary danger" onClick={confirm} disabled={busy || !info || typed.trim().toUpperCase() !== "DELETE"}>
            {busy ? "Delete panrom…" : level === "ad" ? "Delete ad" : level === "adset" ? "Delete ad set" : "Delete campaign"}
          </button>
        </div>
      </div>
    </div>
  );
}
