import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { needsNewPassword, supabase } from "./supabase";
import Dashboard from "./Dashboard";

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <img className="logo" src="/logo-256.png" width={size} height={size} alt="Mary Ann Elite Properties" />
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | undefined>(undefined);
  const [setPassword, setSetPassword] = useState(needsNewPassword);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((e, s) => { setSession(s); if (e === "PASSWORD_RECOVERY") setSetPassword(true); });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) return setAllowed(undefined);
    supabase.rpc("is_fb_metrics_viewer").then(({ data }) => setAllowed(!!data));
  }, [session]);

  if (session === undefined) return <div className="center muted">Loading…</div>;
  if (!session) return <Login />;
  if (setPassword) return <SetPassword email={session.user.email ?? ""} onDone={() => { setSetPassword(false); window.history.replaceState(null, "", "/"); }} />;
  if (allowed === undefined) return <div className="center muted">Checking access…</div>;
  if (!allowed)
    return (
      <div className="center">
        <div className="card login">
          <Logo />
          <h2>Access illa</h2>
          <p className="muted">
            {session.user.email} ku indha dashboard paaka permission illa. Admin kitta fb_metrics_viewers list la add panna sollunga.
          </p>
          <button className="btn" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </div>
    );
  return <Dashboard email={session.user.email ?? ""} />;
}

function SetPassword({ email, onDone }: { email: string; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setError("Use at least 8 characters.");
    if (pw !== pw2) return setError("The two passwords are not the same.");
    setBusy(true); setError("");
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setError(error.message);
    onDone();
  }
  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <Logo size={56} />
        <h2>Set your password</h2>
        <p className="muted">{email}</p>
        <label>New password<input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
        <label>Type it again<input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
        <p className="muted small">Same login works in the telecaller CRM.</p>
      </form>
    </div>
  );
}

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  const [usePin, setUsePin] = useState(false);
  const [pin, setPin] = useState("");

  async function pinLogin() {
    setBusy(true); setError("");
    const { data, error } = await supabase.functions.invoke("fb-metrics-admin", { body: { action: "login", email: email.trim(), pin } });
    let msg = error?.message ?? "";
    if (error) { try { msg = (await (error as any).context?.json())?.error ?? msg; } catch { /* keep */ } }
    if (error || !data?.token_hash) { setBusy(false); return setError(msg || "Could not sign in"); }
    const { error: e2 } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: data.token_hash });
    setPin("");
    setBusy(false);
    if (e2) setError(e2.message);
  }

  async function sendLink() {
    if (!email.trim()) return setError("Type your email first, then click this.");
    setBusy(true); setError(""); setSent("");
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/` });
    setBusy(false);
    if (error) setError(error.message);
    else setSent(`A link to set your password was sent to ${email.trim()}. Open it on this device.`);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (usePin) return pinLogin();
    setBusy(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setError(error.message === "Invalid login credentials" ? "Email illa password thappu." : error.message);
    setBusy(false);
  }

  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <Logo size={56} />
        <h2>Facebook Ads Metrics</h2>
        <p className="muted">Mary Ann Elite Properties · Admin login</p>
        <label>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        {usePin ? (
          <label>
            Admin PIN
            <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} required />
          </label>
        ) : (
          <label>
            Password
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        {error && <div className="error">{error}</div>}
        {sent && <div className="muted small">{sent}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Please wait…" : "Sign in"}</button>
        <button type="button" className="linkish" onClick={() => { setUsePin(!usePin); setError(""); }} disabled={busy}>{usePin ? "Sign in with password instead" : "Admin? Sign in with admin PIN"}</button>
        {!usePin && <button type="button" className="linkish" onClick={sendLink} disabled={busy}>New user or forgot password? Email me a link</button>}
      </form>
    </div>
  );
}
