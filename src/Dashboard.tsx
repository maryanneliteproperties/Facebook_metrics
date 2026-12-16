import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase } from "./supabase";
import { Logo } from "./App";
import CreateAd, { BuildHistory } from "./CreateAd";
import DeleteBox, { TrashIcon } from "./DeleteBox";
import {
  type AdStats, type AdAction, type ActionLog, availableAction, runAdAction, loadActions, type DailyRow, type AdInfo, type CrmRow, type Settings, type Totals,
  addDays, addRow, buildAdStats, buildAlerts, compact, contactRate, costPerVisit, count, cpc, cpl, cpm, ctr,
  dayLabel, emptyTotals, holdRate, hookRate, isVideoAd, istToday, loadData, loadSettings, loadSharedTargets, money, pct, saveSettings, saveSharedTargets, checkAdminPin, saveTargetsWithPin,
} from "./metrics";

type Tab = "overview" | "ads" | "best" | "alerts" | "create" | "recent" | "activity";
// Date presets in IST. Weeks start on Monday.
const weekStart = (iso: string) => addDays(iso, -((new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7));
const monthStart = (iso: string) => iso.slice(0, 8) + "01";
const presets: { key: string; label: string; range: (today: string) => { since: string; until: string } }[] = [
  { key: "today", label: "Today", range: (t) => ({ since: t, until: t }) },
  { key: "yesterday", label: "Yesterday", range: (t) => ({ since: addDays(t, -1), until: addDays(t, -1) }) },
  { key: "this_week", label: "This Week", range: (t) => ({ since: weekStart(t), until: t }) },
  { key: "last_week", label: "Last Week", range: (t) => ({ since: addDays(weekStart(t), -7), until: addDays(weekStart(t), -1) }) },
  { key: "this_month", label: "This Month", range: (t) => ({ since: monthStart(t), until: t }) },
  { key: "last_month", label: "Last Month", range: (t) => ({ since: monthStart(addDays(monthStart(t), -1)), until: addDays(monthStart(t), -1) }) },
  { key: "90", label: "90 Days", range: (t) => ({ since: addDays(t, -89), until: t }) },
];

// Lets any ad row ask for a pause / resume; the Dashboard shows the confirm box.
const ActionCtx = createContext<(ad: AdStats, action: AdAction) => void>(() => {});

function ActionButton({ ad }: { ad: AdStats }) {
  const ask = useContext(ActionCtx);
  const action = availableAction(ad);
  if (!action) return null;
  return (
    <button className={"btn act " + action} onClick={() => ask(ad, action)} title={action === "pause" ? "Indha ad-a Facebook la pause pannu" : "Indha ad-a Facebook la thirumba on pannu"}>
      {action === "pause" ? "⏸ Pause" : "▶ Resume"}
    </button>
  );
}

// Lets any ad row ask to delete the ad / ad set / campaign; the Dashboard shows the delete box.
const DeleteCtx = createContext<(ad: AdStats) => void>(() => {});

function DeleteButton({ ad }: { ad: AdStats }) {
  const ask = useContext(DeleteCtx);
  if (["DELETED", "ARCHIVED"].includes(ad.status)) return null;
  return <button className="btn icon-btn del-btn" onClick={() => ask(ad)} title="Delete ad / ad set / campaign"><TrashIcon /></button>;
}

type Status = { last_run_at: string | null; last_ok_at: string | null; last_error: string | null };

export default function Dashboard({ email }: { email: string }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [preset, setPreset] = useState("this_week");
  const [custom, setCustom] = useState<{ since: string; until: string }>(() => ({ since: addDays(istToday(), -6), until: istToday() }));
  const [campaign, setCampaign] = useState("all");
  const [activeOnly, setActiveOnly] = useState(false);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [data, setData] = useState<{ daily: DailyRow[]; ads: AdInfo[]; crm: CrmRow[] } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [actions, setActions] = useState<ActionLog[]>([]);
  const [pending, setPending] = useState<{ ad: AdStats; action: AdAction } | null>(null);
  const [withParents, setWithParents] = useState(true);
  const [acting, setActing] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleting, setDeleting] = useState<AdStats | null>(null);

  const range = useMemo(() => {
    if (preset === "custom") return custom;
    return presets.find((x) => x.key === preset)!.range(istToday());
  }, [preset, custom]);
  function pickDate(which: "since" | "until", value: string) {
    if (!value) return;
    const next = { ...range, [which]: value };
    if (next.since > next.until) which === "since" ? (next.until = next.since) : (next.since = next.until);
    setCustom(next);
    setPreset("custom");
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await loadData(range.since, range.until));
      const { data: st } = await supabase.rpc("fb_metrics_status");
      setStatus((st as Status[] | null)?.[0] ?? null);
      setActions(await loadActions().catch(() => []));
    } catch (e: any) {
      setError(e?.message ?? "Load failed");
    }
    setLoading(false);
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  async function refresh() {
    setSyncing(true);
    setError("");
    const { error } = await supabase.functions.invoke("fb-ads-sync", { body: { days: 3 } });
    if (error) {
      let msg = error.message;
      try {
        msg = (await (error as any).context?.json())?.error ?? msg;
      } catch { /* keep message */ }
      setError("Sync failed: " + msg);
    }
    setSyncing(false);
    load();
  }

  function askAction(ad: AdStats, action: AdAction) {
    setWithParents(true);
    setPending({ ad, action });
  }
  async function confirmAction() {
    if (!pending) return;
    const { ad, action } = pending;
    const parents = action === "resume" && ad.parentPaused && withParents;
    setActing(true);
    try {
      const r = await runAdAction(ad.ad_id, action, parents);
      const now = r.effective_status.replace(/_/g, " ").toLowerCase();
      setToast({ ok: true, text: `${ad.name}: ${action === "pause" ? "pause aagiduchu" : "resume aagiduchu"} (ippo ${now}).` });
      setPending(null);
      load();
    } catch (e: any) {
      setToast({ ok: false, text: `${ad.name}: mudiyala — ${e?.message ?? "error"}` });
    }
    setActing(false);
  }
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  // Targets live in the database so every viewer and device (and the morning notification) uses the same numbers.
  // Typing updates the screen at once; the save goes out 0.8 s after the last key.
  const [targetsInfo, setTargetsInfo] = useState<{ by: string | null; at: string | null; saving: boolean; error: string; canEdit: boolean }>({ by: null, at: null, saving: false, error: "", canEdit: false });
  const saveTimer = useRef<number | undefined>(undefined);
  const [adminPin, setAdminPin] = useState("");        // kept in memory only, for this tab
  const [pinBox, setPinBox] = useState<{ open: boolean; value: string; busy: boolean; error: string }>({ open: false, value: "", busy: false, error: "" });
  const canEditTargets = targetsInfo.canEdit || !!adminPin;
  async function unlockWithPin() {
    setPinBox((b) => ({ ...b, busy: true, error: "" }));
    try {
      await checkAdminPin(pinBox.value);
      setAdminPin(pinBox.value);
      setPinBox({ open: false, value: "", busy: false, error: "" });
    } catch (e: any) { setPinBox((b) => ({ ...b, busy: false, error: e.message })); }
  }
  useEffect(() => {
    loadSharedTargets().then((t) => {
      if (!t) return;
      const s = { targetCpl: t.targetCpl, minSpend: t.minSpend };
      setSettings(s); saveSettings(s);
      setTargetsInfo((i) => ({ ...i, by: t.updatedBy, at: t.updatedAt, canEdit: t.canEdit }));
    });
  }, []);
  function updateSettings(s: Settings) {
    if (!canEditTargets) return;
    setSettings(s);
    saveSettings(s);
    window.clearTimeout(saveTimer.current);
    if (!(s.targetCpl >= 1) || !(s.minSpend >= 0)) return;
    saveTimer.current = window.setTimeout(async () => {
      setTargetsInfo((i) => ({ ...i, saving: true, error: "" }));
      try {
        if (targetsInfo.canEdit) await saveSharedTargets(s); else await saveTargetsWithPin(adminPin, s);
        const t = await loadSharedTargets();
        setTargetsInfo({ by: t?.updatedBy ?? null, at: t?.updatedAt ?? null, saving: false, error: "", canEdit: t?.canEdit ?? targetsInfo.canEdit });
      } catch (e: any) { setTargetsInfo((i) => ({ ...i, saving: false, error: e.message ?? "Could not save" })); }
    }, 800);
  }

  const allStats = useMemo(() => (data ? buildAdStats(data.daily, data.ads, data.crm) : []), [data]);
  const campaigns = useMemo(
    () => [...new Set(allStats.map((s) => s.campaign))].sort(),
    [allStats],
  );
  const stats = useMemo(
    () => allStats.filter((s) => (campaign === "all" || s.campaign === campaign) && (!activeOnly || s.active)),
    [allStats, campaign, activeOnly],
  );
  const visibleIds = useMemo(() => new Set(stats.map((s) => s.ad_id)), [stats]);

  const totals = useMemo(() => {
    const t = emptyTotals();
    for (const s of stats) {
      for (const k of Object.keys(t) as (keyof Totals)[]) t[k] += s[k];
    }
    return t;
  }, [stats]);

  const series = useMemo(() => {
    const byDay = new Map<string, Totals>();
    for (let d = range.since; d <= range.until; d = addDays(d, 1)) byDay.set(d, emptyTotals());
    for (const r of data?.daily ?? []) if (visibleIds.has(r.ad_id) && byDay.has(r.date)) addRow(byDay.get(r.date)!, r);
    return [...byDay.entries()].map(([date, t]) => ({ date: dayLabel(date), spend: Math.round(t.spend), leads: t.leads, cpl: cpl(t) }));
  }, [data, visibleIds, range]);

  const alerts = useMemo(() => buildAlerts(stats, settings), [stats, settings]);

  return (
    <ActionCtx.Provider value={askAction}>
    <DeleteCtx.Provider value={setDeleting}>
    <div className="app">
      <header className="top">
        <div className="brand">
          <Logo size={52} />
          <div>
            <div className="brand-name">Mary Ann Elite Properties</div>
            <div className="brand-sub">Facebook Ads Metrics</div>
          </div>
        </div>
        <div className="top-actions">
          <span className="muted small">
            {status?.last_ok_at ? "Last sync " + new Date(status.last_ok_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Not synced yet"}
          </span>
          <button className="btn" onClick={refresh} disabled={syncing}>{syncing ? "Syncing…" : "↻ Refresh from Facebook"}</button>
          <button className="btn ghost" onClick={() => supabase.auth.signOut()} title={email}>Sign out</button>
        </div>
      </header>

      <section className="targets" aria-label="Performance targets">
        <div className="targets-title">
          <b>🎯 Performance targets</b>
          <span>CPL colours, Best &amp; Worst, Alerts and the morning notification use these numbers — the same for everyone</span>
          <span className="tf-saved">
            {targetsInfo.saving ? "Saving…" : targetsInfo.error ? <span className="bad-text">Not saved: {targetsInfo.error}</span>
              : !canEditTargets ? <>🔒 Only the admin can change these · <button type="button" className="linkish" onClick={() => setPinBox({ open: true, value: "", busy: false, error: "" })}>🔓 Unlock with admin PIN</button></>
              : targetsInfo.at ? `${adminPin && !targetsInfo.canEdit ? "🔓 Unlocked · " : ""}Saved · ${targetsInfo.by && targetsInfo.by !== "setup" ? targetsInfo.by + " · " : ""}${new Date(targetsInfo.at).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}` : ""}
          </span>
        </div>
        <label className="target-field">
          <span className="tf-label">Target cost per lead</span>
          <span className="tf-input">
            <span>₹</span>
            <input type="number" min={1} inputMode="numeric" disabled={!canEditTargets} title={canEditTargets ? undefined : "Only the admin can change this"} value={settings.targetCpl} onChange={(e) => updateSettings({ ...settings, targetCpl: Number(e.target.value) || 0 })} />
          </span>
          <span className="tf-hint">
            <i className="dot-g" /> up to {money(settings.targetCpl)} <i className="dot-o" /> above <i className="dot-r" /> over {money(settings.targetCpl * 1.5)}
          </span>
        </label>
        <label className="target-field">
          <span className="tf-label">Minimum spend to judge an ad</span>
          <span className="tf-input">
            <span>₹</span>
            <input type="number" min={0} step={100} inputMode="numeric" disabled={!canEditTargets} title={canEditTargets ? undefined : "Only the admin can change this"} value={settings.minSpend} onChange={(e) => updateSettings({ ...settings, minSpend: Number(e.target.value) || 0 })} />
          </span>
          <span className="tf-hint">Ads below this spend are not ranked yet</span>
        </label>
      </section>

      <div className="filters">
        <div className="seg">
          {presets.map((p) => (
            <button key={p.key} className={preset === p.key ? "on" : ""} onClick={() => setPreset(p.key)}>{p.label}</button>
          ))}
        </div>
        <div className={"dates" + (preset === "custom" ? " on" : "")} title="Select date">
          <span>📅</span>
          <input type="date" aria-label="From date" value={range.since} max={istToday()} onChange={(e) => pickDate("since", e.target.value)} />
          <span className="muted">to</span>
          <input type="date" aria-label="To date" value={range.until} max={istToday()} onChange={(e) => pickDate("until", e.target.value)} />
        </div>
        <select value={campaign} onChange={(e) => setCampaign(e.target.value)}>
          <option value="all">All campaigns</option>
          {campaigns.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Active ads only
        </label>
      </div>

      {status?.last_error && <div className="error">Last sync error: {status.last_error}</div>}
      {error && <div className="error">{error}</div>}

      <nav className="tabs">
        {([
          ["overview", "Overview"],
          ["ads", `Ads (${stats.length})`],
          ["best", "Best & Worst"],
          ["alerts", `Alerts${alerts.length ? ` (${alerts.length})` : ""}`],
          ["create", "＋ Manage Ads"],
          ["recent", "Recently Created"],
          ["activity", "Activity Log"],
        ] as [Tab, string][]).map(([k, l]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </nav>

      {loading && !data ? (
        <div className="center muted">Loading…</div>
      ) : (
        <main className={loading ? "dim" : ""}>
          {tab === "overview" && <Overview totals={totals} series={series} stats={stats} settings={settings} />}
          {tab === "ads" && (
            <>
              <AdsTable stats={stats} />
              <ColumnGuide settings={settings} stats={stats} />
            </>
          )}
          {tab === "best" && <BestWorst stats={stats} settings={settings} actions={actions} />}
          {tab === "alerts" && <Alerts alerts={alerts} />}
          {tab === "create" && <CreateAd stats={allStats} onChanged={load} />}
          {tab === "recent" && <BuildHistory />}
          {tab === "activity" && <RecentActions actions={actions} />}
        </main>
      )}

      {pending && (
        <ConfirmBox
          ad={pending.ad}
          action={pending.action}
          withParents={withParents}
          setWithParents={setWithParents}
          busy={acting}
          onCancel={() => setPending(null)}
          onConfirm={confirmAction}
        />
      )}
      {pinBox.open && (
        <div className="modal-bg" onClick={pinBox.busy ? undefined : () => setPinBox((b) => ({ ...b, open: false }))}>
          <form className="modal card" style={{ width: "min(380px, 100%)" }} onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); unlockWithPin(); }}>
            <h3>🔓 Admin PIN</h3>
            <p className="muted small">Enter the admin PIN to change the performance targets in this tab. Close the tab to lock again.</p>
            <input type="password" inputMode="numeric" autoComplete="off" autoFocus value={pinBox.value} onChange={(e) => setPinBox((b) => ({ ...b, value: e.target.value }))} className="pin-input" />
            {pinBox.error && <div className="error">{pinBox.error}</div>}
            <div className="modal-btns">
              <button type="button" className="btn" onClick={() => setPinBox((b) => ({ ...b, open: false }))} disabled={pinBox.busy}>Cancel</button>
              <button className="btn primary" disabled={pinBox.busy || pinBox.value.trim().length < 4}>{pinBox.busy ? "Checking…" : "Unlock"}</button>
            </div>
          </form>
        </div>
      )}
      {deleting && (
        <DeleteBox
          adId={deleting.ad_id}
          adName={deleting.name}
          onClose={() => setDeleting(null)}
          onDone={(text) => { setDeleting(null); setToast({ ok: true, text }); load(); }}
        />
      )}
      {toast && <div className={"toast " + (toast.ok ? "ok" : "bad")} onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
    </DeleteCtx.Provider>
    </ActionCtx.Provider>
  );
}

function ConfirmBox({ ad, action, withParents, setWithParents, busy, onCancel, onConfirm }: {
  ad: AdStats; action: AdAction; withParents: boolean; setWithParents: (v: boolean) => void; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const parentCase = action === "resume" && ad.parentPaused;
  return (
    <div className="modal-bg" onClick={busy ? undefined : onCancel}>
      <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <h3>{action === "pause" ? "⏸ Indha ad-a pause pannanumaa?" : "▶ Indha ad-a resume pannanumaa?"}</h3>
        <AdName ad={ad} />
        <div className="modal-nums">
          <span>Spend <b>{money(ad.spend)}</b></span>
          <span>Leads <b>{count(ad.leads)}</b></span>
          <span>CPL <b>{money(cpl(ad))}</b></span>
        </div>
        {action === "pause" ? (
          <p>Facebook la indha ad udane nirkkum, spend aagaadhu. Venumna thirumba <b>Resume</b> pannalaam.</p>
        ) : (
          <p>Facebook la indha ad thirumba run aaga aarambikkum, ad set budget padi <b>spend aagum</b>.</p>
        )}
        {parentCase && (
          <label className="check parent">
            <input type="checkbox" checked={withParents} onChange={(e) => setWithParents(e.target.checked)} />
            <span>
              Campaign / ad set-um on pannu <span className="muted">({ad.campaign})</span>
              <br />
              <small className="muted">Campaign paused-aa irundha, ad mattum on panna run aagaadhu. Idha on panna andha campaign / ad set-la ulla matha active ads-um run aagum.</small>
            </span>
          </label>
        )}
        <div className="modal-btns">
          <button className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className={"btn primary " + (action === "pause" ? "danger" : "")} onClick={onConfirm} disabled={busy}>
            {busy ? "Facebook la panrom…" : action === "pause" ? "Yes, pause" : "Yes, resume"}
          </button>
        </div>
      </div>
    </div>
  );
}

const ACTION_LABEL: Record<string, string> = {
  pause: "⏸ Pause", resume: "▶ Resume", delete_ad: "Delete ad", delete_adset: "Delete ad set", delete_campaign: "Delete campaign",
  edit_ad: "Edit ad", edit_adset: "Edit ad set", edit_campaign: "Edit campaign",
};

// Facebook's error text is long and technical; show what it means, keep the original on hover.
function friendlyError(e: string | null): string {
  const t = e ?? "";
  if (/archived/i.test(t)) return "Not done: this ad had been archived in Ads Manager, and Facebook does not allow pausing / resuming archived ads.";
  if (/deleted/i.test(t)) return "Not done: this item had already been deleted on Facebook.";
  if (/permission|\(#200\)|code 200|\b10\b.*permission/i.test(t)) return "Not done: the Facebook token has no permission for this.";
  if (/temporarily unavailable|unknown error|code 1\b|error 2\b/i.test(t)) return "Not done: Facebook was temporarily unavailable. Try again.";
  if (/performance goal/i.test(t)) return "Not done: Facebook refused the ad set's goal (old Quality lead ad sets cannot be changed this way).";
  return t ? `Not done: ${t.replace(/^Facebook error \d+:\s*/, "")}` : "Not done";
}

function RecentActions({ actions }: { actions: ActionLog[] }) {
  const [filter, setFilter] = useState<"all" | "pause" | "delete" | "edit" | "failed">("all");
  const rows = actions.filter((a) =>
    filter === "all" ? true : filter === "failed" ? !a.ok : filter === "pause" ? a.action === "pause" || a.action === "resume" : a.action.startsWith(filter));
  return (
    <section className="card">
      <div className="camp-head">
        <h3>Activity log</h3>
        <div className="seg small-seg">
          {([["all", "All"], ["pause", "Pause / Resume"], ["edit", "Edits"], ["delete", "Deletes"], ["failed", "Failed"]] as const).map(([k, l]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>Everything done to ads from this site: pause, resume, edit and delete. Last 200 actions.</p>
      {!rows.length ? <div className="muted">Nothing here yet.</div> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>When</th><th>Item</th><th>Action</th><th>By</th><th>Result</th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td style={{ whiteSpace: "nowrap" }}>{new Date(a.created_at).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}</td>
                  <td className="name" style={{ whiteSpace: "normal" }}>{a.ad_name}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{a.action === "resume" && a.include_parents ? "▶ Resume (+ campaign)" : ACTION_LABEL[a.action] ?? a.action}</td>
                  <td>{a.by_email}</td>
                  <td className={a.ok ? "good-text" : "bad-text"} style={{ whiteSpace: "normal" }} title={a.ok ? undefined : a.error ?? undefined}>
                    {a.ok ? "✓ " + (a.status_after ?? "done").replace(/_/g, " ").toLowerCase() : friendlyError(a.error)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------- Overview ----------------
function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className={"kpi " + (tone ?? "")}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

function Overview({ totals, series, stats, settings }: { totals: Totals; series: any[]; stats: AdStats[]; settings: Settings }) {
  const c = cpl(totals);
  // Hook rate only makes sense for video ads; image ads would dilute it.
  const videoTotals = useMemo(() => {
    const t = emptyTotals();
    for (const s of stats) if (isVideoAd(s)) for (const k of Object.keys(t) as (keyof Totals)[]) t[k] += s[k];
    return t;
  }, [stats]);
  const byCampaign = useMemo(() => {
    const m = new Map<string, Totals & { name: string; ads: number }>();
    for (const s of stats) {
      const row = m.get(s.campaign) ?? { ...emptyTotals(), name: s.campaign, ads: 0 };
      for (const k of Object.keys(emptyTotals()) as (keyof Totals)[]) row[k] += s[k];
      row.ads++;
      m.set(s.campaign, row);
    }
    return [...m.values()].sort((a, b) => b.spend - a.spend);
  }, [stats]);
  const [campSort, setCampSort] = useState<SortState>({ key: "spend", dir: -1 });
  const campRows = useMemo(() => {
    type R = (typeof byCampaign)[number];
    const get: Record<string, (r: R) => number | string | null> = {
      name: (r) => r.name, ads: (r) => r.ads, spend: (r) => r.spend, leads: (r) => r.leads, cpl: (r) => cpl(r), ctr: (r) => ctr(r),
      crm: (r) => r.crm_leads, visits: (r) => r.site_visits,
    };
    return [...byCampaign].sort(compareBy(get[campSort.key] ?? get.spend, campSort.dir));
  }, [byCampaign, campSort]);

  return (
    <>
      <section className="kpis">
        <Kpi label="Amount spent" value={money(totals.spend)} />
        <Kpi label="Leads (Facebook)" value={count(totals.leads)} />
        <Kpi label="Cost per lead" value={money(c)} sub={`Target ${money(settings.targetCpl)}`} tone={c == null ? undefined : c <= settings.targetCpl ? "good" : "bad"} />
        <Kpi label="Impressions" value={compact(totals.impressions)} sub={`CPM ${money(cpm(totals))}`} />
        <Kpi label="Link clicks" value={count(totals.link_clicks)} sub={`CPC ${money(cpc(totals), true)}`} />
        <Kpi label="Link CTR" value={pct(ctr(totals))} tone={ctr(totals) == null ? undefined : ctr(totals)! >= 1 ? "good" : "bad"} />
        <Kpi label="Video hook rate" value={pct(hookRate(videoTotals))} sub={`Video ads only · Hold ${pct(holdRate(videoTotals))}`} />
        <Kpi label="Engagement" value={compact(totals.post_engagement)} sub={`${count(totals.messaging_started)} chats started`} />
        <Kpi label="Leads in CRM" value={count(totals.crm_leads)} sub={`${pct(contactRate(totals))} contacted`} />
        <Kpi label="Site visits" value={count(totals.site_visits)} sub={`Cost / visit ${money(costPerVisit(totals))}`} />
      </section>

      <section className="card">
        <h3>Daily spend & leads</h3>
        <div style={{ height: 280 }}>
          <ResponsiveContainer>
            <ComposedChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#eee" vertical={false} />
              <XAxis dataKey="date" tick={{ fontSize: 12 }} interval="preserveStartEnd" />
              <YAxis yAxisId="s" tick={{ fontSize: 12 }} tickFormatter={(v) => "₹" + compact(v)} width={60} />
              <YAxis yAxisId="l" orientation="right" tick={{ fontSize: 12 }} width={36} allowDecimals={false} />
              <Tooltip formatter={(v: any, n: any) => (n === "Spend" ? money(v) : n === "CPL" ? money(v) : v)} />
              <Bar yAxisId="s" dataKey="spend" name="Spend" fill="#F2C230" radius={[4, 4, 0, 0]} />
              <Line yAxisId="l" dataKey="leads" name="Leads" stroke="#3A3A3A" strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="legend"><span className="sw y" /> Spend <span className="sw d" /> Leads</div>
      </section>

      <section className="card">
        <h3>Campaigns</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <SortTh k="name" label="Campaign" sort={campSort} setSort={setCampSort} text />
                <SortTh k="ads" label="Ads" sort={campSort} setSort={setCampSort} />
                <SortTh k="spend" label="Spend" sort={campSort} setSort={setCampSort} />
                <SortTh k="leads" label="Leads" sort={campSort} setSort={setCampSort} />
                <SortTh k="cpl" label="CPL" sort={campSort} setSort={setCampSort} />
                <SortTh k="ctr" label="CTR" sort={campSort} setSort={setCampSort} />
                <SortTh k="crm" label="CRM leads" sort={campSort} setSort={setCampSort} />
                <SortTh k="visits" label="Site visits" sort={campSort} setSort={setCampSort} />
              </tr>
            </thead>
            <tbody>
              {campRows.map((r) => (
                <tr key={r.name}>
                  <td className="name">{r.name}</td>
                  <td>{r.ads}</td>
                  <td>{money(r.spend)}</td>
                  <td>{count(r.leads)}</td>
                  <td className={cplTone(cpl(r), settings)}>{money(cpl(r))}</td>
                  <td>{pct(ctr(r))}</td>
                  <td>{count(r.crm_leads)}</td>
                  <td>{count(r.site_visits)}</td>
                </tr>
              ))}
              {!byCampaign.length && <tr><td colSpan={8} className="muted">Indha dates la data illa.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

// Clickable column header: ↕ when not sorted, ↓ / ↑ when it is. First click sorts high-to-low (A-Z for text).
type SortState = { key: string; dir: 1 | -1 };
function SortTh({ k, label, sort, setSort, text = false, align }: { k: string; label: string; sort: SortState; setSort: (f: (s: SortState) => SortState) => void; text?: boolean; align?: "left" | "right" }) {
  const on = sort.key === k;
  return (
    <th className={"sortable" + (on ? " on" : "")} style={align ? { textAlign: align } : undefined}
      onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : text ? 1 : -1 }))}
      title="Click to sort">
      {label}<span className="sort-ic">{on ? (sort.dir === -1 ? "↓" : "↑") : "↕"}</span>
    </th>
  );
}
function compareBy<T>(get: (r: T) => number | string | null | undefined, dir: 1 | -1) {
  return (a: T, b: T) => {
    const x = get(a), y = get(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === "string" || typeof y === "string") return String(x).localeCompare(String(y), "en", { numeric: true, sensitivity: "base" }) * dir;
    return ((x as number) - (y as number)) * dir;
  };
}

const cplTone = (v: number | null, s: Settings) => (v == null ? "" : Math.round(v) <= s.targetCpl ? "good-text" : v > s.targetCpl * 1.5 ? "bad-text" : "warn-text");

// ---------------- Ads table ----------------
type Col = { key: string; label: string; get: (s: AdStats) => number | null; fmt: (v: number | null) => string };
const cols: Col[] = [
  { key: "spend", label: "Spend", get: (s) => s.spend, fmt: (v) => money(v) },
  { key: "impressions", label: "Impr.", get: (s) => s.impressions, fmt: count },
  { key: "freq", label: "Freq 7d", get: (s) => s.frequency_7d, fmt: (v) => (v ? v.toFixed(2) : "—") },
  { key: "link_clicks", label: "Clicks", get: (s) => s.link_clicks, fmt: count },
  { key: "ctr", label: "CTR", get: ctr, fmt: pct },
  { key: "cpc", label: "CPC", get: cpc, fmt: (v) => money(v, true) },
  { key: "cpm", label: "CPM", get: cpm, fmt: (v) => money(v) },
  { key: "hook", label: "Hook", get: (s) => (isVideoAd(s) ? hookRate(s) : null), fmt: pct },
  { key: "eng", label: "Engage.", get: (s) => s.post_engagement, fmt: count },
  { key: "leads", label: "Leads", get: (s) => s.leads, fmt: count },
  { key: "cpl", label: "CPL", get: cpl, fmt: (v) => money(v) },
  { key: "crm", label: "CRM", get: (s) => s.crm_leads, fmt: count },
  { key: "visits", label: "Visits", get: (s) => s.site_visits, fmt: count },
];

function AdsTable({ stats }: { stats: AdStats[] }) {
  const [sort, setSort] = useState<SortState>({ key: "spend", dir: -1 });
  const [q, setQ] = useState("");
  const [pageSize, setPageSize] = useState<number>(() => {
    try { return Number(localStorage.getItem("fb-metrics-page-size-v2")) || 10; } catch { return 10; }
  });
  const [page, setPage] = useState(1);
  const rows = useMemo(() => {
    const filtered = stats.filter((s) => !q || (s.name + " " + s.campaign + " " + s.adset).toLowerCase().includes(q.toLowerCase()));
    const get = sort.key === "name" ? (s: AdStats) => s.name : (cols.find((c) => c.key === sort.key) ?? cols[0]).get;
    return [...filtered].sort(compareBy(get, sort.dir));
  }, [stats, sort, q]);

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * pageSize, current * pageSize);
  // Back to page 1 whenever the list itself changes (search, sort, filters, date range).
  useEffect(() => setPage(1), [stats, sort, q, pageSize]);
  function changeSize(n: number) {
    setPageSize(n);
    try { localStorage.setItem("fb-metrics-page-size-v2", String(n)); } catch { /* ignore */ }
  }
  const pager = <Pager total={rows.length} page={current} pages={pages} pageSize={pageSize} onPage={setPage} onSize={changeSize} />;

  return (
    <section className="card">
      <div className="row-between">
        <h3>Every ad</h3>
        <input className="search" placeholder="Search ad / campaign…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {pager}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <SortTh k="name" label="Ad" sort={sort} setSort={setSort} text />
              {cols.map((c) => <SortTh key={c.key} k={c.key} label={c.label} sort={sort} setSort={setSort} />)}
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((s) => (
              <tr key={s.ad_id}>
                <td className="name">
                  <AdName ad={s} />
                </td>
                {cols.map((c) => <td key={c.key}>{c.fmt(c.get(s))}</td>)}
                <td style={{ whiteSpace: "nowrap" }}><ActionButton ad={s} /> <DeleteButton ad={s} /></td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={cols.length + 2} className="muted">Ads illa.</td></tr>}
          </tbody>
        </table>
      </div>
      {pager}
    </section>
  );
}

function ColumnGuide({ settings, stats }: { settings: Settings; stats: AdStats[] }) {
  // Worked example: the land ad with the lowest CPL in the current view.
  const best = stats
    .filter((s) => !s.hiring && s.leads > 0 && s.spend >= settings.minSpend)
    .sort((a, b) => cpl(a)! - cpl(b)!)[0];
  const rows: [string, string, string, string][] = [
    ["Spend", "Andha ad ku aana selavu", "Facebook kudukura amount", "—"],
    ["Impr.", "Ad evlo thadava screen la show aachu", "—", "—"],
    ["Freq 7d", "Last 7 days la oru aal sraasari-aa evlo thadava paathaanga", "Impressions ÷ Reach", "3.5 ku keezha. Mela pona ad bore adikka aarambikkum"],
    ["Clicks", "Link-a click pannavanga", "—", "—"],
    ["CTR", "100 per paatha evlo per click pannaanga", "Clicks ÷ Impr × 100", "1% ku mela"],
    ["CPC", "Oru click ku selavu", "Spend ÷ Clicks", "Kammi-aa irundha nalladhu"],
    ["CPM", "1,000 impressions ku selavu", "Spend ÷ Impr × 1000", "₹80–150 normal"],
    ["Hook", "Video ads la 3 second paathavanga %", "3-sec views ÷ Impr", "25% mela. Image ads ku \"—\""],
    ["Engage.", "Likes, comments, shares, clicks ellaam serthu", "—", "—"],
    ["Leads", "Facebook form fill pannavanga", "Facebook count", "—"],
    ["CPL ⭐", "Oru lead ku selavu — mukkiyamaanadhu", "Spend ÷ Leads", `Unga target (${money(settings.targetCpl)}) ku keezha`],
    ["CRM", "Andha ad la irundhu telecaller CRM ku vandha leads", "facebook_leads table", "Leads-oda kitta irukanum (hiring ads ku compare panna maattom)"],
    ["Visits", "Site visit date pottirukura leads", "CRM la irundhu", "Telecallers site visit date update panna varum"],
  ];
  return (
    <section className="card guide">
      <h3>Column guide</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Column</th><th>Meaning</th><th>How it's calculated</th><th>Good level</th></tr>
          </thead>
          <tbody>
            {rows.map(([c, a, f, g]) => (
              <tr key={c}><td><b>{c}</b></td><td>{a}</td><td className="muted">{f}</td><td>{g}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {best && (
        <p className="example">
          <b>Example ({best.name}):</b> {money(best.spend)} ÷ {count(best.leads)} leads = <b>{money(cpl(best))} CPL</b>. CTR {pct(ctr(best))}, CPC {money(cpc(best), true)}.{" "}
          Indha dates la idhu dhaan unga best ad (lowest CPL)
          {best.active ? ", ippo active-aa run aagudhu." : `, aana ippo "${best.status.replace(/_/g, " ").toLowerCase()}" la iruku. Thirumba on pannalaam.`}
        </p>
      )}
      <p className="muted small">Freq 7d la "—" vandha, andha ad last 7 days la run aagala (paused) nu artham.</p>
    </section>
  );
}

function Pager({ total, page, pages, pageSize, onPage, onSize }: { total: number; page: number; pages: number; pageSize: number; onPage: (p: number) => void; onSize: (n: number) => void }) {
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(page * pageSize, total);
  // Page numbers around the current page, with first/last and gaps.
  const nums: (number | "…")[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
    else if (nums[nums.length - 1] !== "…") nums.push("…");
  }
  return (
    <div className="pager">
      <label className="pager-size">
        Items per page
        <select value={pageSize} onChange={(e) => onSize(Number(e.target.value))}>
          {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <span className="muted small">{from}–{to} of {total} ads</span>
      <div className="pager-btns">
        <button className="btn" disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page">«</button>
        <button className="btn" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹</button>
        {nums.map((n, i) =>
          n === "…" ? <span key={"g" + i} className="muted">…</span> : (
            <button key={n} className={"btn" + (n === page ? " primary" : "")} onClick={() => onPage(n)}>{n}</button>
          ),
        )}
        <button className="btn" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">›</button>
        <button className="btn" disabled={page >= pages} onClick={() => onPage(pages)} aria-label="Last page">»</button>
      </div>
    </div>
  );
}

function AdName({ ad }: { ad: AdStats }) {
  return (
    <div className="adname">
      {ad.thumbnail ? <img src={ad.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="thumb" />}
      <div>
        <div className="ad-title" title={ad.name}>{ad.name}</div>
        <div className="ad-sub">
          <span className={"pill " + (ad.active ? "on" : "off")}>{ad.active ? "Active" : ad.status.replace(/_/g, " ").toLowerCase()}</span>
          {ad.campaign}
        </div>
      </div>
    </div>
  );
}

// ---------------- Best & worst ----------------
function BestWorst({ stats, settings, actions }: { stats: AdStats[]; settings: Settings; actions: ActionLog[] }) {
  const [limit, setLimit] = useState<number>(() => {
    try { return Number(localStorage.getItem("fb-metrics-rank-limit")) || 10; } catch { return 10; }
  });
  function changeLimit(n: number) {
    setLimit(n);
    try { localStorage.setItem("fb-metrics-rank-limit", String(n)); } catch { /* ignore */ }
  }
  const take = <T,>(list: T[]) => (limit === -1 ? list : list.slice(0, limit));

  const judged = stats.filter((s) => s.spend >= settings.minSpend);
  const withLeads = judged.filter((s) => s.leads > 0).sort((a, b) => cpl(a)! - cpl(b)!);
  // Every judged ad lands in exactly one list: Best = CPL at or under target; Worst = no leads, or CPL above target.
  const bestAll = withLeads.filter((s) => Math.round(cpl(s)!) <= settings.targetCpl);
  const noLeads = judged.filter((s) => s.leads === 0).sort((a, b) => b.spend - a.spend);
  const overTarget = withLeads.filter((s) => Math.round(cpl(s)!) > settings.targetCpl).reverse();
  const worstAll = [...noLeads, ...overTarget];
  const qualityAll = judged.filter((s) => s.site_visits > 0).sort((a, b) => costPerVisit(a)! - costPerVisit(b)!);
  const best = take(bestAll), worst = take(worstAll), quality = take(qualityAll);
  const notJudged = stats.length - judged.length;
  const shown = (n: number, all: number) => (n < all ? ` (${n} of ${all})` : ` (${all})`);

  return (
    <>
      <div className="row-between">
        <p className="muted small" style={{ margin: 0 }}>
          {money(settings.minSpend)} ku mela spend aana {judged.length} ads mattum compare pannirukom{notJudged ? ` (${notJudged} ads ku innum data kammi)` : ""}. Target CPL {money(settings.targetCpl)}.
        </p>
        <label className="pager-size">
          Show
          <select value={limit} onChange={(e) => changeLimit(Number(e.target.value))}>
            {[5, 10, 20].map((n) => <option key={n} value={n}>Top {n}</option>)}
            <option value={-1}>All</option>
          </select>
        </label>
      </div>
      <div className="grid2" style={{ marginTop: 12 }}>
        <RankCard title={`🏆 Best ads — within target CPL${shown(best.length, bestAll.length)}`} tone="good" ads={best} empty={`Target CPL (${money(settings.targetCpl)}) ku keezha endha ad-um illa.`} settings={settings} />
        <RankCard title={`⚠️ Worst ads — over target / no leads${shown(worst.length, worstAll.length)}`} tone="bad" ads={worst} empty={`Ellaa ads-um target CPL (${money(settings.targetCpl)}) ku keezha iruku 👍`} settings={settings} />
      </div>
      <RankCard
        title={`🏠 Best for site visits — lowest cost per visit${qualityAll.length ? shown(quality.length, qualityAll.length) : ""}`}
        tone="good"
        ads={quality}
        empty="Innum site visits CRM la record aagala. Telecaller Leads page la site visit date podumbodhu inga varum."
        settings={settings}
        showVisits
      />
      <section className="card">
        <h3>Best / Worst eppadi decide pannudhu</h3>
        <ol className="how">
          <li><b>Mudhal filter:</b> {money(settings.minSpend)} ku mela spend aana ads mattum compare pannum. Kammiyaa spend aana ads ku innum data podhaadhu (mela Performance targets la maathalaam).</li>
          <li><b>Best</b> = <b>CPL target-ku keezha</b> irukura ads, kammi CPL mudhalla. Ivangala scale pannunga / duplicate pannunga.</li>
          <li><b>Worst</b> = mudhalla <b>spend aagi 0 leads</b> vandha ads, adhukku apram <b>target CPL-a thaandina</b> ads (adhigam irukuradhu mudhalla). Ivangala pause pannunga / creative maathunga.</li>
          <li><b>Show:</b> Top 5 / 10 / 20 / All. "All" la judge aana ovvoru ad-um Best illa Worst, rendula oru list la mattum varum.</li>
          <li><b>Colour:</b> CPL target ({money(settings.targetCpl)}) ku keezha <span className="good-text">🟢 green</span>, target-a thaandina <span className="warn-text">🟠 orange</span>, target-a vida 1.5x ({money(settings.targetCpl * 1.5)}) mela <span className="bad-text">🔴 red</span>.</li>
          <li><b>Best for site visits</b> = site visit vandha ads la <b>oru visit ku selavu</b> (Spend ÷ Visits) kammi irukura ads.</li>
        </ol>
      </section>
    </>
  );
}

function RankCard({ title, ads, tone, empty, settings, showVisits }: { title: string; ads: AdStats[]; tone: "good" | "bad"; empty: string; settings: Settings; showVisits?: boolean }) {
  return (
    <section className={"card rank " + tone}>
      <h3>{title}</h3>
      {!ads.length && <p className="muted">{empty}</p>}
      <ol>
        {ads.map((s) => (
          <li key={s.ad_id}>
            <AdName ad={s} />
            <div className="rank-nums">
              <div><b className={showVisits ? "" : cplTone(cpl(s), settings)}>{showVisits ? money(costPerVisit(s)) : s.leads ? money(cpl(s)) : "0 leads"}</b><span>{showVisits ? "per visit" : "CPL"}</span></div>
              <div><b>{money(s.spend)}</b><span>spend</span></div>
              <div><b>{showVisits ? s.site_visits : s.leads}</b><span>{showVisits ? "visits" : "leads"}</span></div>
              <div><b>{pct(ctr(s))}</b><span>CTR</span></div>
            </div>
            <div className="rank-act"><ActionButton ad={s} /> <DeleteButton ad={s} /></div>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------------- Alerts ----------------
function Alerts({ alerts }: { alerts: ReturnType<typeof buildAlerts> }) {
  if (!alerts.length) return <section className="card"><p>Active ads la problem edhuvum illa 👍</p></section>;
  return (
    <section className="card">
      <h3>Action venum</h3>
      <ul className="alerts">
        {alerts.map((a, i) => (
          <li key={i} className={a.level}>
            <div className="alert-head"><span className={"dot " + a.level} />{a.title}</div>
            <div className="alert-ad">{a.ad.name} · <span className="muted">{a.ad.campaign}</span></div>
            <div className="muted">{a.detail}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}
