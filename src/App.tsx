import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import Dashboard from "./Dashboard";

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div className="logo" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-label="Mary Ann Elite Properties">
      MA
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [allowed, setAllowed] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session) return setAllowed(undefined);
    supabase.rpc("is_fb_metrics_viewer").then(({ data }) => setAllowed(!!data));
  }, [session]);

  if (session === undefined) return <div className="center muted">Loading…</div>;
  if (!session) return <Login />;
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

function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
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
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </div>
  );
}
