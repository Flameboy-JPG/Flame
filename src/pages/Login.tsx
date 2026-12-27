import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, User, Lock } from "lucide-react";
import { setSessionToken } from "../lib/session";
import { FERN, NAME } from "../lib/brand";
import { BTN_PRIMARY, ERROR_BANNER, INPUT, btnCta } from "../lib/ui";

const SWAP_WORD = FERN
  ? "font-medium text-(--accent) underline-offset-4 group-hover/swap:underline"
  : "text-(--accent)";

// Accounts live on the Flame backend (Cloudflare Worker + D1).
export default function Login() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const nextParam = params.get("next");
  const next = nextParam && nextParam.startsWith("/") ? nextParam : "/h";
  const [isRegister, setIsRegister] = useState(params.get("register") === "1");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch(isRegister ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !data.token) throw new Error(data.error || "Authentication failed");
      setSessionToken(data.token);
      // Tell the shell a sign-in happened inside one of its tabs.
      window.dispatchEvent(new Event("flame:session"));
      navigate(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  const fieldClass = FERN
    ? `${INPUT} pl-10`
    : "h-12 w-full rounded-2xl border border-(--border-4) bg-(--bg-2) pl-11 pr-4 text-sm text-(--bright-text) outline-none transition-colors placeholder:text-(--text-muted) focus:border-(--accent)";

  return (
    <div
      className={
        typeof __FERN_SHELL__ !== "undefined" && __FERN_SHELL__
          ? "p-6 text-(--bright-text)"
          : "flex min-h-full items-center justify-center bg-(--bg) p-6 text-(--bright-text)"
      }
    >
      <div className={FERN ? "mx-auto w-full max-w-sm" : "w-full max-w-sm"}>
        <div className={FERN ? "mb-5" : "mb-9 text-center"}>
          <h1
            className={
              FERN
                ? "text-base font-semibold tracking-tight text-(--bright-text)"
                : "text-2xl font-semibold tracking-tight"
            }
          >
            {isRegister ? "Create your account" : "Welcome back"}
          </h1>
          <p
            className={
              FERN
                ? "mt-1 text-[13px] text-(--text-muted)"
                : "mt-1.5 text-sm text-(--text-muted)"
            }
          >
            {isRegister ? `Join ${NAME}` : "Sign in to continue"}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="group relative">
            <User
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
            />
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={fieldClass}
              placeholder="Username"
            />
          </div>

          <div className="group relative">
            <Lock
              size={16}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-(--text-muted) transition-colors group-focus-within:text-(--accent)"
            />
            <input
              type="password"
              required
              autoComplete={isRegister ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={fieldClass}
              placeholder="Password"
            />
          </div>

          {error && (
            <div
              className={
                FERN
                  ? ERROR_BANNER
                  : "rounded-2xl border border-rose-500/20 bg-rose-500/10 px-3 py-2.5 text-center text-xs font-medium text-rose-400"
              }
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className={
              FERN
                ? `${btnCta(BTN_PRIMARY)} flex w-full items-center justify-center gap-1.5`
                : "flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl bg-(--accent) text-sm font-semibold text-black transition-all hover:brightness-110 disabled:opacity-50"
            }
          >
            {loading ? "Processing…" : isRegister ? "Sign up" : "Sign in"}
            {!loading && <ArrowRight size={15} />}
          </button>
        </form>

        <footer
          className={
            FERN
              ? "mt-5 text-center"
              : "mt-7 flex flex-col items-center gap-2 text-center"
          }
        >
          <button
            type="button"
            onClick={() => {
              setIsRegister(!isRegister);
              setError("");
            }}
            className={
              FERN
                ? "group/swap text-[13px] text-(--text-muted)"
                : "text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
            }
          >
            {isRegister ? (
              <>
                Already have an account?{" "}
                <span className={SWAP_WORD}>Sign in</span>
              </>
            ) : (
              <>
                Don&apos;t have an account?{" "}
                <span className={SWAP_WORD}>Sign up</span>
              </>
            )}
          </button>
        </footer>
      </div>
    </div>
  );
}
