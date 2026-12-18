import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./supabase";
import DeleteBox, { CampaignManager, TrashIcon } from "./DeleteBox";
import { Pager } from "./Dashboard";
import { AiImagePanel } from "./AiImage";
import { type AdStats, cpl, ctr, money, count, pct, runAdAction } from "./metrics";

// ---------- API ----------
async function builder<T = any>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("fb-ad-builder", { body: { action, ...body } });
  if (error) {
    let msg = error.message;
    try {
      const j = await (error as any).context?.json();
      msg = (j?.step ? `[${j.step}] ` : "") + (j?.error ?? msg);
    } catch { /* keep */ }
    throw new Error(msg);
  }
  return data as T;
}

type Form = { id: string; name: string; leads_count?: number; created_time?: string };
type Options = { page: { id: string; name: string; picture: string | null }; token: "page" | "system_user"; forms: Form[] };
type Geo = { key: string; name: string; type: string; region?: string; country_code?: string; country_name?: string; radius?: number };
type Interest = { id: string; name: string; audience?: number | null; path?: string };
type Card = { image_hash: string; url: string; headline: string; description: string };
export type Creative = {
  name: string; format: "image" | "video" | "carousel"; message: string; headline: string; description: string; cta: string; form_id: string;
  image_hash: string; image_url: string; video_id: string; thumbnail_url: string; cards: Card[];
};
type Built = { ad_id: string; adset_id?: string; campaign_id?: string };

const CTA_LABELS: Record<string, string> = {
  SIGN_UP: "Sign up", LEARN_MORE: "Learn more", APPLY_NOW: "Apply now", GET_QUOTE: "Get quote",
  CONTACT_US: "Contact us", BOOK_NOW: "Book now", SUBSCRIBE: "Subscribe", DOWNLOAD: "Download",
};
const GULF = [["IN", "India"], ["AE", "UAE"], ["SA", "Saudi Arabia"], ["QA", "Qatar"], ["KW", "Kuwait"], ["OM", "Oman"], ["BH", "Bahrain"], ["SG", "Singapore"], ["MY", "Malaysia"]] as const;
const ACCOUNT = "494221626659721";
const adsManagerUrl = (adId: string) => `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${ACCOUNT}&selected_ad_ids=${adId}`;
const emptyCreative = (): Creative => ({ name: "", format: "image", message: "", headline: "", description: "", cta: "SIGN_UP", form_id: "", image_hash: "", image_url: "", video_id: "", thumbnail_url: "", cards: [] });
const toBase64 = (file: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
const istNowLocal = () => { const d = new Date(Date.now() + 5.5 * 3600000 + 15 * 60000); return d.toISOString().slice(0, 16); };
const localToIso = (v: string) => (v ? new Date(v + ":00+05:30").toISOString() : undefined);

// ---------- add an ad to an existing ad set ----------
export function AddAdModal({ adsetId, adsetName, campaignName, onClose, onChanged }: {
  adsetId: string; adsetName: string; campaignName: string; onClose: () => void; onChanged: () => void;
}) {
  const [forms, setForms] = useState<Form[] | null>(null);
  const [creative, setCreative] = useState<Creative>(emptyCreative());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [built, setBuilt] = useState<Built | null>(null);

  useEffect(() => {
    builder<Options>("options").then((o) => setForms(o.forms)).catch((e) => setError(e.message));
  }, []);

  const ok = !!creative.form_id && (creative.format === "image" ? !!creative.image_hash : creative.format === "video" ? !!creative.video_id && !!creative.thumbnail_url : creative.cards.filter((c) => c.image_hash).length >= 2);

  async function submit() {
    setBusy(true); setError("");
    try {
      const r = await builder<Built>("add_ad", { adset_id: adsetId, ad: creative });
      setBuilt(r); onChanged();
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  return (
    <div className="modal-bg" onClick={busy ? undefined : onClose}>
      <div className="modal card wide-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="camp-head">
          <h3>＋ Add ad to this ad set</h3>
          <button className="btn small" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <div className="muted small"><span className="lvl-tag">Campaign</span> {campaignName} &nbsp; <span className="lvl-tag">Ad set</span> <b>{adsetName}</b></div>
        {built ? (
          <Result built={built} onDone={onClose} onChanged={onChanged} />
        ) : (
          <>
            <p className="muted small">The ad uses this ad set's audience, budget and schedule. It is created <b>paused</b>; preview it, then Go live.</p>
            {!forms && !error && <div className="muted">Loading lead forms…</div>}
            {forms && <CreativeEditor value={creative} onChange={setCreative} forms={forms} />}
            {error && <div className="error">{error}</div>}
            <div className="modal-btns">
              <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
              <button className="btn primary" onClick={submit} disabled={busy || !ok}>{busy ? "Creating on Facebook…" : "Create ad (paused)"}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- add an ad set (with its first ad) to an existing campaign ----------
export function AddAdsetModal({ campaignId, campaignName, campaignBudget, onClose, onChanged }: {
  campaignId: string; campaignName: string; campaignBudget: number | null; onClose: () => void; onChanged: () => void;
}) {
  const [forms, setForms] = useState<Form[] | null>(null);
  const [step, setStep] = useState(1);
  const [adset, setAdset] = useState<AdsetForm>(emptyAdset());
  const [budget, setBudget] = useState("300");
  const [creative, setCreative] = useState<Creative>(emptyCreative());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [built, setBuilt] = useState<Built | null>(null);
  const needBudget = campaignBudget == null;

  useEffect(() => {
    builder<Options>("options").then((o) => setForms(o.forms)).catch((e) => setError(e.message));
  }, []);

  const ok1 = adsetOk(adset) && (!needBudget || Number(budget) >= 100);
  const ok2 = !!creative.form_id && (creative.format === "image" ? !!creative.image_hash : creative.format === "video" ? !!creative.video_id && !!creative.thumbnail_url : creative.cards.filter((c) => c.image_hash).length >= 2);

  async function submit() {
    setBusy(true); setError("");
    try {
      const r = await builder<Built>("add_adset", {
        campaign_id: campaignId,
        adset: { ...adsetPayload(adset, `${campaignName} - ad set`), daily_budget: needBudget ? Number(budget) : undefined },
        ad: { ...creative, name: creative.name || `${campaignName} - ad` },
      });
      setBuilt(r); onChanged();
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  return (
    <div className="modal-bg" onClick={busy ? undefined : onClose}>
      <div className="modal card wide-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="camp-head">
          <h3>＋ Add ad set to this campaign</h3>
          <button className="btn small" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <div className="muted small"><span className="lvl-tag">Campaign</span> <b>{campaignName}</b>{campaignBudget != null ? ` · ₹${campaignBudget.toLocaleString("en-IN")}/day campaign budget` : ""}</div>
        {built ? (
          <Result built={built} onDone={onClose} onChanged={onChanged} />
        ) : (
          <>
            <div className="stepper">
              {["Ad set", "Ad"].map((l, i) => (
                <button key={l} className={step === i + 1 ? "on" : step > i + 1 ? "done" : ""} onClick={() => (i === 0 || ok1) && setStep(i + 1)}>
                  <span>{step > i + 1 ? "✓" : i + 1}</span>{l}
                </button>
              ))}
            </div>
            {step === 1 && (
              <>
                <AdsetEditor value={adset} onChange={setAdset} placeholder={`${campaignName} - ad set`} />
                {needBudget && (
                  <div className="grid-form" style={{ marginTop: 8 }}>
                    <label>Ad set daily budget (₹)<input type="number" min={100} value={budget} onChange={(e) => setBudget(e.target.value)} />
                      <small className="muted">This campaign has no campaign budget, so the ad set needs its own.</small></label>
                  </div>
                )}
                <p className="muted small">Optimised for <b>Leads (Instant form)</b>. The ad set and ad are created <b>paused</b>.</p>
              </>
            )}
            {step === 2 && (forms ? <CreativeEditor value={creative} onChange={setCreative} forms={forms} /> : !error && <div className="muted">Loading lead forms…</div>)}
            {error && <div className="error">{error}</div>}
            <div className="modal-btns">
              <button className="btn" onClick={step === 1 ? onClose : () => setStep(1)} disabled={busy}>{step === 1 ? "Cancel" : "← Back"}</button>
              {step === 1 && <button className="btn primary" disabled={!ok1} onClick={() => setStep(2)}>Next →</button>}
              {step === 2 && <button className="btn primary" disabled={busy || !ok1 || !ok2} onClick={submit}>{busy ? "Creating on Facebook…" : "Create ad set + ad (paused)"}</button>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- edit a campaign / ad set / ad ----------
const isoToIstLocal = (v?: string | null) => (v ? new Date(new Date(v).getTime() + 5.5 * 3600000).toISOString().slice(0, 16) : "");

function targetingToForm(t: any, name: string, start: string | null, end: string | null): AdsetForm {
  const geo = t?.geo_locations ?? {};
  const fs = Array.isArray(t?.flexible_spec) ? t.flexible_spec : [];
  return {
    name, start: isoToIstLocal(start), end: isoToIstLocal(end),
    age_min: Number(t?.age_min ?? 18), age_max: Number(t?.age_max ?? 65),
    gender: Array.isArray(t?.genders) && t.genders.length === 1 ? (t.genders[0] === 1 ? "male" : "female") : "all",
    advantage: t?.targeting_automation?.advantage_audience === 1,
    cities: [
      ...(geo.cities ?? []).map((c: any) => ({ key: String(c.key), name: c.name ?? c.key, type: "city", region: c.region, radius: Number(c.radius ?? 25) })),
      ...(geo.regions ?? []).map((r: any) => ({ key: String(r.key), name: r.name ?? r.key, type: "region" })),
    ],
    countries: geo.countries ?? [],
    interests: fs.flatMap((f: any) => (f.interests ?? []).map((i: any) => ({ id: String(i.id), name: i.name }))),
  };
}

export function EditModal({ level, id, onClose, onSaved }: { level: "campaign" | "adset" | "ad"; id: string; onClose: () => void; onSaved: (text: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("");
  const [adset, setAdset] = useState<AdsetForm | null>(null);
  const [startForm, setStartForm] = useState("");
  const [keepPins, setKeepPins] = useState(true);
  const [creative, setCreative] = useState<Creative | null>(null);
  const [startCreative, setStartCreative] = useState("");
  const [forms, setForms] = useState<Form[] | null>(null);

  useEffect(() => {
    builder<any>("edit_details", { level, id }).then((r) => {
      setD(r); setName(r.name ?? "");
      setBudget(r.daily_budget != null ? String(r.daily_budget) : "");
      if (level === "adset") { const f = targetingToForm(r.targeting, r.name, r.start_time, r.end_time); setAdset(f); setStartForm(JSON.stringify(f)); }
      if (level === "ad") {
        const c = r.creative ?? {};
        const cr: Creative = { ...emptyCreative(), name: r.name, format: c.format ?? "image", message: c.message ?? "", headline: c.headline ?? "", description: c.description ?? "",
          cta: c.cta ?? "SIGN_UP", form_id: c.form_id ?? "", image_hash: c.image_hash ?? "", image_url: c.thumbnail_url ?? "", video_id: c.video_id ?? "", thumbnail_url: c.thumbnail_url ?? "",
          cards: (c.cards ?? []).map((x: any) => ({ image_hash: x.image_hash, url: "", headline: x.headline ?? "", description: x.description ?? "" })) };
        setCreative(cr); setStartCreative(JSON.stringify({ ...cr, name: "" }));
        builder<Options>("options").then((o) => setForms(o.forms)).catch((e) => setError(e.message));
      }
    }).catch((e) => setError(e.message));
  }, [level, id]);

  const pins: any[] = d?.targeting?.geo_locations?.custom_locations ?? [];
  const creativeChanged = !!creative && JSON.stringify({ ...creative, name: "" }) !== startCreative;
  const targetingChanged = !!adset && (JSON.stringify({ ...adset, name: "", start: "", end: "" }) !== JSON.stringify({ ...JSON.parse(startForm || "{}"), name: "", start: "", end: "" }) || !keepPins);
  const creativeOk = !creative || (!!creative.form_id && (creative.format === "image" ? !!creative.image_hash : creative.format === "video" ? !!creative.video_id : creative.cards.filter((c) => c.image_hash).length >= 2));
  const geoOk = !adset || adset.cities.length + adset.countries.length > 0 || (keepPins && pins.length > 0);

  async function save() {
    setBusy(true); setError("");
    try {
      const body: Record<string, unknown> = { level, id, name: name.trim() };
      if ((level === "campaign" || level === "adset") && d?.daily_budget != null && budget) body.daily_budget = Number(budget);
      if (level === "adset" && adset) {
        const was = JSON.parse(startForm || "{}");
        if (adset.start !== was.start) body.start_time = localToIso(adset.start) ?? "";
        if (adset.end !== was.end) body.end_time = localToIso(adset.end) ?? "";
        if (targetingChanged) body.targeting = { ...adsetPayload(adset, name).targeting, keep_pins: keepPins };
      }
      if (level === "ad" && creative && creativeChanged) body.creative = creative;
      const r = await builder<{ unchanged?: boolean; changed?: string[] }>("edit", body);
      onSaved(r.unchanged ? "No changes to save." : `✏️ ${level === "adset" ? "Ad set" : level === "ad" ? "Ad" : "Campaign"} "${name}" updated (${(r.changed ?? []).join(", ").replace("daily_budget", "budget").replace("targeting", "audience")}).`);
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  const title = level === "campaign" ? "Campaign" : level === "adset" ? "Ad set" : "Ad";
  return (
    <div className="modal-bg" onClick={busy ? undefined : onClose}>
      <div className="modal card wide-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="camp-head">
          <h3>✏️ Edit {title.toLowerCase()}</h3>
          <button className="btn small" onClick={onClose} disabled={busy}>✕</button>
        </div>
        {!d && !error && <div className="muted">Loading from Facebook…</div>}
        {d && (
          <>
            {level !== "ad" && level !== "adset" && (
              <div className="grid-form">
                <label className="span2">Campaign name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
                {d.daily_budget != null
                  ? <label>Daily budget (₹)<input type="number" min={100} value={budget} onChange={(e) => setBudget(e.target.value)} /><small className="muted">Campaign budget shared by all its ad sets.</small></label>
                  : <div className="muted small span2">This campaign has no campaign budget — each ad set has its own budget.</div>}
              </div>
            )}
            {level === "adset" && adset && (
              <>
                <div className="muted small" style={{ marginBottom: 8 }}><span className="lvl-tag">Campaign</span> {d.campaign?.name}{d.optimization_goal ? ` · goal: ${String(d.optimization_goal).toLowerCase().replace(/_/g, " ")}` : ""}</div>
                <AdsetEditor value={{ ...adset, name }} onChange={(a) => { setName(a.name); setAdset(a); }} placeholder="Ad set name" />
                {pins.length > 0 && (
                  <div className="pin-box">
                    <div className="lbl">Pinned locations (from Ads Manager)</div>
                    {pins.map((p, i) => <div key={i} className="muted small">📍 {p.name ?? p.address_string ?? `${p.latitude}, ${p.longitude}`} +{p.radius} km</div>)}
                    <label className="check"><input type="checkbox" checked={keepPins} onChange={(e) => setKeepPins(e.target.checked)} /> Keep these pinned locations</label>
                  </div>
                )}
                <div className="grid-form" style={{ marginTop: 8 }}>
                  {d.daily_budget != null
                    ? <label>Ad set daily budget (₹)<input type="number" min={100} value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
                    : <div className="muted small span2">Budget is set on the campaign (campaign budget).</div>}
                </div>
                <p className="muted small">Other settings (languages, exclusions, placements) are kept as they are.</p>
              </>
            )}
            {level === "ad" && creative && (
              <>
                <div className="muted small" style={{ marginBottom: 8 }}><span className="lvl-tag">Campaign</span> {d.campaign?.name} &nbsp; <span className="lvl-tag">Ad set</span> {d.adset?.name}</div>
                <div className="grid-form"><label className="span2">Ad name<input value={name} onChange={(e) => setName(e.target.value)} /></label></div>
                {forms ? <CreativeEditor value={creative} onChange={setCreative} forms={forms} /> : <div className="muted">Loading lead forms…</div>}
                {creativeChanged && <p className="warn-text small"><b>Changing the image, text or form</b> makes Facebook review the ad again, and the ad's learning restarts. Changing only the name does not.</p>}
              </>
            )}
          </>
        )}
        {error && <div className="error">{error}</div>}
        <div className="modal-btns">
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy || !d || !name.trim() || !creativeOk || !geoOk || (budget !== "" && Number(budget) < 100)}>{busy ? "Saving on Facebook…" : "Save changes"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------- main ----------
export default function CreateAd({ stats, onChanged }: { stats: AdStats[]; onChanged: () => void }) {
  const [opts, setOpts] = useState<Options | null>(null);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"duplicate" | "create">("duplicate");
  const [built, setBuilt] = useState<Built | null>(null);

  useEffect(() => {
    builder<Options>("options").then(setOpts).catch((e) => setErr(e.message));
  }, []);

  if (err) return <section className="card"><div className="error">Facebook details load aagala: {err}</div></section>;
  if (!opts) return <section className="card muted">Lead forms, page details load aagudhu…</section>;

  return (
    <>
      {opts.token === "page" && <TokenNotice />}
      <div className="create-split">
        <div className="create-left">
          <section className="card">
            <div className="row-between">
              <div>
                <h3 style={{ margin: 0 }}>Create a lead ad</h3>
              </div>
              <div className="seg">
                <button className={mode === "duplicate" ? "on" : ""} onClick={() => { setMode("duplicate"); setBuilt(null); }}>⧉ Duplicate best ad</button>
                <button className={mode === "create" ? "on" : ""} onClick={() => { setMode("create"); setBuilt(null); }}>＋ Create from scratch</button>
              </div>
            </div>
          </section>

          {built ? (
            <Result built={built} onDone={() => { setBuilt(null); onChanged(); }} onChanged={onChanged} />
          ) : mode === "duplicate" ? (
            <Duplicate stats={stats} forms={opts.forms} onBuilt={(b) => { setBuilt(b); onChanged(); }} />
          ) : (
            <Wizard forms={opts.forms} onBuilt={(b) => { setBuilt(b); onChanged(); }} />
          )}
        </div>
        <div className="create-right">
          <CampaignManager />
        </div>
      </div>
      <div style={{ marginTop: 16 }}><BuildHistory /></div>
    </>
  );
}

function TokenNotice() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card notice">
      <b>⚠️ Pudhu ad create panna Facebook System User token venum.</b>
      <div className="small">Ippo irukura Page token-la data paakalaam, pause/resume pannalaam. Aana pudhu creative / ad create panna Facebook permission tharala.</div>
      <button className="btn" onClick={() => setOpen((v) => !v)} style={{ marginTop: 8 }}>{open ? "Steps-a maraikka" : "Token eppadi create panradhu"}</button>
      {open && (
        <ol className="how" style={{ marginTop: 8 }}>
          <li>business.facebook.com → <b>Business settings</b> → Users → <b>System users</b> → <b>Add</b> (role: Admin).</li>
          <li>Andha system user → <b>Assign assets</b>: Ad account <b>{ACCOUNT}</b> (Manage campaigns), Page <b>Mary Ann</b> (Create ads / full control), App <b>MaryAnn</b>.</li>
          <li><b>Generate new token</b> → App: MaryAnn → Expiry: <b>Never</b> → Permissions: ads_management, ads_read, business_management, pages_manage_ads, pages_read_engagement, pages_show_list, leads_retrieval.</li>
          <li>Token-a copy panni Supabase → telecaller project → Edge Functions → <b>Secrets</b> → Add: name <code>FB_ADS_ACCESS_TOKEN</code>, value = token. (Chat-la podaadheenga.)</li>
          <li>Indha page-a refresh pannunga. Indha message pogum.</li>
        </ol>
      )}
    </section>
  );
}

// ---------- duplicate ----------
function Duplicate({ stats, forms, onBuilt }: { stats: AdStats[]; forms: Form[]; onBuilt: (b: Built) => void }) {
  const ranked = useMemo(() => [...stats].filter((s) => s.leads > 0).sort((a, b) => cpl(a)! - cpl(b)!), [stats]);
  const others = useMemo(() => stats.filter((s) => s.leads === 0), [stats]);
  const [adId, setAdId] = useState(ranked[0]?.ad_id ?? "");
  const [details, setDetails] = useState<any>(null);
  const [level, setLevel] = useState<"adset" | "ad">("adset");
  const [adName, setAdName] = useState("");
  const [adsetName, setAdsetName] = useState("");
  const [budget, setBudget] = useState("200");
  const [campaignName, setCampaignName] = useState("");
  const [changeCreative, setChangeCreative] = useState(false);
  const [creative, setCreative] = useState<Creative>(emptyCreative());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!adId) return;
    setDetails(null);
    builder("ad_details", { ad_id: adId }).then((d) => {
      setDetails(d);
      setAdName(`${d.name} - Copy`);
      setAdsetName(`${d.adset?.name ?? "Ad set"} - Copy`);
      setCampaignName(`${d.campaign?.name ?? "Campaign"} - Copy`);
      const c = d.creative ?? {};
      setCreative({ ...emptyCreative(), name: `${d.name} - Copy`, format: c.format ?? "image", message: c.message ?? "", headline: c.headline ?? "", description: c.description ?? "",
        cta: c.cta ?? "SIGN_UP", form_id: c.form_id ?? "", image_hash: c.image_hash ?? "", image_url: c.thumbnail_url ?? "", video_id: c.video_id ?? "", thumbnail_url: c.thumbnail_url ?? "",
        cards: (c.cards ?? []).map((x: any) => ({ image_hash: x.image_hash, url: "", headline: x.headline ?? "", description: x.description ?? "" })) });
    }).catch((e) => setError(e.message));
  }, [adId]);

  const ad = stats.find((s) => s.ad_id === adId);

  async function submit() {
    setBusy(true); setError("");
    try {
      const r = await builder<Built>("duplicate", {
        ad_id: adId, level, ad_name: adName,
        adset_name: level === "adset" ? adsetName : undefined,
        campaign_name: level === "adset" ? campaignName : undefined,
        daily_budget: level === "adset" ? Number(budget) : undefined,
        creative: changeCreative ? creative : undefined,
      });
      onBuilt(r);
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  return (
    <section className="card builder">
      <h3>1. Endha ad-a copy pannanum?</h3>
      <select value={adId} onChange={(e) => setAdId(e.target.value)} className="wide">
        <optgroup label="Leads vandha ads (kammi CPL mudhalla)">
          {ranked.map((s) => <option key={s.ad_id} value={s.ad_id}>{s.name} — {money(cpl(s))} CPL · {s.leads} leads · {s.campaign}</option>)}
        </optgroup>
        {others.length > 0 && <optgroup label="Matha ads">{others.map((s) => <option key={s.ad_id} value={s.ad_id}>{s.name} — {s.campaign}</option>)}</optgroup>}
      </select>
      {ad && <div className="muted small" style={{ marginTop: 6 }}>Indha dates la: {money(ad.spend)} spend · {count(ad.leads)} leads · CPL {money(cpl(ad))} · CTR {pct(ctr(ad))}</div>}

      {details && (
        <div className="dup-detail">
          {details.creative?.thumbnail_url && <img src={details.creative.thumbnail_url} alt="" referrerPolicy="no-referrer" />}
          <div>
            <div><b>{details.creative?.headline || details.name}</b></div>
            <div className="muted small clamp3">{details.creative?.message}</div>
            <div className="muted small">Campaign: {details.campaign?.name} · Ad set: {details.adset?.name}</div>
          </div>
        </div>
      )}

      <h3 style={{ marginTop: 18 }}>2. Eppadi copy pannanum?</h3>
      <div className="radio-row">
        <label className={"radio-card" + (level === "adset" ? " on" : "")}>
          <input type="radio" checked={level === "adset"} onChange={() => setLevel("adset")} />
          <b>New campaign + ad set + ad</b><span>Adhe audience + adhe ad, thaniya campaign-la thaniya budget-oda. Pudhu location / audience test panna.</span>
        </label>
        <label className={"radio-card" + (level === "ad" ? " on" : "")}>
          <input type="radio" checked={level === "ad"} onChange={() => setLevel("ad")} />
          <b>Ad only</b><span>Adhe ad set-la innoru ad. Pudhu image / text test panna.</span>
        </label>
      </div>
      <div className="grid-form">
        <label>Ad name<input value={adName} onChange={(e) => setAdName(e.target.value)} /></label>
        {level === "adset" && <label>Ad set name<input value={adsetName} onChange={(e) => setAdsetName(e.target.value)} /><AiNames level="adset" onPick={setAdsetName} /></label>}
        {level === "adset" && <label>Campaign name<input value={campaignName} onChange={(e) => setCampaignName(e.target.value)} /><AiNames level="campaign" onPick={setCampaignName} /></label>}
        {level === "adset" && <label>Daily budget (₹)<input type="number" min={100} value={budget} onChange={(e) => setBudget(e.target.value)} /></label>}
      </div>

      <label className="check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={changeCreative} onChange={(e) => setChangeCreative(e.target.checked)} /> Pudhu image / video / text podanum
      </label>
      {changeCreative && <CreativeEditor value={creative} onChange={setCreative} forms={forms} />}

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      <div className="modal-btns" style={{ marginTop: 16 }}>
        <button className="btn primary" disabled={busy || !adId || (level === "adset" && Number(budget) < 100)} onClick={() => setConfirmOpen(true)}>{busy ? "Copying on Facebook…" : "⧉ Create copy (paused)"}</button>
      </div>
      {confirmOpen && (
        <div className="modal-bg" onClick={busy ? undefined : () => setConfirmOpen(false)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
            <h3>⧉ Create this copy?</h3>
            <div className="confirm-list">
              <div><span className="muted">Copy of</span><b>{details?.name ?? ranked.find((r) => r.ad_id === adId)?.name ?? adId}</b></div>
              {level === "adset" ? (
                <>
                  <div><span className="muted">New campaign</span><b>{campaignName || "—"}</b></div>
                  <div><span className="muted">New ad set</span><b>{adsetName || "—"}</b></div>
                  <div><span className="muted">Daily budget</span><b>₹{Number(budget).toLocaleString("en-IN")}</b></div>
                </>
              ) : (
                <div><span className="muted">Goes into</span><b>the same ad set ({details?.adset?.name ?? "—"})</b></div>
              )}
              <div><span className="muted">New ad</span><b>{adName || "—"}</b></div>
              <div><span className="muted">Creative</span><b>{changeCreative ? "New image / text you entered" : "Same image and text"}</b></div>
            </div>
            <p className="muted small">Everything is created <b>paused</b> — nothing is spent until you press Publish on the next screen.</p>
            <div className="modal-btns">
              <button className="btn" onClick={() => setConfirmOpen(false)} disabled={busy}>Cancel</button>
              <button className="btn primary" onClick={async () => { await submit(); setConfirmOpen(false); }} disabled={busy}>{busy ? "Creating…" : "Yes, create (paused)"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------- create wizard ----------
function Wizard({ forms, onBuilt }: { forms: Form[]; onBuilt: (b: Built) => void }) {
  const [step, setStep] = useState(1);
  const [campaign, setCampaign] = useState({ name: "", daily_budget: "500", housing: false });
  const [adset, setAdset] = useState<AdsetForm>(emptyAdset());
  const [creative, setCreative] = useState<Creative>(emptyCreative());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const step1ok = campaign.name.trim() && Number(campaign.daily_budget) >= 100;
  const step2ok = adsetOk(adset);
  const step3ok = !!creative.form_id && (creative.format === "image" ? !!creative.image_hash : creative.format === "video" ? !!creative.video_id && !!creative.thumbnail_url : creative.cards.filter((c) => c.image_hash).length >= 2);

  async function submit() {
    setBusy(true); setError("");
    try {
      const r = await builder<Built>("create", {
        campaign: { name: campaign.name, daily_budget: Number(campaign.daily_budget), housing: campaign.housing, special_countries: cleanCountries(adset).length ? cleanCountries(adset) : ["IN"] },
        adset: adsetPayload(adset, `${campaign.name} - ad set`),
        ad: { ...creative, name: creative.name || `${campaign.name} - ad` },
      });
      onBuilt(r);
    } catch (e: any) { setError(e.message); }
    setBusy(false);
  }

  return (
    <section className="card builder">
      <div className="stepper">
        {["Campaign", "Ad set", "Ad", "Review"].map((l, i) => (
          <button key={l} className={step === i + 1 ? "on" : step > i + 1 ? "done" : ""} onClick={() => setStep(i + 1)}>
            <span>{step > i + 1 ? "✓" : i + 1}</span>{l}
          </button>
        ))}
      </div>

      {step === 1 && (
        <div className="grid-form">
          <label>Campaign name<input value={campaign.name} placeholder="eg. Velavan Nagar - Dec 2026" onChange={(e) => setCampaign({ ...campaign, name: e.target.value })} />
            <AiNames level="campaign" onPick={(n) => setCampaign({ ...campaign, name: n })} /></label>
          <label>Daily budget (₹)<input type="number" min={100} value={campaign.daily_budget} onChange={(e) => setCampaign({ ...campaign, daily_budget: e.target.value })} />
            <small className="muted">Campaign budget (CBO) — unga matha campaigns maadhiri-ye. Naal-ku ivlo varai spend aagum.</small></label>
          <label className="check span2">
            <input type="checkbox" checked={campaign.housing} onChange={(e) => setCampaign({ ...campaign, housing: e.target.checked })} />
            <span>Housing special ad category <small className="muted">— needed only when targeting the US, Canada or Europe; not for India / Gulf</small></span>
          </label>
          <div className="span2 muted small">Objective: <b>Leads (Instant form)</b> · Status: <b>Paused</b></div>
        </div>
      )}

      {step === 2 && <AdsetEditor value={adset} onChange={setAdset} placeholder={campaign.name ? `${campaign.name} - ad set` : "eg. Madurai 25 km, 25-60"} />}

      {step === 3 && <CreativeEditor value={creative} onChange={setCreative} forms={forms} />}

      {step === 4 && (
        <div className="review">
          <div><span>Campaign</span><b>{campaign.name || "—"}</b> · {money(Number(campaign.daily_budget))}/day · Leads{campaign.housing ? " · Housing" : ""}</div>
          <div><span>Ad set</span><b>{adset.name || `${campaign.name} - ad set`}</b></div>
          <div><span>Locations</span>{[...adset.cities.map((g) => g.type === "city" ? `${g.name} +${g.radius ?? 25} km` : g.name), ...cleanCountries(adset)].join(", ") || "—"}</div>
          <div><span>Audience</span>Age {adset.age_min}–{adset.age_max} · {adset.gender === "all" ? "All genders" : adset.gender === "male" ? "Men" : "Women"}{adset.interests.length ? ` · ${adset.interests.map((i) => i.name).join(", ")}` : ""}{adset.advantage ? " · Advantage+" : ""}</div>
          <div><span>Schedule</span>{adset.start ? adset.start.replace("T", " ") : "Now"}{adset.end ? ` → ${adset.end.replace("T", " ")}` : " → ongoing"}</div>
          <div><span>Ad</span><b>{creative.name || `${campaign.name} - ad`}</b> · {creative.format} · {CTA_LABELS[creative.cta]}</div>
          <div><span>Lead form</span>{forms.find((f) => f.id === creative.form_id)?.name ?? "—"}</div>
          <div><span>Headline</span>{creative.headline || "—"}</div>
          <div className="span2"><span>Primary text</span><div className="clamp3">{creative.message || "—"}</div></div>
          {!step1ok && <div className="error">Step 1: campaign name, ₹100+ budget venum.</div>}
          {!step2ok && <div className="error">Step 2: kammiyaa oru location venum.</div>}
          {!step3ok && <div className="error">Step 3: lead form-um {creative.format === "carousel" ? "2+ images" : creative.format === "video" ? "video (processing mudinjirukanum)" : "image"}-um venum.</div>}
        </div>
      )}

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      <div className="modal-btns" style={{ marginTop: 16 }}>
        {step > 1 && <button className="btn" onClick={() => setStep(step - 1)}>← Back</button>}
        {step < 4 && <button className="btn primary" disabled={(step === 1 && !step1ok) || (step === 2 && !step2ok) || (step === 3 && !step3ok)} onClick={() => setStep(step + 1)}>Next →</button>}
        {step === 4 && <button className="btn primary" disabled={busy || !step1ok || !step2ok || !step3ok} onClick={submit}>{busy ? "Facebook la create panrom…" : "＋ Create (paused)"}</button>}
      </div>
    </section>
  );
}

// ---------- ad set editor (used by the wizard and by "Add ad set") ----------
type AdsetForm = { name: string; start: string; end: string; age_min: number; age_max: number; gender: string; advantage: boolean; cities: Geo[]; countries: string[]; interests: Interest[] };
const emptyAdset = (): AdsetForm => ({ name: "", start: istNowLocal(), end: "", age_min: 25, age_max: 60, gender: "all", advantage: false, cities: [], countries: [], interests: [] });
const adsetOk = (a: AdsetForm) => a.cities.length + a.countries.length > 0 && a.age_min <= a.age_max;
// Facebook refuses a whole country together with a city / region inside it (code 1487756),
// so a country is left out when a chosen place is already in it.
const placeCountries = (a: AdsetForm) => new Set(a.cities.map((g) => (g.country_code ?? "").toUpperCase()).filter(Boolean));
const cleanCountries = (a: AdsetForm) => { const inside = placeCountries(a); return a.countries.filter((c) => !inside.has(c.toUpperCase())); };
const adsetPayload = (a: AdsetForm, fallbackName: string) => ({
  name: a.name || fallbackName, start_time: localToIso(a.start), end_time: localToIso(a.end),
  targeting: { cities: a.cities.filter((g) => g.type === "city").map((g) => ({ key: g.key, radius: g.radius ?? 25 })), regions: a.cities.filter((g) => g.type === "region").map((g) => ({ key: g.key })),
    countries: cleanCountries(a), age_min: a.age_min, age_max: a.age_max, gender: a.gender, advantage_audience: a.advantage, interests: a.interests.map((i) => ({ id: i.id, name: i.name })) },
});

function AdsetEditor({ value, onChange, placeholder }: { value: AdsetForm; onChange: (a: AdsetForm) => void; placeholder: string }) {
  const set = (p: Partial<AdsetForm>) => onChange({ ...value, ...p });
  return (
        <div className="grid-form">
          <label className="span2">Ad set name<input value={value.name} placeholder={placeholder} onChange={(e) => set({ name: e.target.value })} />
            <AiNames level="adset" onPick={(n) => set({ name: n })}
              context={[value.cities.map((g) => `${g.name}${g.type === "city" ? ` +${g.radius ?? 25} km` : ""}`).join(", "), value.countries.join(", "), `age ${value.age_min}-${value.age_max}`, value.gender !== "all" ? value.gender : "", value.interests.map((i) => i.name).join(", ")].filter(Boolean).join("; ")} /></label>
          <div className="span2">
            <div className="lbl">Locations</div>
            <GeoPicker value={value.cities} onChange={(cities) => set({ cities })} />
            <div className="chips" style={{ marginTop: 8 }}>
              <span className="muted small">Full country:</span>
              {GULF.map(([code, name]) => (
                <button key={code} className={"chip" + (value.countries.includes(code) ? " on" : "")}
                  onClick={() => set({ countries: value.countries.includes(code) ? value.countries.filter((c) => c !== code) : [...value.countries, code] })}>{name}</button>
              ))}
            </div>
            <small className="muted">NRI buyers-ku UAE / Saudi / Qatar maadhiri countries select pannunga.</small>
            {value.countries.some((c) => placeCountries(value).has(c.toUpperCase())) && (
              <small className="warn-text">Whole {value.countries.filter((c) => placeCountries(value).has(c.toUpperCase())).join(", ")} will be left out, because a city you chose is already inside it (Facebook does not allow both). Remove the city if you want the whole country.</small>
            )}
          </div>
          <label>Age from<input type="number" min={18} max={65} value={value.age_min} onChange={(e) => set({ age_min: Number(e.target.value) })} /></label>
          <label>Age to<input type="number" min={18} max={65} value={value.age_max} onChange={(e) => set({ age_max: Number(e.target.value) })} /></label>
          <label>Gender<select value={value.gender} onChange={(e) => set({ gender: e.target.value })}><option value="all">All</option><option value="male">Men</option><option value="female">Women</option></select></label>
          <label className="check" style={{ alignSelf: "end" }}>
            <input type="checkbox" checked={value.advantage} onChange={(e) => set({ advantage: e.target.checked })} />
            <span>Advantage+ audience <small className="muted">(Facebook audience-a expand pannum)</small></span>
          </label>
          <div className="span2">
            <div className="lbl">Interests (optional)</div>
            <InterestPicker value={value.interests} onChange={(interests) => set({ interests })} />
          </div>
          <label>Start (IST)<input type="datetime-local" value={value.start} onChange={(e) => set({ start: e.target.value })} /></label>
          <label>End (optional)<input type="datetime-local" value={value.end} onChange={(e) => set({ end: e.target.value })} /></label>
          <div className="span2 muted small">Placements: Advantage+ (Facebook, Instagram, Messenger — Facebook thaanaa choose pannum).</div>
        </div>
  );
}

// ---------- creative editor ----------
// ---------- AI name suggestions ----------
function AiNames({ level, context, onPick }: { level: "campaign" | "adset"; context?: string; onPick: (n: string) => void }) {
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState(() => { try { return JSON.parse(localStorage.getItem("fb-metrics-ai-input") || "{}").project ?? ""; } catch { return ""; } });
  const [names, setNames] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() {
    setBusy(true); setError("");
    try {
      const prev = JSON.parse(localStorage.getItem("fb-metrics-ai-input") || "{}");
      localStorage.setItem("fb-metrics-ai-input", JSON.stringify({ angle: "mix", ...prev, project }));
    } catch { /* ignore */ }
    const { data, error } = await supabase.functions.invoke("fb-ai-copy", { body: { action: "names", level, project, context } });
    let msg = error?.message ?? "";
    if (error) { try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ } }
    setBusy(false);
    if (error) return setError(msg);
    setNames(data?.names ?? []);
  }
  if (!open) return <button type="button" className="linkish ai-name-btn" onClick={() => setOpen(true)}>✨ Suggest name</button>;
  return (
    <div className="ai-names">
      <div className="ai-names-row">
        <input value={project} placeholder="Project / location, eg. Poonjuthi Melur farm land" onChange={(e) => setProject(e.target.value)} />
        <button type="button" className="btn small primary" disabled={busy || !project.trim()} onClick={go}>{busy ? "…" : names.length ? "↻" : "Suggest"}</button>
        <button type="button" className="btn small" onClick={() => setOpen(false)}>✕</button>
      </div>
      {error && <div className="error small">{error}</div>}
      {!!names.length && <div className="ai-name-chips">{names.map((n) => <button type="button" key={n} className="chip" onClick={() => { onPick(n); setOpen(false); }}>{n}</button>)}</div>}
    </div>
  );
}

// ---------- AI copy (Gemini via fb-ai-copy) ----------
type AiVariant = { angle: string; primary_text: string; headline: string; description: string; warning?: string };
function AiCopyPanel({ onUse }: { onUse: (v: AiVariant) => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(() => {
    try { return JSON.parse(localStorage.getItem("fb-metrics-ai-input") || "") as Record<string, string>; } catch { return { project: "", price: "", points: "", angle: "mix", notes: "" }; }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [out, setOut] = useState<{ variants: AiVariant[]; examples: number } | null>(null);
  const set = (k: string, v: string) => setF((x) => { const n = { ...x, [k]: v }; try { localStorage.setItem("fb-metrics-ai-input", JSON.stringify(n)); } catch { /* ignore */ } return n; });

  async function generate() {
    setBusy(true); setError("");
    const { data, error } = await supabase.functions.invoke("fb-ai-copy", { body: f });
    let msg = error?.message ?? "";
    if (error) { try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ } }
    setBusy(false);
    if (error) return setError(msg);
    setOut(data);
  }

  if (!open) return <button type="button" className="btn small ai-btn span2" onClick={() => setOpen(true)}>✨ Write the text with AI</button>;
  return (
    <div className="ai-panel span2">
      <div className="camp-head">
        <b>✨ AI ad text</b>
        <button type="button" className="btn small" onClick={() => setOpen(false)}>✕</button>
      </div>
      <div className="grid-form">
        <label className="span2">Project / location *<input value={f.project ?? ""} placeholder="eg. Poonjuthi, Melur – 25 cent farmland with farmhouse" onChange={(e) => set("project", e.target.value)} /></label>
        <label>Price / offer<input value={f.price ?? ""} placeholder="eg. 1 cent ₹60,000 · total ₹15 lakh" onChange={(e) => set("price", e.target.value)} /></label>
        <label>Angle
          <select value={f.angle ?? "mix"} onChange={(e) => set("angle", e.target.value)}>
            <option value="mix">Mix (price · lifestyle · NRI)</option>
            <option value="price">Price / value</option>
            <option value="lifestyle">Lifestyle / family</option>
            <option value="nri">NRI (abroad)</option>
            <option value="investment">Investment</option>
          </select>
        </label>
        <label className="span2">Key points (only true facts)<textarea rows={3} value={f.points ?? ""} placeholder={"eg. Farmhouse ready, coconut trees, 12 ft road, DTCP approved"} onChange={(e) => set("points", e.target.value)} /></label>
        <label className="span2">Extra notes (optional)<input value={f.notes ?? ""} placeholder="eg. site visit this Sunday, EMI available" onChange={(e) => set("notes", e.target.value)} /></label>
      </div>
      <p className="muted small">The AI uses only these facts, in the style of your lowest-CPL ads. Always read it before publishing.</p>
      {error && <div className="error">{error}</div>}
      <div className="modal-btns" style={{ marginTop: 6 }}>
        <button type="button" className="btn primary" disabled={busy || !(f.project ?? "").trim()} onClick={generate}>{busy ? "Writing… (10–20 s)" : out ? "↻ Write 3 new versions" : "Write 3 versions"}</button>
      </div>
      {out && (
        <div className="ai-variants">
          {out.variants.map((v, i) => (
            <div key={i} className="ai-variant">
              <div className="row-between"><span className="lvl-tag">{v.angle || `Version ${i + 1}`}</span>
                <button type="button" className="btn small primary" onClick={() => onUse(v)}>Use this</button></div>
              {v.warning && <div className="warn-text small">⚠ {v.warning}</div>}
              <div className="ai-text">{v.primary_text}</div>
              <div className="small"><b>Headline:</b> {v.headline}</div>
              <div className="small muted"><b>Description:</b> {v.description}</div>
            </div>
          ))}
          <div className="muted small">Style learnt from {out.examples} of your best ads.</div>
        </div>
      )}
    </div>
  );
}

function CreativeEditor({ value, onChange, forms }: { value: Creative; onChange: (c: Creative) => void; forms: Form[] }) {
  const set = (p: Partial<Creative>) => onChange({ ...value, ...p });
  const [uploading, setUploading] = useState("");
  const [upErr, setUpErr] = useState("");
  const poll = useRef<number | null>(null);
  useEffect(() => () => { if (poll.current) clearInterval(poll.current); }, []);

  async function uploadImage(file: File) {
    setUpErr(""); setUploading("Image upload aagudhu…");
    try {
      const r = await builder<{ hash: string; url: string }>("upload_image", { name: file.name, base64: await toBase64(file) });
      return { hash: r.hash, url: r.url || URL.createObjectURL(file) };
    } catch (e: any) { setUpErr(e.message); return null; }
    finally { setUploading(""); }
  }

  async function uploadVideo(file: File) {
    setUpErr(""); setUploading("Video upload aagudhu… (periya file-na konjam neram aagum)");
    try {
      const u = await builder<{ path: string; token: string }>("video_upload_url", { name: file.name });
      const { error } = await supabase.storage.from("fb-ad-media").uploadToSignedUrl(u.path, u.token, file, { contentType: file.type || "video/mp4" });
      if (error) throw new Error(error.message);
      setUploading("Facebook-ku anuppurom…");
      const v = await builder<{ video_id: string }>("register_video", { path: u.path, name: file.name });
      onChange({ ...value, video_id: v.video_id, thumbnail_url: "" });
      setUploading("Facebook video process panudhu…");
      if (poll.current) clearInterval(poll.current);
      poll.current = window.setInterval(async () => {
        const s = await builder<{ status: string; thumbnail: string | null; progress: number | null }>("video_status", { video_id: v.video_id }).catch(() => null);
        if (!s) return;
        if (s.status === "ready" && s.thumbnail) {
          clearInterval(poll.current!); poll.current = null; setUploading("");
          onChange({ ...value, video_id: v.video_id, thumbnail_url: s.thumbnail });
        } else if (s.status === "error") {
          clearInterval(poll.current!); poll.current = null; setUploading(""); setUpErr("Facebook video process panna mudiyala. Vera format (MP4) try pannunga.");
        } else setUploading(`Facebook video process panudhu… ${s.progress != null ? s.progress + "%" : ""}`);
      }, 5000);
    } catch (e: any) { setUpErr(e.message); setUploading(""); }
  }

  return (
    <div className="grid-form">
      <label className="span2">Ad name<input value={value.name} placeholder="eg. Velavan Nagar - 299 offer - image" onChange={(e) => set({ name: e.target.value })} /></label>
      <div className="span2">
        <div className="lbl">Format</div>
        <div className="seg">
          {(["image", "video", "carousel"] as const).map((f) => <button key={f} className={value.format === f ? "on" : ""} onClick={() => set({ format: f })}>{f === "image" ? "🖼 Image" : f === "video" ? "🎬 Video" : "🎞 Carousel"}</button>)}
        </div>
      </div>

      <div className="span2 media">
        {value.format === "image" && (
          <>
            {value.image_url ? <img src={value.image_url} alt="" className="media-prev" referrerPolicy="no-referrer" /> : value.image_hash ? <div className="media-prev ph">Existing image</div> : null}
            <label className="btn upload">{value.image_hash ? "Change image" : "Upload image"}<input type="file" accept="image/*" hidden onChange={async (e) => {
              const f = e.target.files?.[0]; if (!f) return; const r = await uploadImage(f); if (r) set({ image_hash: r.hash, image_url: r.url }); }} /></label>
            <AiImagePanel
              upload={(base64, name) => builder<{ hash: string; url: string | null }>("upload_image", { name, base64 })}
              onUse={(hash, url) => set({ image_hash: hash, image_url: url })}
              hint={(() => { try { return JSON.parse(localStorage.getItem("fb-metrics-ai-input") || "{}"); } catch { return {}; } })()} />
            <small className="muted">1080×1080 (square) or 1080×1350. JPG / PNG.</small>
          </>
        )}
        {value.format === "video" && (
          <>
            {value.thumbnail_url ? <img src={value.thumbnail_url} alt="" className="media-prev" referrerPolicy="no-referrer" /> : value.video_id ? <div className="media-prev ph">Processing…</div> : null}
            <label className="btn upload">{value.video_id ? "Change video" : "Upload video"}<input type="file" accept="video/mp4,video/quicktime,video/webm" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadVideo(f); }} /></label>
            <small className="muted">MP4, 9:16 or 4:5, 15–60 sec best. Route videos-um podalaam.</small>
          </>
        )}
        {value.format === "carousel" && (
          <div className="cards">
            {value.cards.map((c, i) => (
              <div key={i} className="card-item">
                {c.url ? <img src={c.url} alt="" referrerPolicy="no-referrer" /> : <div className="ph">Image {i + 1}</div>}
                <input placeholder="Card headline" value={c.headline} onChange={(e) => set({ cards: value.cards.map((x, j) => j === i ? { ...x, headline: e.target.value } : x) })} />
                <input placeholder="Card description" value={c.description} onChange={(e) => set({ cards: value.cards.map((x, j) => j === i ? { ...x, description: e.target.value } : x) })} />
                <button className="btn ghost small-btn" onClick={() => set({ cards: value.cards.filter((_, j) => j !== i) })}>Remove</button>
              </div>
            ))}
            {value.cards.length < 10 && (
              <label className="card-item add">＋ Add image<input type="file" accept="image/*" hidden multiple onChange={async (e) => {
                const files = Array.from(e.target.files ?? []).slice(0, 10 - value.cards.length); const add: Card[] = [];
                for (const f of files) { const r = await uploadImage(f); if (r) add.push({ image_hash: r.hash, url: r.url, headline: "", description: "" }); }
                set({ cards: [...value.cards, ...add] }); }} /></label>
            )}
            <small className="muted span2">2–10 images. Plot photos, layout, location map, amenities.</small>
          </div>
        )}
        {uploading && <div className="muted small">⏳ {uploading}</div>}
        {upErr && <div className="error">{upErr}</div>}
      </div>

      <AiCopyPanel onUse={(v) => set({ message: v.primary_text, headline: v.headline.slice(0, 120), description: v.description.slice(0, 200) })} />
      <label className="span2">Primary text<textarea rows={6} value={value.message} placeholder="🏡 மதுரையில் ... &#10;📞 88382 86576 & 96762 22700" onChange={(e) => set({ message: e.target.value })} />
        <small className="muted">{value.message.length} / 2200. Mudhal 125 letters dhaan "See more"-ku munnaadi theriyum.</small></label>
      <label>Headline<input value={value.headline} maxLength={120} placeholder="eg. 1 cent ₹2 lakh only" onChange={(e) => set({ headline: e.target.value })} /></label>
      <label>Description (optional)<input value={value.description} maxLength={200} onChange={(e) => set({ description: e.target.value })} /></label>
      <label>Call to action<select value={value.cta} onChange={(e) => set({ cta: e.target.value })}>{Object.entries(CTA_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label>Lead form<select value={value.form_id} onChange={(e) => set({ form_id: e.target.value })}>
        <option value="">— Select a form —</option>
        {forms.map((f) => <option key={f.id} value={f.id}>{f.name}{f.leads_count != null ? ` (${f.leads_count} leads)` : ""}</option>)}
      </select><small className="muted">Pudhu form Ads Manager / Meta Business Suite-la create pannunga, inga thaanaa varum. CRM mapping-um check pannunga.</small></label>
    </div>
  );
}

// ---------- pickers ----------
function useSearch<T>(action: string) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<T[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => builder<{ results: T[] }>(action, { q }).then((r) => setResults(r.results)).catch(() => setResults([])), 350);
    return () => clearTimeout(t);
  }, [q, action]);
  return { q, setQ, results };
}

function GeoPicker({ value, onChange }: { value: Geo[]; onChange: (v: Geo[]) => void }) {
  const { q, setQ, results } = useSearch<Geo>("geo_search");
  return (
    <div className="picker">
      <div className="chips">
        {value.map((g) => (
          <span key={g.key} className="chip on">
            📍 {g.name}{g.region ? `, ${g.region}` : ""}
            {g.type === "city" && (
              <select value={g.radius ?? 25} onChange={(e) => onChange(value.map((x) => x.key === g.key ? { ...x, radius: Number(e.target.value) } : x))}>
                {[17, 20, 25, 30, 40, 50, 80].map((r) => <option key={r} value={r}>+{r} km</option>)}
              </select>
            )}
            <button onClick={() => onChange(value.filter((x) => x.key !== g.key))}>×</button>
          </span>
        ))}
      </div>
      <input placeholder="City / district / state search (eg. Madurai, Melur, Tamil Nadu)" value={q} onChange={(e) => setQ(e.target.value)} />
      {results.length > 0 && (
        <div className="dropdown">
          {results.filter((r) => r.type === "city" || r.type === "region").map((r) => (
            <button key={r.key} onClick={() => { if (!value.some((v) => v.key === r.key)) onChange([...value, { ...r, radius: 25 }]); setQ(""); }}>
              {r.name}<span className="muted small"> · {r.type} · {[r.region, r.country_name].filter(Boolean).join(", ")}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function InterestPicker({ value, onChange }: { value: Interest[]; onChange: (v: Interest[]) => void }) {
  const { q, setQ, results } = useSearch<Interest>("interest_search");
  return (
    <div className="picker">
      <div className="chips">{value.map((i) => <span key={i.id} className="chip on">{i.name}<button onClick={() => onChange(value.filter((x) => x.id !== i.id))}>×</button></span>)}</div>
      <input placeholder="eg. Real estate, Investment, Agriculture, Home loan" value={q} onChange={(e) => setQ(e.target.value)} />
      {results.length > 0 && (
        <div className="dropdown">
          {results.map((r) => (
            <button key={r.id} onClick={() => { if (!value.some((v) => v.id === r.id)) onChange([...value, r]); setQ(""); }}>
              {r.name}<span className="muted small"> · {r.path}{r.audience ? ` · ${(r.audience / 1e6).toFixed(1)}M people` : ""}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- result: preview + publish ----------
function Result({ built, onDone, onChanged }: { built: Built; onDone: () => void; onChanged: () => void }) {
  const [format, setFormat] = useState("MOBILE_FEED_STANDARD");
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState("");

  useEffect(() => {
    if (!built.ad_id) return;
    setHtml(null);
    builder<{ html: string | null }>("preview", { ad_id: built.ad_id, format }).then((r) => setHtml(r.html)).catch((e) => setErr(e.message));
  }, [built.ad_id, format]);

  async function publish() {
    setBusy(true); setErr("");
    try {
      const r = await runAdAction(built.ad_id, "resume", true);
      setLive(r.effective_status);
      setConfirm(false);
      onChanged();
    } catch (e: any) { setErr(e.message); }
    setBusy(false);
  }

  // Facebook returns an <iframe> tag; only its src is used.
  const src = html?.match(/src="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");

  return (
    <section className="card builder">
      <div className="result-bar">
        <button className="btn small" onClick={onDone}>← Back</button>
        <div className="result-actions">
          {live ? (
            <button className="btn" onClick={onDone}>Done</button>
          ) : (
            <>
              <button className="btn primary" onClick={() => setConfirm(true)}>🚀 Publish (go live)</button>
              <button className="btn" onClick={onDone}>Keep it paused & go back</button>
            </>
          )}
        </div>
      </div>
      <div className="row-between">
        <h3 style={{ margin: 0 }}>{live ? "🚀 Ad is live" : "✅ Created (paused)"}</h3>
        <a className="btn" href={adsManagerUrl(built.ad_id)} target="_blank" rel="noreferrer">Open in Ads Manager ↗</a>
      </div>
      <p className="muted small">Ad ID {built.ad_id}{built.adset_id ? ` · Ad set ${built.adset_id}` : ""}{built.campaign_id ? ` · Campaign ${built.campaign_id}` : ""}</p>
      <div className="preview-wrap">
        <div>
          <div className="seg" style={{ marginBottom: 10 }}>
            {[["MOBILE_FEED_STANDARD", "FB mobile"], ["DESKTOP_FEED_STANDARD", "FB desktop"], ["INSTAGRAM_STANDARD", "Instagram"], ["INSTAGRAM_STORY", "Story"]].map(([k, l]) => (
              <button key={k} className={format === k ? "on" : ""} onClick={() => setFormat(k)}>{l}</button>
            ))}
          </div>
          {src ? <iframe title="Ad preview" src={src} className="preview" /> : <div className="preview ph">{err ? "No preview" : "Loading preview…"}</div>}
        </div>
        {(live || err) && (
          <div className="publish-box">
            {live && <p>The ad starts running once Facebook finishes its review (usually 15 minutes to 24 hours). Status now: <b>{live.replace(/_/g, " ").toLowerCase()}</b>.</p>}
            {err && <div className="error">{err}</div>}
          </div>
        )}
      </div>
      {confirm && (
        <div className="modal-bg" onClick={busy ? undefined : () => setConfirm(false)}>
          <div className="modal card" onClick={(e) => e.stopPropagation()}>
            <h3>🚀 Make this ad live?</h3>
            <p>The ad, its ad set and its campaign are turned <b>ON</b> on Facebook and will <b>spend every day</b> as per the budget. You can pause it any time.</p>
            <div className="modal-btns">
              <button className="btn" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
              <button className="btn primary" onClick={publish} disabled={busy}>{busy ? "Publishing…" : "Yes, publish"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

type LiveStatus = { name?: string | null; adset_name?: string | null; campaign_name?: string | null; status: string; effective_status: string; adset_status: string | null; campaign_status: string | null };

function liveView(st: LiveStatus): { label: string; tone: string; action: "pause" | "resume" | null } {
  const eff = st.effective_status;
  if (["ARCHIVED", "DELETED"].includes(st.status) || ["ARCHIVED", "DELETED"].includes(eff)) return { label: st.status === "DELETED" || eff === "DELETED" ? "Deleted" : "Archived", tone: "muted", action: null };
  const allOn = st.status === "ACTIVE" && st.adset_status === "ACTIVE" && st.campaign_status === "ACTIVE";
  if (!allOn) return { label: eff === "IN_PROCESS" ? "Updating…" : "Not live", tone: "warn", action: "resume" };
  if (eff === "PENDING_REVIEW") return { label: "In review", tone: "warn", action: "pause" };
  if (eff === "DISAPPROVED" || eff === "WITH_ISSUES") return { label: eff === "DISAPPROVED" ? "Rejected" : "Has issues", tone: "bad", action: "pause" };
  if (eff === "IN_PROCESS") return { label: "Updating…", tone: "warn", action: "pause" };
  return { label: "Live", tone: "good", action: "pause" };
}

export function BuildHistory() {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState<Record<string, LiveStatus>>({});
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [del, setDel] = useState<{ id: string; name: string } | null>(null);

  async function refreshStatus(ids: string[]) {
    if (!ids.length) return;
    const { data } = await supabase.functions.invoke("fb-ad-control", { body: { action: "status", ad_ids: ids } });
    if (data?.ads) setStatus((s) => ({ ...s, ...data.ads }));
  }

  useEffect(() => {
    supabase.from("fb_ad_builds").select("id,kind,by_email,ad_id,ok,error,created_at").order("created_at", { ascending: false }).limit(500).then(({ data }) => {
      setRows(data ?? []);
    });
  }, []);

  // Pagination (default 5 per page). Facebook names / status are fetched only for the rows on screen.
  const [pageSize, setPageSize] = useState<number>(() => { try { return Number(localStorage.getItem("fb-metrics-recent-size")) || 5; } catch { return 5; } });
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * pageSize, current * pageSize);
  useEffect(() => {
    const ids = pageRows.map((r: any) => r.ad_id).filter((id: string) => id && !status[id]);
    if (ids.length) refreshStatus(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, current, pageSize]);
  function changeSize(n: number) { setPageSize(n); setPage(1); try { localStorage.setItem("fb-metrics-recent-size", String(n)); } catch { /* ignore */ } }
  const pager = rows.length > 0 && <Pager total={rows.length} page={current} pages={pages} pageSize={pageSize} onPage={setPage} onSize={changeSize} sizes={[5, 10, 25, 50, 100]} noun="items" />;

  async function act(adId: string, action: "pause" | "resume") {
    const text = action === "pause"
      ? "Pause this ad? Spending stops right away."
      : "Make this ad live? The ad, ad set and campaign will all be turned ON and will spend as per the budget.";
    if (!window.confirm(text)) return;
    setBusy(adId); setMsg("");
    try {
      await runAdAction(adId, action, action === "resume");
      setMsg(action === "pause" ? "⏸ Ad paused." : "🚀 Ad is live. It starts running once Facebook finishes its review.");
      await refreshStatus([adId]);
    } catch (e: any) { setMsg("❌ " + e.message); }
    setBusy("");
  }

  return (
    <section className="card">
      <div className="camp-head">
        <h3>Recently created</h3>
        <button className="btn small" onClick={() => refreshStatus(pageRows.map((r: any) => r.ad_id).filter(Boolean))} title="Refresh status">↻</button>
      </div>
      {!rows.length && <div className="muted">No ads created from this site yet.</div>}
      {pager}
      {msg && <div className="muted small" style={{ marginBottom: 8 }}>{msg}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Created</th><th>Result</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {pageRows.map((r) => {
              const st = r.ad_id ? status[r.ad_id] : undefined;
              const view = st ? liveView(st) : null;
              const what = r.kind === "create" ? "New campaign" : r.kind === "duplicate_adset" ? "Duplicate (new campaign)" : r.kind === "duplicate_ad" ? "Duplicate (ad)"
                : r.kind === "add_ad" ? "New ad in ad set" : r.kind === "add_adset" ? "New ad set in campaign" : r.kind === "duplicate" ? "Duplicate" : r.kind;
              return (
                <tr key={r.id}>
                  <td className="name rc-name" style={{ whiteSpace: "normal" }}>
                    {r.ok && r.ad_id ? (
                      st ? (
                        <>
                          <div><span className="lvl-tag">Campaign</span>{st.campaign_name ?? "—"}</div>
                          <div><span className="lvl-tag">Ad set</span>{st.adset_name ?? "—"}</div>
                          <div><span className="lvl-tag">Ad</span>{st.name ?? "—"}</div>
                        </>
                      ) : <div className="muted">Loading names…</div>
                    ) : <div className="muted">Not created</div>}
                    <div className="muted small rc-date">{new Date(r.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" })}</div>
                  </td>
                  <td style={{ whiteSpace: "normal" }}>
                    <div>{what}</div>
                    <span className="email-chip">{r.by_email}</span>
                  </td>
                  <td className={r.ok ? "good-text" : "bad-text"} style={{ whiteSpace: "normal" }}>
                    {r.ok ? (r.ad_id ? <a href={adsManagerUrl(r.ad_id)} target="_blank" rel="noreferrer">Ad {r.ad_id} ↗</a> : "ok") : r.error}
                  </td>
                  <td>{r.ok && r.ad_id ? (view ? <span className={"pill " + view.tone} title={st?.effective_status}>{view.label}</span> : "…") : ""}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {view?.action === "pause" && <button className="btn small act pause" disabled={busy === r.ad_id} onClick={() => act(r.ad_id, "pause")}>⏸ Pause</button>}
                    {view?.action === "resume" && <button className="btn small act resume" disabled={busy === r.ad_id} onClick={() => act(r.ad_id, "resume")}>🚀 Go live</button>}
                    {view && view.action !== null && <> <button className="btn small icon-btn del-btn" title="Delete" onClick={() => setDel({ id: r.ad_id, name: st?.name ?? `Ad ${r.ad_id}` })}><TrashIcon /></button></>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pager}
      {del && (
        <DeleteBox adId={del.id} adName={del.name} onClose={() => setDel(null)}
          onDone={(text) => { setDel(null); setMsg(text); refreshStatus([del.id]); }} />
      )}
      <p className="muted small"><b>Not live</b> = paused, not published yet → 🚀 Go live. <b>Live</b> / <b>In review</b> = ON → ⏸ Pause. <b>Updating…</b> = Facebook is applying a change; refresh in a few minutes. <b>Archived / Deleted</b> = removed, no action possible. 🗑 = delete the ad / ad set / campaign.</p>
    </section>
  );
}
