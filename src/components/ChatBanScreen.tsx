import { useState } from "react";
import { ShieldAlert, Send } from "lucide-react";
import { getDeviceToken, getFingerprint } from "../lib/fingerprint";
import { getSessionToken } from "../lib/session";
import { NAME } from "../lib/brand";

// Shown in place of the chatroom when the current user is chat-banned.
// Auth-attached: the appeal endpoint reads the session and fills in the
// username/email server-side, so we only ask for the "what happened" text
// (plus optional contact overrides for edge cases).
export default function ChatBanScreen({
  reason,
  until,
  appealable,
}: {
  reason: string | null;
  until: string | null;
  appealable: boolean;
}) {
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (message.trim().length < 10) {
      setErr("Tell us what happened (at least 10 characters).");
      return;
    }
    setSubmitting(true);
    setErr("");
    try {
      const token = getSessionToken();
      const [fingerprint, d] = await Promise.all([getFingerprint().catch(() => ""), getDeviceToken()]);
      const res = await fetch("/api/appeals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          message: message.trim(),
          fingerprint: fingerprint || undefined,
          d: d || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't submit appeal");
      setDone(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't submit appeal");
    } finally {
      setSubmitting(false);
    }
  };

  const untilLabel = (() => {
    if (!until) return null;
    const t = new Date(until).getTime();
    if (!Number.isFinite(t)) return null;
    if (t > new Date("9000-01-01").getTime()) return "Permanent.";
    return `Lifts ${new Date(t).toLocaleString()}.`;
  })();

  return (
    <div className="flex h-full w-full items-center justify-center bg-(--bg) p-6">
      <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-(--bg-1) shadow-2xl">
        <div className="flex items-center gap-3 border-b border-(--border-4) px-5 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
            <ShieldAlert size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-(--bright-text)">
              You&apos;re banned from chat
            </h1>
            <p className="mt-0.5 text-[11px] text-(--text-muted)">
              {/* One string, not text around {NAME}: that would split the
                  text node and move Cherri's line by a fraction of a pixel. */}
              {`The rest of ${NAME} still works. Only chat and social features are blocked.`}
            </p>
          </div>
        </div>
        <div className="space-y-3 px-5 py-4">
          {reason && (
            <div className="rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs text-(--text)">
              <span className="font-semibold text-(--bright-text)">Reason: </span>
              {reason}
            </div>
          )}
          {untilLabel && (
            <p className="text-[11px] text-(--text-muted)">{untilLabel}</p>
          )}
          {!appealable ? (
            <p className="rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs text-(--text-muted)">
              This ban can&apos;t be appealed.
            </p>
          ) : done ? (
            <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-300">
              Appeal submitted. A moderator will review it. If you don&apos;t
              hear back within a few days, submit once more.
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-2">
              <label className="block text-[11px] font-medium text-(--text-muted)">
                Appeal
              </label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={5}
                maxLength={2000}
                placeholder="Explain what you think happened and why the ban should be lifted."
                className="w-full resize-none rounded-xl border border-(--border-4) bg-(--bg-2) px-3 py-2 text-xs text-(--bright-text) outline-none focus:border-(--border-2)"
              />
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-(--text-muted)">
                  {message.length}/2000
                </span>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-(--accent) px-4 text-xs font-semibold text-black hover:brightness-110 disabled:opacity-50"
                >
                  {submitting ? "Sending…" : (
                    <>
                      <Send size={12} /> Submit appeal
                    </>
                  )}
                </button>
              </div>
              {err && <p className="text-xs text-rose-400">{err}</p>}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
