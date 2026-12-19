import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, ArrowLeft, Mail, Lock } from "lucide-react";
import { BRAND } from "../lib/brand";

export default function Reset() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [token, setToken] = useState(params.get("token") ?? "");
  const hasToken = token.trim().length > 0;

  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [requestSent, setRequestSent] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    setError("");
  }, [token, identifier, password]);

  const requestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!identifier.trim()) return;
    setLoading(true);
    try {
      const res = await fetch("/api/auth/request-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: identifier.trim(), brand: BRAND }),
      });
      if (!res.ok) throw new Error("Request failed");
      setRequestSent(true);
    } catch {
      // Deliberately still show success — server also anti-enumerates.
      setRequestSent(true);
    } finally {
      setLoading(false);
    }
  };

  const submitReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Reset failed");
      setDone(true);
      setTimeout(() => navigate("/login"), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-(--bg) p-6 text-(--bright-text)">
      <div className="w-full max-w-sm">
        <div className="mb-9 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">
            {done ? "Password updated" : hasToken ? "Choose a new password" : "Reset your password"}
          </h1>
          <p className="mt-1.5 text-sm text-(--text-muted)">
            {done
              ? "Sending you back to sign in…"
              : hasToken
                ? "Set a new password to finish"
                : "We'll email a reset link if your account has one"}
          </p>
        </div>

        {done ? null : hasToken ? (
          <form onSubmit={submitReset} className="space-y-3">
            <div className="group relative">
              <Lock
                size={16}
                className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
              />
              <input
                type="password"
                required
                autoFocus
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
                placeholder="New password"
              />
            </div>
            {error && (
              <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 px-3 py-2.5 text-center text-xs font-medium text-rose-400">
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-(--accent) text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
            >
              {loading ? "Updating…" : "Update password"}
              {!loading && <ArrowRight size={15} />}
            </button>
            <button
              type="button"
              onClick={() => setToken("")}
              className="mt-1 w-full text-center text-xs text-(--text-muted) hover:text-(--bright-text)"
            >
              Use a different code
            </button>
          </form>
        ) : requestSent ? (
          <div className="space-y-4 text-center text-sm text-(--text)">
            <p>
              If an account with that email or username exists, we&apos;ve sent a reset link.
              Check your inbox (and spam).
            </p>
            <button
              type="button"
              onClick={() => {
                setRequestSent(false);
                setIdentifier("");
              }}
              className="text-xs text-(--text-muted) hover:text-(--bright-text)"
            >
              Try another address
            </button>
          </div>
        ) : (
          <form onSubmit={requestReset} className="space-y-3">
            <div className="group relative">
              <Mail
                size={16}
                className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
              />
              <input
                type="text"
                required
                autoFocus
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)"
                placeholder="Email or username"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-(--accent) text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
            >
              {loading ? "Sending…" : "Send reset link"}
              {!loading && <ArrowRight size={15} />}
            </button>
          </form>
        )}

        <footer className="mt-7 text-center">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
          >
            <ArrowLeft size={12} /> Back to sign in
          </Link>
        </footer>
      </div>
    </div>
  );
}
