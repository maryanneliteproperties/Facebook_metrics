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

export async function draw(canvas: HTMLCanvasElement, bg: HTMLImageElement, logo: HTMLImageElement | null, o: Overlay) {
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

export function AiImagePanel({ upload, onUse, hint }: {
  upload: (base64: string, name: string) => Promise<{ hash: string; url: string | null }>;
  onUse: (hash: string, url: string) => void;
  hint?: { project?: string; price?: string; points?: string };
}) {
  const [open, setOpen] = useState(false);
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
      setOpen(false);
    } catch (e: any) { setError(e.message ?? "Upload failed"); }
    setBusy("");
  }

  if (!open) return <button type="button" className="btn small ai-btn" onClick={() => setOpen(true)}>✨ Create the image with AI</button>;
  return (
    <div className="ai-panel span2">
      <div className="camp-head"><b>✨ AI image</b><button type="button" className="btn small" onClick={() => setOpen(false)}>✕</button></div>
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
    </div>
  );
}
