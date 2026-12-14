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
type TreeAd = { id: string; name: string; status: string };
type TreeSet = { id: string; name: string; status: string; daily_budget: number | null; ads: TreeAd[] };
type Target = { level: "campaign" | "adset" | "ad"; id: string; name: string; campaignId: string; note: string; running: boolean };

const statusPill = (st: string) => (
  <span className={"pill " + (st === "ACTIVE" ? "good" : st === "PAUSED" || st.endsWith("_PAUSED") ? "muted" : "warn")}>
    {st === "ACTIVE" ? "On" : st === "PAUSED" ? "Off" : st.toLowerCase().replace(/_/g, " ")}
  </span>
);
const levelName = { campaign: "Campaign", adset: "Ad set", ad: "Ad" } as const;

// All campaigns of the ad account (not deleted / archived) as a tree: campaign → ad sets → ads.
// Each one can be deleted on its own; deleting cannot be undone, so DELETE must be typed.
export function CampaignManager() {
  const [list, setList] = useState<Camp[] | null>(null);
  const [error, setError] = useState("");
  const [emptyOnly, setEmptyOnly] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Record<string, TreeSet[] | "loading" | string>>({});
  const [del, setDel] = useState<Target | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [delError, setDelError] = useState("");
  const [msg, setMsg] = useState("");

  function load() {
    setList(null); setError(""); setOpen({});
    call<{ campaigns: Camp[] }>({ action: "campaigns" }).then((r) => setList(r.campaigns)).catch((e) => setError(e.message));
  }
  useEffect(load, []);

  async function loadTree(id: string) {
    setOpen((o) => ({ ...o, [id]: "loading" }));
    try {
      const r = await call<{ adsets: TreeSet[] }>({ action: "campaign_tree", campaign_id: id });
      setOpen((o) => ({ ...o, [id]: r.adsets }));
    } catch (e: any) { setOpen((o) => ({ ...o, [id]: "❌ " + e.message })); }
  }
  function toggle(id: string) {
    if (open[id]) setOpen((o) => { const n = { ...o }; delete n[id]; return n; });
    else loadTree(id);
  }

  async function confirm() {
    if (!del) return;
    setBusy(true); setDelError("");
    try {
      await call({ action: "delete_object", level: del.level, id: del.id });
      setMsg(`🗑 ${levelName[del.level]} "${del.name}" delete aagiduchu.`);
      if (del.level === "campaign") setList((l) => (l ?? []).filter((c) => c.id !== del.id));
      else {
        await loadTree(del.campaignId);
        const r = await call<{ campaigns: Camp[] }>({ action: "campaigns" }).catch(() => null);
        if (r) setList(r.campaigns);
      }
      setDel(null); setTyped("");
    } catch (e: any) { setDelError(e.message); }
    setBusy(false);
  }

  const ask = (t: Target) => { setDel(t); setTyped(""); setDelError(""); };

  const rows = (list ?? [])
    .filter((c) => (!emptyOnly || c.ads === 0) && (!q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => (a.created < b.created ? 1 : -1));
  const emptyCount = (list ?? []).filter((c) => c.ads === 0).length;

  return (
    <section className="card">
      <div className="camp-head">
        <h3>Campaigns · Ad sets · Ads</h3>
        <input className="camp-search" placeholder="Search campaign…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={emptyOnly} onChange={(e) => setEmptyOnly(e.target.checked)} /> Kaali campaigns mattum ({emptyCount})</label>
        <button className="btn small" onClick={load} title="Refresh">↻</button>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>Campaign name-a click pannaa adhula ulla ad sets, ads theriyum. Ovvonnukkum 🗑 — thaniya delete pannalaam.</p>
      {msg && <div className="muted small" style={{ marginBottom: 8 }}>{msg}</div>}
      {error && <div className="error">{error}</div>}
      {!list && !error && <div className="muted">Facebook la irundhu edukkurom…</div>}
      {list && (
        <div className="table-wrap">
          <table className="tree">
            <thead><tr><th>Name</th><th>Status</th><th>Budget/day</th><th>Inside</th><th>Created</th><th></th></tr></thead>
            <tbody>
              {rows.map((c) => {
                const t = open[c.id];
                return [
                  <tr key={c.id} className="lvl-campaign">
                    <td className="name" style={{ whiteSpace: "normal" }}>
                      <button className="tree-toggle" onClick={() => toggle(c.id)}>{t ? "▾" : "▸"}</button>
                      <span className="lvl-tag">Campaign</span> <a onClick={() => toggle(c.id)}>{c.name}</a>
                    </td>
                    <td>{statusPill(c.status)}</td>
                    <td>{c.daily_budget != null ? `₹${c.daily_budget.toLocaleString("en-IN")}` : "—"}</td>
                    <td>{c.adsets} ad set{c.adsets === 1 ? "" : "s"} · {c.ads === 0 ? <span className="bad-text">0 ads</span> : `${c.ads} ad${c.ads === 1 ? "" : "s"}`}</td>
                    <td>{new Date(c.created).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</td>
                    <td><button className="btn small act del" title="Campaign delete" onClick={() => ask({ level: "campaign", id: c.id, name: c.name, campaignId: c.id, running: c.active_ads > 0,
                      note: `Campaign-um adhula ulla ${c.adsets} ad set, ${c.ads} ad ellaamey delete aagum.` })}>🗑</button></td>
                  </tr>,
                  t === "loading" && <tr key={c.id + "-l"}><td colSpan={6} className="muted tree-indent1">Load aagudhu…</td></tr>,
                  typeof t === "string" && t !== "loading" && <tr key={c.id + "-e"}><td colSpan={6} className="bad-text tree-indent1">{t}</td></tr>,
                  Array.isArray(t) && !t.length && <tr key={c.id + "-0"}><td colSpan={6} className="muted tree-indent1">Ad sets illa (kaali campaign).</td></tr>,
                  ...(Array.isArray(t) ? t.flatMap((s) => [
                    <tr key={s.id} className="lvl-adset">
                      <td className="name tree-indent1" style={{ whiteSpace: "normal" }}><span className="lvl-tag">Ad set</span> {s.name}</td>
                      <td>{statusPill(s.status)}</td>
                      <td>{s.daily_budget != null ? `₹${s.daily_budget.toLocaleString("en-IN")}` : "—"}</td>
                      <td>{s.ads.length === 0 ? <span className="bad-text">0 ads</span> : `${s.ads.length} ad${s.ads.length === 1 ? "" : "s"}`}</td>
                      <td></td>
                      <td><button className="btn small act del" title="Ad set delete" onClick={() => ask({ level: "adset", id: s.id, name: s.name, campaignId: c.id, running: s.ads.some((a) => a.status === "ACTIVE"),
                        note: `Ad set-um adhula ulla ${s.ads.length} ad${s.ads.length === 1 ? "" : "s"}-um delete aagum. Campaign appadiye irukum.` })}>🗑</button></td>
                    </tr>,
                    ...s.ads.map((a) => (
                      <tr key={a.id} className="lvl-ad">
                        <td className="name tree-indent2" style={{ whiteSpace: "normal" }}><span className="lvl-tag">Ad</span> {a.name}</td>
                        <td>{statusPill(a.status)}</td>
                        <td></td><td></td><td></td>
                        <td><button className="btn small act del" title="Ad delete" onClick={() => ask({ level: "ad", id: a.id, name: a.name, campaignId: c.id, running: a.status === "ACTIVE",
                          note: "Indha ad mattum delete aagum. Ad set, campaign appadiye irukum." })}>🗑</button></td>
                      </tr>
                    )),
                  ]) : []),
                ];
              })}
              {!rows.length && <tr><td colSpan={6} className="muted">{emptyOnly ? "Kaali campaigns illa 👍" : "Campaigns illa."}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {del && (
        <div className="modal-bg" onClick={busy ? undefined : () => setDel(null)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>🗑 {levelName[del.level]} delete pannanumaa?</h3>
            <div><span className="lvl-tag">{levelName[del.level]}</span> <b>{del.name}</b></div>
            <p>{del.note}</p>
            {del.running && <p className="bad-text"><b>Idhula ippo ad run aagudhu.</b> Delete pannaa udane nikkum.</p>}
            <p className="bad-text"><b>Thirumba kondu vara mudiyaadhu.</b> Pazhaya spend / leads report dashboard la appadiye irukum.</p>
            <label className="del-type">Confirm panna <b>DELETE</b> nu type pannunga
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" autoFocus />
            </label>
            {delError && <div className="error">{delError}</div>}
            <div className="modal-btns">
              <button className="btn" onClick={() => setDel(null)} disabled={busy}>Cancel</button>
              <button className="btn primary danger" onClick={confirm} disabled={busy || typed.trim().toUpperCase() !== "DELETE"}>{busy ? "Delete panrom…" : `Delete ${levelName[del.level].toLowerCase()}`}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
