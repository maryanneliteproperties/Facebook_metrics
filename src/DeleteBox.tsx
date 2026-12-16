import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { AddAdModal, AddAdsetModal, EditModal } from "./CreateAd";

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
      onDone(`🗑 ${level === "ad" ? "Ad" : level === "adset" ? "Ad set" : "Campaign"} "${r.name}" deleted.`);
    } catch (e: any) { setError(e.message); setBusy(false); }
  }

  const opts: { key: Level; title: string; name: string; note: string }[] = info ? [
    { key: "ad", title: "Ad only", name: info.ad.name, note: "Only this ad is deleted. The ad set and campaign stay." },
    { key: "adset", title: "Ad set", name: info.adset.name, note: `The ad set and its ${info.adset.ads} ad${info.adset.ads === 1 ? "" : "s"} are deleted. The campaign stays.` },
    { key: "campaign", title: "Full campaign", name: info.campaign.name, note: `The campaign, its ${info.campaign.adsets} ad set${info.campaign.adsets === 1 ? "" : "s"} and ${info.campaign.ads} ad${info.campaign.ads === 1 ? "" : "s"} are all deleted.` },
  ] : [];

  return (
    <div className="modal-bg" onClick={busy ? undefined : onClose}>
      <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h3>🗑 Delete?</h3>
        <div className="muted small">Ad: <b>{adName}</b></div>
        {!info && !error && <div className="muted">Checking on Facebook…</div>}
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
            <p className="bad-text"><b>This cannot be undone.</b> Facebook has no restore option after delete. Past spend / leads reports stay in the dashboard.</p>
            <label className="del-type"><span>Type <b>DELETE</b> to confirm</span>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" autoFocus />
            </label>
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-btns">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary danger" onClick={confirm} disabled={busy || !info || typed.trim().toUpperCase() !== "DELETE"}>
            {busy ? "Deleting…" : level === "ad" ? "Delete ad" : level === "adset" ? "Delete ad set" : "Delete campaign"}
          </button>
        </div>
      </div>
    </div>
  );
}

type Camp = { id: string; name: string; status: string; created: string; daily_budget: number | null; adsets: number; ads: number; active_ads: number };
type TreeAd = { id: string; name: string; status: string; created?: string | null };
type TreeSet = { id: string; name: string; status: string; daily_budget: number | null; created?: string | null; ads: TreeAd[] };
type Target = { level: "campaign" | "adset" | "ad"; id: string; name: string; campaignId: string; note: string; running: boolean };

const statusPill = (st: string) => (
  <span className={"pill " + (st === "ACTIVE" ? "good" : st === "PAUSED" || st.endsWith("_PAUSED") ? "muted" : "warn")}>
    {st === "ACTIVE" ? "On" : st === "PAUSED" ? "Off" : st.toLowerCase().replace(/_/g, " ")}
  </span>
);
// Inline icons: emoji like 🗑 render faint on Windows, so the row buttons draw their own.
export const TrashIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6" />
  </svg>
);
export const EditIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const fmtDate = (v?: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
// Second and third line under a name: what it holds, then status and created date.
function Meta({ inside, status, created }: { inside?: React.ReactNode; status: string; created?: string | null }) {
  return (
    <div className="tree-meta">
      {inside != null && <div>{inside}</div>}
      <div><span className="nw">Status: {statusPill(status)}</span><span className="tree-sep">·</span><span className="nw">Created: {fmtDate(created)}</span></div>
    </div>
  );
}

const levelName = { campaign: "Campaign", adset: "Ad set", ad: "Ad" } as const;

// All campaigns of the ad account (not deleted / archived) as a tree: campaign → ad sets → ads.
// Each one can be deleted on its own; deleting cannot be undone, so DELETE must be typed.
export function CampaignManager() {
  const [list, setList] = useState<Camp[] | null>(null);
  const [error, setError] = useState("");
  const [emptyOnly, setEmptyOnly] = useState(true);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Record<string, TreeSet[] | "loading" | string>>({});
  const [del, setDel] = useState<Target | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [delError, setDelError] = useState("");
  const [msg, setMsg] = useState("");
  const [addingSet, setAddingSet] = useState<Camp | null>(null);
  const [editing, setEditing] = useState<{ level: "campaign" | "adset" | "ad"; id: string; campaignId: string } | null>(null);
  const [adding, setAdding] = useState<{ adsetId: string; adsetName: string; campaignId: string; campaignName: string } | null>(null);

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
      setMsg(`🗑 ${levelName[del.level]} "${del.name}" deleted.`);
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
        <label className="check"><input type="checkbox" checked={emptyOnly} onChange={(e) => setEmptyOnly(e.target.checked)} /> Empty campaigns only ({emptyCount})</label>
        <button className="btn small" onClick={load} title="Refresh">↻</button>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>Click a campaign to see its ad sets and ads. Use the pencil to edit and the red bin to delete any row on its own.</p>
      {msg && <div className="muted small" style={{ marginBottom: 8 }}>{msg}</div>}
      {error && <div className="error">{error}</div>}
      {!list && !error && <div className="muted">Loading from Facebook…</div>}
      {list && (
        <div className="table-wrap">
          <table className="tree">
            <colgroup><col /><col style={{ width: 96 }} /><col style={{ width: 168 }} /></colgroup>
            <thead><tr><th>Name</th><th className="num">Budget/Day</th><th className="act-col">Action</th></tr></thead>
            <tbody>
              {rows.map((c) => {
                const t = open[c.id];
                return [
                  <tr key={c.id} className="lvl-campaign">
                    <td className="name" style={{ whiteSpace: "normal" }}>
                      <div className="tree-row">
                        <button className="tree-toggle" onClick={() => toggle(c.id)} aria-label={t ? "Collapse" : "Expand"}>{t ? "▾" : "▸"}</button>
                        <div className="tree-body">
                          <div className="tree-title"><span className="lvl-tag">Campaign</span><a onClick={() => toggle(c.id)}>{c.name}</a></div>
                          <Meta inside={<>{plural(c.adsets, "ad set")} · {c.ads === 0 ? <span className="bad-text">0 ads</span> : plural(c.ads, "ad")}{c.active_ads ? ` (${c.active_ads} on)` : ""}</>} status={c.status} created={c.created} />
                        </div>
                      </div>
                    </td>
                    <td className="num">{c.daily_budget != null ? `₹${c.daily_budget.toLocaleString("en-IN")}` : "—"}</td>
                    <td className="act-col"><button className="btn small" title="Add a new ad set (with its first ad) to this campaign" onClick={() => setAddingSet(c)}>＋ Ad set</button> <button className="btn small icon-btn" title="Edit campaign" onClick={() => setEditing({ level: "campaign", id: c.id, campaignId: c.id })}><EditIcon /></button> <button className="btn small icon-btn del-btn" title="Delete campaign" onClick={() => ask({ level: "campaign", id: c.id, name: c.name, campaignId: c.id, running: c.active_ads > 0,
                      note: `The campaign and its ${c.adsets} ad set${c.adsets === 1 ? "" : "s"} and ${c.ads} ad${c.ads === 1 ? "" : "s"} will all be deleted.` })}><TrashIcon /></button></td>
                  </tr>,
                  t === "loading" && <tr key={c.id + "-l"}><td colSpan={3} className="muted tree-indent1">Loading…</td></tr>,
                  typeof t === "string" && t !== "loading" && <tr key={c.id + "-e"}><td colSpan={3} className="bad-text tree-indent1">{t}</td></tr>,
                  Array.isArray(t) && !t.length && <tr key={c.id + "-0"}><td colSpan={3} className="muted tree-indent1">No ad sets (empty campaign).</td></tr>,
                  ...(Array.isArray(t) ? t.flatMap((s) => [
                    <tr key={s.id} className="lvl-adset">
                      <td className="name tree-indent1" style={{ whiteSpace: "normal" }}>
                        <div className="tree-title"><span className="lvl-tag">Ad set</span><span>{s.name}</span></div>
                        <Meta inside={s.ads.length === 0 ? <span className="bad-text">0 ads</span> : plural(s.ads.length, "ad")} status={s.status} created={s.created} />
                      </td>
                      <td className="num">{s.daily_budget != null ? `₹${s.daily_budget.toLocaleString("en-IN")}` : <span className="muted small">Campaign budget</span>}</td>
                      <td className="act-col"><button className="btn small" title="Add a new ad to this ad set" onClick={() => setAdding({ adsetId: s.id, adsetName: s.name, campaignId: c.id, campaignName: c.name })}>＋ Ad</button> <button className="btn small icon-btn" title="Edit ad set" onClick={() => setEditing({ level: "adset", id: s.id, campaignId: c.id })}><EditIcon /></button> <button className="btn small icon-btn del-btn" title="Delete ad set" onClick={() => ask({ level: "adset", id: s.id, name: s.name, campaignId: c.id, running: s.ads.some((a) => a.status === "ACTIVE"),
                        note: `The ad set and its ${s.ads.length} ad${s.ads.length === 1 ? "" : "s"} will be deleted. The campaign stays.` })}><TrashIcon /></button></td>
                    </tr>,
                    ...s.ads.map((a) => (
                      <tr key={a.id} className="lvl-ad">
                        <td className="name tree-indent2" style={{ whiteSpace: "normal" }}>
                          <div className="tree-title"><span className="lvl-tag">Ad</span><span>{a.name}</span></div>
                          <Meta status={a.status} created={a.created} />
                        </td>
                        <td className="num"></td>
                        <td className="act-col"><button className="btn small icon-btn" title="Edit ad" onClick={() => setEditing({ level: "ad", id: a.id, campaignId: c.id })}><EditIcon /></button> <button className="btn small icon-btn del-btn" title="Delete ad" onClick={() => ask({ level: "ad", id: a.id, name: a.name, campaignId: c.id, running: a.status === "ACTIVE",
                          note: "Only this ad will be deleted. The ad set and campaign stay." })}><TrashIcon /></button></td>
                      </tr>
                    )),
                  ]) : []),
                ];
              })}
              {!rows.length && <tr><td colSpan={3} className="muted">{emptyOnly ? "No empty campaigns 👍" : "No campaigns."}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <EditModal level={editing.level} id={editing.id} onClose={() => setEditing(null)}
          onSaved={(text) => {
            const cid = editing.campaignId; setEditing(null); setMsg(text);
            call<{ campaigns: Camp[] }>({ action: "campaigns" }).then((r) => setList(r.campaigns)).catch(() => {});
            if (open[cid]) loadTree(cid);
          }} />
      )}
      {addingSet && (
        <AddAdsetModal campaignId={addingSet.id} campaignName={addingSet.name} campaignBudget={addingSet.daily_budget}
          onClose={() => { const id = addingSet.id; setAddingSet(null); if (open[id]) loadTree(id); }}
          onChanged={() => { call<{ campaigns: Camp[] }>({ action: "campaigns" }).then((r) => setList(r.campaigns)).catch(() => {}); }} />
      )}
      {adding && (
        <AddAdModal adsetId={adding.adsetId} adsetName={adding.adsetName} campaignName={adding.campaignName}
          onClose={() => { const id = adding.campaignId; setAdding(null); loadTree(id); }}
          onChanged={() => { call<{ campaigns: Camp[] }>({ action: "campaigns" }).then((r) => setList(r.campaigns)).catch(() => {}); }} />
      )}
      {del && (
        <div className="modal-bg" onClick={busy ? undefined : () => setDel(null)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>🗑 Delete this {levelName[del.level].toLowerCase()}?</h3>
            <div><span className="lvl-tag">{levelName[del.level]}</span> <b>{del.name}</b></div>
            <p>{del.note}</p>
            {del.running && <p className="bad-text"><b>An ad in here is running right now.</b> Deleting stops it immediately.</p>}
            <p className="bad-text"><b>This cannot be undone.</b> Past spend / leads reports stay in the dashboard.</p>
            <label className="del-type"><span>Type <b>DELETE</b> to confirm</span>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="DELETE" autoFocus />
            </label>
            {delError && <div className="error">{delError}</div>}
            <div className="modal-btns">
              <button className="btn" onClick={() => setDel(null)} disabled={busy}>Cancel</button>
              <button className="btn primary danger" onClick={confirm} disabled={busy || typed.trim().toUpperCase() !== "DELETE"}>{busy ? "Deleting…" : `Delete ${levelName[del.level].toLowerCase()}`}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
