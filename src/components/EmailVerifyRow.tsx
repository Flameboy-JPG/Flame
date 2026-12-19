import { useState } from "react";
import { BTN_SECONDARY, btnDense } from "../lib/ui";
import { authHeaders } from "../lib/session";
import { BRAND } from "../lib/brand";

/** Verified status for the account email, with a button that mails the link. */
export default function EmailVerifyRow({ verified }: { verified: boolean }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  if (verified) return <p className="mt-2 text-xs font-medium text-emerald-400">Verified</p>;

  const send = async () => {
    setState("sending");
    setError("");
    try {
      const res = await fetch("/api/auth/verify-email/send", {
        method: "POST",
        headers: authHeaders(true),
        body: JSON.stringify({ brand: BRAND }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't send the email");
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the email");
      setState("idle");
    }
  };

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="text-xs text-(--text-muted)">Not verified</span>
      {state === "sent" ? (
        <span className="text-xs text-(--text)">Check your inbox</span>
      ) : (
        <button type="button" onClick={send} disabled={state === "sending"} className={btnDense(BTN_SECONDARY)}>
          {state === "sending" ? "Sending…" : "Verify email"}
        </button>
      )}
      {error && <span className="text-xs text-rose-400">{error}</span>}
    </div>
  );
}
