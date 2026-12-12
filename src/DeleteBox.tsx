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

type Camp = { id: string; name: string; status: string; created: string; daily_budget: number | null; adsets: number; ads: number; active_ads: number };

// All campaigns of the ad account (not deleted / archived) with how many ads they hold,
// so empty or old campaigns can be deleted directly.
export function CampaignManager() {
  const [list, setList] = useState<Camp[] | null>(null);
  const [error, setError] = useState("");
  const [emptyOnly, setEmptyOnly] = useState(true);
  const [q, setQ] = useState("");
  const [del, setDel] = useState<Camp | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  function load() {
    setList(null); setError("");
    call<{ campaigns: Camp[] }>({ action: "campaigns" }).then((r) => setList(r.campaigns)).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function confirm() {
    if (!del) return;
    setBusy(true); setError("");
    try {
      await call({ action: "delete_campaign", campaign_id: del.id });
      setMsg(`🗑 Campaign "${del.name}" delete aagiduchu.`);
      setList((l) => (l ?? []).filter((c) => c.id !== del.id));
      setDel(null); setTyped("");
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  const rows = (list ?? [])
    .filter((c) => (!emptyOnly || c.ads === 0) && (!q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => (a.created < b.created ? 1 : -1));
  const emptyCount = (list ?? []).filter((c) => c.ads === 0).length;

  return (
    <section className="card">
      <div className="camp-head">
        <h3>Campaigns</h3>
        <input className="camp-search" placeholder="Search campaign…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={emptyOnly} onChange={(e) => setEmptyOnly(e.target.checked)} /> Ads illaadha campaigns mattum ({emptyCount})</label>
        <button className="btn small" onClick={load}>↻</button>
      </div>
      {msg && <div className="muted small" style={{ marginBottom: 8 }}>{msg}</div>}
      {error && !del && <div className="error">{error}</div>}
      {!list && !error && <div className="muted">Facebook la irundhu edukkurom…</div>}
      {list && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Campaign</th><th>Status</th><th>Budget/day</th><th>Ad sets</th><th>Ads</th><th>Created</th><th></th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td className="name" style={{ whiteSpace: "normal" }}>{c.name}</td>
                  <td><span className={"pill " + (c.status === "ACTIVE" ? "good" : "muted")}>{c.status === "ACTIVE" ? "On" : c.status === "PAUSED" ? "Off" : c.status.toLowerCase().replace(/_/g, " ")}</span></td>
                  <td>{c.daily_budget != null ? `₹${c.daily_budget.toLocaleString("en-IN")}` : "—"}</td>
                  <td>{c.adsets}</td>
                  <td>{c.ads === 0 ? <span className="bad-text">0 (kaali)</span> : `${c.ads}${c.active_ads ? ` · ${c.active_ads} on` : ""}`}</td>
                  <td>{new Date(c.created).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                  <td><button className="btn small act del" onClick={() => { setDel(c); setTyped(""); setError(""); }}>🗑</button></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="muted">{emptyOnly ? "Kaali campaigns illa 👍" : "Campaigns illa."}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {del && (
        <div className="modal-bg" onClick={busy ? undefined : () => setDel(null)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>🗑 Campaign delete pannanumaa?</h3>
            <div><b>{del.name}</b></div>
            <div className="muted small">{del.adsets} ad set · {del.ads} ad{del.ads === 1 ? "" : "s"}{del.active_ads ? ` (${del.active_ads} ippo run aagudhu)` : ""}</div>
            {del.active_ads > 0 && <p className="bad-text"><b>Indha campaign-la {del.active_ads} ad ippo run aagudhu.</b> Delete pannaa udane nikkum.</p>}
            <p className="bad-text"><b>Thirumba kondu vara mudiyaadhu.</b> Campaign, adhula ulla ad sets, ads ellaam delete aagum. Pazhaya report dashboard la appadiye irukum.</p>
            <label className="del-type">Confirm panna <b>DELETE</b> nu type pannunga
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" autoFocus />
            </label>
            {error && <div className="error">{error}</div>}
            <div className="modal-btns">
              <button className="btn" onClick={() => setDel(null)} disabled={busy}>Cancel</button>
              <button className="btn primary danger" onClick={confirm} disabled={busy || typed.trim().toUpperCase() !== "DELETE"}>{busy ? "Delete panrom…" : "Delete campaign"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
