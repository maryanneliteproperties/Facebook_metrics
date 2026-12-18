import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

// AI image ad: Gemini paints the background (no text), and this component draws the Tamil
// headline, price badge, points, location, phone numbers and the logo on top, so the Tamil is
// always spelt right and every ad carries the brand. "Use this image" uploads the finished JPEG.

type Overlay = { line1: string; line2: string; badgeTop: string; badgeMain: string; chips: string; location: string; phones: string };
const STORE = "fb-metrics-ai-image";
const DEFAULTS: Overlay = { line1: "மதுரையில்", line2: "சொந்த நிலம்!", badgeTop: "1 சென்ட்", badgeMain: "₹2 லட்சம்", chips: "", location: "மதுரை", phones: "88382 86576 | 96762 22700" };
const TAMIL = '"Noto Sans Tamil", "Nirmala UI", "Latha", sans-serif';

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
// Largest font size (down to min) at which the text fits the width.
function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number, start: number, weight: number, min = 28) {
  let size = start;
  for (; size > min; size -= 2) { ctx.font = `${weight} ${size}px ${TAMIL}`; if (ctx.measureText(text).width <= maxW) break; }
  ctx.font = `${weight} ${size}px ${TAMIL}`;
  return size;
}
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

async function draw(canvas: HTMLCanvasElement, bg: HTMLImageElement, logo: HTMLImageElement | null, o: Overlay) {
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext("2d")!;
  await Promise.all([document.fonts.load(`900 80px "Noto Sans Tamil"`), document.fonts.load(`700 40px "Noto Sans Tamil"`)]).catch(() => {});
  // Background, cover-cropped.
  const s = Math.max(W / bg.width, H / bg.height);
  ctx.drawImage(bg, (W - bg.width * s) / 2, (H - bg.height * s) / 2, bg.width * s, bg.height * s);
  // Shade at the top for the headline, and at the bottom for the bar.
  let g = ctx.createLinearGradient(0, 0, 0, H * 0.42);
  g.addColorStop(0, "rgba(0,0,0,0.62)"); g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H * 0.42);
  g = ctx.createLinearGradient(0, H * 0.62, 0, H);
  g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,0.45)");
  ctx.fillStyle = g; ctx.fillRect(0, H * 0.62, W, H * 0.38);

  // Logo, top left.
  if (logo) { const L = 150; ctx.drawImage(logo, 36, 30, L, L); }

  // Headline: line 1 white, line 2 on a yellow band.
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const top = 250;
  if (o.line1) {
    const sz = fit(ctx, o.line1, W - 120, 92, 900);
    ctx.lineJoin = "round"; ctx.lineWidth = 8; ctx.strokeStyle = "rgba(0,0,0,0.45)"; ctx.strokeText(o.line1, W / 2, top);
    ctx.fillStyle = "#ffffff"; ctx.fillText(o.line1, W / 2, top);
    void sz;
  }
  if (o.line2) {
    const sz = fit(ctx, o.line2, W - 200, 86, 900);
    const w = ctx.measureText(o.line2).width + 70, h = sz * 1.45, y = top + 70 + h / 2;
    ctx.save(); ctx.translate(W / 2, y); ctx.rotate(-0.025);
    roundRect(ctx, -w / 2, -h / 2, w, h, 18); ctx.fillStyle = "#F2C230"; ctx.fill();
    ctx.fillStyle = "#1f2a1f"; ctx.fillText(o.line2, 0, 4); ctx.restore();
  }

  // Price badge: yellow circle on the right.
  if (o.badgeMain || o.badgeTop) {
    const r = Math.round(W * 0.15), cx = W - r - 46, cy = Math.round(H * 0.56);
    ctx.beginPath(); ctx.arc(cx, cy, r + 10, 0, Math.PI * 2); ctx.fillStyle = "#c0392b"; ctx.fill();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = "#F2C230"; ctx.fill();
    ctx.fillStyle = "#1f2a1f";
    if (o.badgeTop) { fit(ctx, o.badgeTop, r * 1.6, 40, 700, 20); ctx.fillText(o.badgeTop, cx, cy - r * 0.38); }
    if (o.badgeMain) { fit(ctx, o.badgeMain, r * 1.75, 74, 900, 26); ctx.fillStyle = "#b8231a"; ctx.fillText(o.badgeMain, cx, cy + (o.badgeTop ? r * 0.12 : 0)); }
  }

  // Bottom bar.
  const barH = Math.round(H * 0.13), barY = H - barH;
  ctx.fillStyle = "#123d2c"; ctx.fillRect(0, barY, W, barH);
  ctx.fillStyle = "#F2C230"; ctx.fillRect(0, barY, W, 6);

  // Points as white pills above the bar.
  const chips = o.chips.split(/[,\n]/).map((c) => c.trim()).filter(Boolean).slice(0, 3);
  if (chips.length) {
    ctx.font = `700 30px ${TAMIL}`;
    const widths = chips.map((c) => Math.min(ctx.measureText("✔ " + c).width + 44, (W - 80) / chips.length - 16));
    let x = (W - widths.reduce((a, b) => a + b, 0) - 16 * (chips.length - 1)) / 2;
    const y = barY - 74;
    chips.forEach((c, i) => {
      roundRect(ctx, x, y, widths[i], 54, 27); ctx.fillStyle = "rgba(255,255,255,0.94)"; ctx.fill();
      ctx.fillStyle = "#123d2c"; fit(ctx, "✔ " + c, widths[i] - 30, 30, 700, 18); ctx.fillText("✔ " + c, x + widths[i] / 2, y + 28);
      x += widths[i] + 16;
    });
  }

  // Location (left) and phones (right) inside the bar.
  ctx.textBaseline = "middle";
  const midY = barY + barH / 2 + 3;
  if (o.location) {
    ctx.textAlign = "left"; ctx.fillStyle = "#ffffff";
    fit(ctx, "📍 " + o.location, W * 0.42, 42, 700, 22); ctx.fillText("📍 " + o.location, 36, midY);
  }
  if (o.phones) {
    ctx.textAlign = "right"; ctx.fillStyle = "#F2C230";
    fit(ctx, "📞 " + o.phones, W * 0.54, 44, 900, 22); ctx.fillText("📞 " + o.phones, W - 36, midY);
  }
}

type PanelProps = {
  upload: (base64: string, name: string) => Promise<{ hash: string; url: string | null }>;
  onUse: (hash: string, url: string) => void;
  hint?: { project?: string; price?: string; points?: string };
};

function PhotoPanel({ upload, onUse, hint }: PanelProps) {
  const open = true;
  const [style, setStyle] = useState("farmland");
  const [ratio, setRatio] = useState<"1:1" | "4:5">("1:1");
  const [scene, setScene] = useState("");
  const [o, setO] = useState<Overlay>(() => {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE) || "{}") }; } catch { return DEFAULTS; }
  });
  const [bg, setBg] = useState<string>("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const logo = useRef<HTMLImageElement | null>(null);

  useEffect(() => { loadImage("/logo.png").then((i) => { logo.current = i; }).catch(() => {}); }, []);
  const setField = (k: keyof Overlay, v: string) => setO((x) => { const n = { ...x, [k]: v }; try { localStorage.setItem(STORE, JSON.stringify(n)); } catch { /* ignore */ } return n; });

  // First open: fill blanks from the AI text panel's facts.
  useEffect(() => {
    if (!open || !hint) return;
    setO((x) => ({
      ...x,
      location: x.location && x.location !== DEFAULTS.location ? x.location : (hint.project?.split(/[–,-]/)[0]?.trim() || x.location),
      chips: x.chips || (hint.points ?? "").split(/\n/).map((s) => s.trim()).filter(Boolean).slice(0, 3).join(", "),
    }));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Redraw whenever the background or any text changes.
  useEffect(() => {
    if (!bg || !canvas.current) return;
    const c = canvas.current;
    c.width = 1080; c.height = ratio === "4:5" ? 1350 : 1080;
    loadImage(bg).then((img) => draw(c, img, logo.current, o)).catch(() => setError("Could not draw the image"));
  }, [bg, o, ratio]);

  async function makeScene() {
    setBusy("scene"); setError("");
    const { data, error } = await supabase.functions.invoke("fb-ai-image", { body: { action: "scene", style, ratio, scene } });
    let msg = error?.message ?? "";
    if (error) { try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ } }
    setBusy("");
    if (error || !data?.image) return setError(msg || "No image");
    setBg(`data:${data.mime ?? "image/png"};base64,${data.image}`);
  }

  async function useIt() {
    if (!canvas.current) return;
    setBusy("upload"); setError("");
    try {
      const b64 = canvas.current.toDataURL("image/jpeg", 0.92).split(",")[1];
      const r = await upload(b64, `ai-ad-${Date.now()}.jpg`);
      onUse(r.hash, r.url ?? canvas.current.toDataURL("image/jpeg", 0.6));
    } catch (e: any) { setError(e.message ?? "Upload failed"); }
    setBusy("");
  }

  return (
    <>
      <div className="grid-form">
        <label>Picture
          <select value={style} onChange={(e) => setStyle(e.target.value)}>
            <option value="farmland">Farm land (red soil, coconut trees)</option>
            <option value="plots">Plot layout (road, boundary stones)</option>
            <option value="farmhouse">Farmhouse in farm land</option>
            <option value="villa">House / villa</option>
          </select>
        </label>
        <label>Size
          <select value={ratio} onChange={(e) => setRatio(e.target.value as "1:1" | "4:5")}>
            <option value="1:1">Square 1080×1080 (feed)</option>
            <option value="4:5">Portrait 1080×1350 (more space on mobile)</option>
          </select>
        </label>
        <label className="span2">Extra details for the picture (optional, English)<input value={scene} placeholder="eg. sunrise, mango trees, small pond, wide open land" onChange={(e) => setScene(e.target.value)} /></label>
      </div>
      <div className="modal-btns" style={{ marginTop: 6 }}>
        <button type="button" className="btn primary" disabled={!!busy} onClick={makeScene}>{busy === "scene" ? "Painting… (20–40 s)" : bg ? "↻ New background" : "Make background"}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {bg && (
        <div className="ai-img-wrap">
          <canvas ref={canvas} className="ai-canvas" />
          <div className="grid-form">
            <label>Headline line 1<input value={o.line1} onChange={(e) => setField("line1", e.target.value)} /></label>
            <label>Headline line 2 (yellow)<input value={o.line2} onChange={(e) => setField("line2", e.target.value)} /></label>
            <label>Badge top<input value={o.badgeTop} onChange={(e) => setField("badgeTop", e.target.value)} /></label>
            <label>Badge price<input value={o.badgeMain} onChange={(e) => setField("badgeMain", e.target.value)} /></label>
            <label className="span2">Points (up to 3, comma separated)<input value={o.chips} placeholder="eg. செம்மண் நிலம், Farmhouse, 12 அடி சாலை" onChange={(e) => setField("chips", e.target.value)} /></label>
            <label>Location<input value={o.location} onChange={(e) => setField("location", e.target.value)} /></label>
            <label>Phone numbers<input value={o.phones} onChange={(e) => setField("phones", e.target.value)} /></label>
          </div>
          <p className="muted small">The text is drawn by the dashboard (not the AI), so the Tamil is spelt exactly as you type. Leave a box empty to hide it.</p>
          <div className="modal-btns">
            <button type="button" className="btn primary" disabled={!!busy} onClick={useIt}>{busy === "upload" ? "Uploading…" : "Use this image"}</button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------- Poster: the whole design (text included) by Gemini's pro image model ----------
type PosterForm = { headline: string; project: string; place: string; tagline: string; priceLabel: string; price: string;
  points: string; badge: string; phone: string; look: string; style: string; ref: string; family: boolean; ratio: string; provider: string };
const POSTER_STORE = "fb-metrics-ai-poster";
const POSTER_DEFAULTS: PosterForm = { headline: "", project: "", place: "", tagline: "", priceLabel: "", price: "", points: "",
  badge: "", phone: "88382 86576", look: "gold", style: "plots", ref: "gold", family: false, ratio: "1:1", provider: "openai" };

function fileToB64(file: File) {
  return new Promise<{ data: string; mime: string }>((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement("canvas"); const s = Math.min(1, 900 / Math.max(img.width, img.height));
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      res({ data: c.toDataURL("image/jpeg", 0.85).split(",")[1], mime: "image/jpeg" });
    };
    img.onerror = rej; img.src = url;
  });
}

function PosterPanel({ upload, onUse, hint }: PanelProps) {
  const [f, setF] = useState<PosterForm>(() => {
    try { return { ...POSTER_DEFAULTS, ...JSON.parse(localStorage.getItem(POSTER_STORE) || "{}") }; } catch { return POSTER_DEFAULTS; }
  });
  const [refFile, setRefFile] = useState<{ data: string; mime: string } | null>(null);
  const [img, setImg] = useState<{ image: string; mime: string; model: string; issues: string[] | null; note?: string } | null>(null);
  const [change, setChange] = useState("");
  const [logoOn, setLogoOn] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const set = (p: Partial<PosterForm>) => setF((x) => { const n = { ...x, ...p }; try { localStorage.setItem(POSTER_STORE, JSON.stringify(n)); } catch { /* ignore */ } return n; });

  useEffect(() => {
    if (!f.project && hint?.project) set({ project: hint.project });
    if (!f.price && hint?.price) set({ price: hint.price });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // AI poster + the real logo. The logo can be dragged on the poster and resized; position is
  // kept as fractions of the width / height so it survives a new poster of another size.
  const [logoPos, setLogoPos] = useState(() => {
    try { return { x: 0.03, y: 0.025, size: 0.19, ...JSON.parse(localStorage.getItem("fb-metrics-logo-pos") || "{}") }; } catch { return { x: 0.03, y: 0.025, size: 0.19 }; }
  });
  const saveLogo = (p: { x: number; y: number; size: number }) => { setLogoPos(p); try { localStorage.setItem("fb-metrics-logo-pos", JSON.stringify(p)); } catch { /* ignore */ } };
  const bgImg = useRef<HTMLImageElement | null>(null);
  const logoImg = useRef<HTMLImageElement | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  function paint() {
    const c = canvas.current, bg = bgImg.current;
    if (!c || !bg) return;
    c.width = 1080; c.height = Math.round(1080 * bg.height / bg.width);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bg, 0, 0, c.width, c.height);
    if (logoOn && logoImg.current) {
      const L = Math.round(c.width * logoPos.size), x = Math.round(c.width * logoPos.x), y = Math.round(c.height * logoPos.y);
      ctx.save(); ctx.shadowColor = "rgba(0,0,0,0.35)"; ctx.shadowBlur = 18; ctx.drawImage(logoImg.current, x, y, L, L); ctx.restore();
    }
  }
  useEffect(() => {
    if (!img) return;
    Promise.all([loadImage(`data:${img.mime};base64,${img.image}`), loadImage("/logo.png").catch(() => null)]).then(([bg, logo]) => {
      bgImg.current = bg; logoImg.current = logo; paint();
    }).catch(() => setError("Could not draw the poster"));
  }, [img]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { paint(); }, [logoOn, logoPos]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pointer position as a fraction of the canvas.
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { fx: (e.clientX - r.left) / r.width, fy: (e.clientY - r.top) / r.height, ratio: r.width / r.height };
  };
  function onDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!logoOn) return;
    const { fx, fy, ratio } = at(e);
    const h = logoPos.size * ratio; // logo height as a fraction of the canvas height
    if (fx >= logoPos.x && fx <= logoPos.x + logoPos.size && fy >= logoPos.y && fy <= logoPos.y + h) {
      drag.current = { dx: fx - logoPos.x, dy: fy - logoPos.y };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  }
  function onMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const { fx, fy, ratio } = at(e);
    const h = logoPos.size * ratio;
    const inside = logoOn && fx >= logoPos.x && fx <= logoPos.x + logoPos.size && fy >= logoPos.y && fy <= logoPos.y + h;
    e.currentTarget.style.cursor = drag.current ? "grabbing" : inside ? "grab" : "default";
    if (!drag.current) return;
    const x = Math.min(Math.max(fx - drag.current.dx, 0), 1 - logoPos.size);
    const y = Math.min(Math.max(fy - drag.current.dy, 0), 1 - h);
    setLogoPos({ ...logoPos, x, y });
  }
  function onUp() { if (drag.current) { drag.current = null; saveLogo(logoPos); } }

  const facts = () => ({
    headline: f.headline, project: f.project, place: f.place, tagline: f.tagline, price_label: f.priceLabel, price: f.price,
    points: f.points.split(/[,\n|]/).map((x) => x.trim()).filter(Boolean), badge: f.badge, phone: f.phone, ratio: f.ratio, provider: f.provider,
  });

  async function call(body: Record<string, unknown>, label: string) {
    setBusy(label); setError("");
    const { data, error } = await supabase.functions.invoke("fb-ai-image", { body });
    let msg = error?.message ?? "";
    if (error) { try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ } }
    setBusy("");
    if (error || !data?.image) return setError(msg || "No image");
    setImg({ image: data.image, mime: data.mime ?? "image/png", model: data.model, issues: data.issues ?? null, note: data.note || "" });
  }
  const make = () => call({ action: "poster", ...facts(), look: f.look, style: f.style, family: f.family,
    ref: refFile ? "" : f.ref, ref_image: refFile?.data, ref_mime: refFile?.mime }, "make");
  const edit = () => img && change.trim() && call({ action: "edit", ...facts(), image: img.image, mime: img.mime, instruction: change.trim() }, "edit");

  async function useIt() {
    if (!canvas.current) return;
    setBusy("upload"); setError("");
    try {
      const b64 = canvas.current.toDataURL("image/jpeg", 0.92).split(",")[1];
      const r = await upload(b64, `ai-poster-${Date.now()}.jpg`);
      onUse(r.hash, r.url ?? canvas.current.toDataURL("image/jpeg", 0.6));
    } catch (e: any) { setError(e.message ?? "Upload failed"); }
    setBusy("");
  }

  return (
    <>
      <div className="grid-form">
        <label className="span2">Headline (Tamil, optional)<input value={f.headline} placeholder="eg. நம்ம கள்ளிக்குடியில் மனைகள்" onChange={(e) => set({ headline: e.target.value })} /></label>
        <label>Project name *<input value={f.project} placeholder="eg. கிரேஸ் சிட்டி" onChange={(e) => set({ project: e.target.value })} /></label>
        <label>Location<input value={f.place} placeholder="eg. கள்ளிக்குடி, திருமங்கலம் - காரியாபட்டி ரோடு" onChange={(e) => set({ place: e.target.value })} /></label>
        <label>Line above the price<input value={f.tagline} placeholder="eg. 30 x 40 plots price starts from" onChange={(e) => set({ tagline: e.target.value })} /></label>
        <label>Price *<input value={f.price} placeholder="eg. 2.50 lakhs" onChange={(e) => set({ price: e.target.value })} /></label>
        <label className="span2">Points (up to 4, comma separated)<input value={f.points} placeholder="eg. EMI வசதி உள்ளது, 100+ Plots, 24 to 30 feet road free" onChange={(e) => set({ points: e.target.value })} /></label>
        <label>Badge (only if true)<input value={f.badge} placeholder="eg. DTCP & RERA Approved" onChange={(e) => set({ badge: e.target.value })} /></label>
        <label>Phone<input value={f.phone} onChange={(e) => set({ phone: e.target.value })} /></label>
        <label>AI
          <select value={f.provider} onChange={(e) => set({ provider: e.target.value })}>
            <option value="openai">OpenAI (GPT Image 2.6)</option><option value="gemini">Google Gemini (Pro Image)</option>
          </select>
        </label>
        <label>Colours
          <select value={f.look} onChange={(e) => set({ look: e.target.value })}>
            <option value="gold">Green & gold</option><option value="redgreen">Red, yellow & green</option><option value="blue">Blue & red (daylight)</option>
          </select>
        </label>
        <label>Background
          <select value={f.style} onChange={(e) => set({ style: e.target.value })}>
            <option value="plots">Plot layout with roads</option><option value="farmland">Farm land</option><option value="farmhouse">Farmhouse</option><option value="villa">House / villa</option>
          </select>
        </label>
        <label>Design style from
          <select value={refFile ? "own" : f.ref} onChange={(e) => { if (e.target.value !== "own") { setRefFile(null); set({ ref: e.target.value }); } }}>
            <option value="gold">Grace City gold poster</option><option value="redgreen">Kallikudi red-green poster</option><option value="">No reference</option>
            {refFile && <option value="own">My uploaded poster</option>}
          </select>
        </label>
        <label>Size
          <select value={f.ratio} onChange={(e) => set({ ratio: e.target.value })}>
            <option value="1:1">Square (feed)</option><option value="4:5">Portrait 4:5 (feed, more space)</option><option value="3:4">Poster 3:4</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={f.family} onChange={(e) => set({ family: e.target.checked })} /> Happy family photo in the centre</label>
        <label className="btn small upload">Use my own poster as style<input type="file" accept="image/*" hidden onChange={async (e) => {
          const file = e.target.files?.[0]; if (file) setRefFile(await fileToB64(file)); }} /></label>
      </div>
      <div className="modal-btns" style={{ marginTop: 6 }}>
        <button type="button" className="btn primary" disabled={!!busy || !f.project.trim() || !f.price.trim()} onClick={make}>
          {busy === "make" ? "Designing… (1–2 min)" : img ? "↻ Make another" : "Make poster"}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {img && (
        <div className="ai-img-wrap">
          <canvas ref={canvas} className="ai-canvas" style={{ touchAction: "none" }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />
          <small className="muted">Made with {img.model}</small>
          {img.note && <div className="warn-box">{img.note}</div>}
          {img.issues === null ? <div className="warn-box">Spelling check could not run. Read every word and number before using.</div>
            : img.issues.length ? <div className="warn-box"><b>Check these before using:</b><ul>{img.issues.map((i) => <li key={i}>{i}</li>)}</ul></div>
            : <div className="ok-box">✓ AI check: texts, price and phone look correct. Still read it once.</div>}
          <div className="logo-row">
            <label className="check"><input type="checkbox" checked={logoOn} onChange={(e) => setLogoOn(e.target.checked)} /> Our logo</label>
            {logoOn && <>
              <span className="muted small">Drag the logo on the poster to move it</span>
              <label className="logo-size">Size<input type="range" min={0.08} max={0.32} step={0.01} value={logoPos.size}
                onChange={(e) => saveLogo({ ...logoPos, size: Number(e.target.value), x: Math.min(logoPos.x, 1 - Number(e.target.value)) })} /></label>
              <button type="button" className="btn small" onClick={() => saveLogo({ x: 0.03, y: 0.025, size: 0.19 })}>Reset</button>
            </>}
          </div>
          <div className="ai-names-row">
            <input value={change} placeholder="Change something, eg. make the price bigger / fix the spelling of கள்ளிக்குடி / remove the family" onChange={(e) => setChange(e.target.value)} />
            <button type="button" className="btn small" disabled={!!busy || !change.trim()} onClick={edit}>{busy === "edit" ? "Changing…" : "Apply change"}</button>
          </div>
          <div className="modal-btns">
            <button type="button" className="btn primary" disabled={!!busy} onClick={useIt}>{busy === "upload" ? "Uploading…" : "Use this image"}</button>
          </div>
        </div>
      )}
    </>
  );
}

export function AiImagePanel(props: PanelProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"poster" | "photo">("poster");
  if (!open) return <button type="button" className="btn small ai-btn" onClick={() => setOpen(true)}>✨ Create the image with AI</button>;
  return (
    <div className="ai-panel span2">
      <div className="camp-head">
        <b>✨ AI image</b>
        <div className="seg">
          <button type="button" className={mode === "poster" ? "on" : ""} onClick={() => setMode("poster")}>Full poster</button>
          <button type="button" className={mode === "photo" ? "on" : ""} onClick={() => setMode("photo")}>Photo + our text</button>
        </div>
        <button type="button" className="btn small" onClick={() => setOpen(false)}>✕</button>
      </div>
      {mode === "poster" ? <PosterPanel {...props} /> : <PhotoPanel {...props} />}
    </div>
  );
}
