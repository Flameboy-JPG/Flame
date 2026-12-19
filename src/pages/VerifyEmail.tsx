import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { authHeaders, getSessionToken } from "../lib/session";
import { refreshMe } from "../lib/me";

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = (params.get("token") ?? "").trim();
  const [state, setState] = useState<"working" | "done" | "error" | "signin">(
    !token || !getSessionToken() ? (token ? "signin" : "error") : "working",
  );
  const [error, setError] = useState(token ? "" : "This link is missing its code.");
  // Strict Mode runs effects twice; the token is single-use.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!token || !getSessionToken()) return;
    fetch("/api/auth/verify-email/confirm", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Verification failed");
        refreshMe();
        setState("done");
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Verification failed");
        setState("error");
      });
  }, [token]);

  const title =
    state === "done" ? "Email verified" : state === "error" ? "Couldn't verify" : state === "signin" ? "Sign in to verify" : "Verifying…";
  const body =
    state === "done"
      ? "Your email is now verified."
      : state === "signin"
        ? "Sign in to the account you asked for this link on, then open the link again."
        : state === "error"
          ? error
          : "One moment.";

  return (
    <div className="flex min-h-full items-center justify-center bg-(--bg) p-6 text-(--bright-text)">
      <div className="w-full max-w-sm text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className={`mt-1.5 text-sm ${state === "error" ? "text-rose-400" : "text-(--text-muted)"}`}>{body}</p>
        <footer className="mt-7">
          <Link
            to={state === "signin" ? "/login" : "/profile"}
            className="inline-flex items-center gap-1.5 text-xs text-(--text-muted) transition-colors hover:text-(--bright-text)"
          >
            <ArrowLeft size={12} /> {state === "signin" ? "Go to sign in" : "Back to your profile"}
          </Link>
        </footer>
      </div>
    </div>
  );
}
