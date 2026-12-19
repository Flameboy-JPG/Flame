import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { appRoot } from "../lib/app-root";
import { promptDialog } from "../lib/dialog";
import { describeBanUntil, describeTimeoutUntil, relTime } from "../lib/duration";
import { authHeaders, getSessionToken } from "../lib/session";

type Standing = {
  infractions: {
    id: string;
    kind: string;
    reason: string;
    createdAt: string;
    active: boolean;
    // Optional: a server older than this page does not send it.
    excused?: boolean;
    automatic: boolean;
    appeal: "pending" | "approved" | "rejected" | null;
  }[];
  activeCount: number;
  windowDays: { warn: number; mute: number; ban: number };
  slowmodeAt: number;
  autoMuteAt: number;
  slowmodeSeconds: number;
  timeout: { until: string; reason: string | null } | null;
  ban: { until: string | null; reason: string; appealable: boolean } | null;
  voiceMuted: boolean;
  mediaRevoked: boolean;
};

const CHIP = "rounded-chip px-2 py-0.5 text-[10px] font-semibold";

function statusChip(s: Standing): { label: string; className: string } {
  if (s.ban) return { label: "Banned", className: `${CHIP} bg-rose-500/15 text-rose-400` };
  if (s.timeout) return { label: "Timed out", className: `${CHIP} bg-rose-500/15 text-rose-400` };
  if (s.activeCount > 0)
    return {
      label: `${s.activeCount} active infraction${s.activeCount === 1 ? "" : "s"}`,
      className: `${CHIP} bg-amber-500/15 text-amber-400`,
    };
  return { label: "Good standing", className: `${CHIP} bg-emerald-500/15 text-emerald-400` };
}

// A row on the profile's Account section: the member's own infractions and
// whatever is limiting the account right now, so "why can't I talk" has an
// answer that isn't a DM to staff.
export default function AccountStandingRow() {
  const [standing, setStanding] = useState<Standing | null>(null);
  const [open, setOpen] = useState(false);
  const [appealError, setAppealError] = useState("");

  useEffect(() => {
    if (!getSessionToken()) return;
    let cancelled = false;
    fetch("/api/me/standing", { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setStanding(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Only CherriBot's infractions: a staff call is argued with staff.
  const appeal = async (id: string) => {
    const message = await promptDialog({
      title: "Appeal this infraction",
      message: "Tell staff what happened. If they agree, it's excused and any timeout it caused is lifted.",
      placeholder: "What happened?",
      confirmText: "Send appeal",
      required: true,
    });
    if (message === null) return;
    setAppealError("");
    try {
      const res = await fetch(`/api/me/infractions/${encodeURIComponent(id)}/appeal`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getSessionToken() ?? ""}`,
        },
        body: JSON.stringify({ message }),
      });
      const data = await res.json().catch(() => ({}));
      // 409 means it's already in: show it as pending rather than as an error.
      if (!res.ok && res.status !== 409) throw new Error(data.error || "Couldn't send appeal");
      setStanding((s) =>
        s && {
          ...s,
          infractions: s.infractions.map((i) => (i.id === id ? { ...i, appeal: "pending" } : i)),
        },
      );
    } catch (e) {
      setAppealError(e instanceof Error ? e.message : "Couldn't send appeal");
    }
  };

  if (!standing) return null;
  const chip = statusChip(standing);

  const limits: string[] = [];
  if (standing.ban)
    limits.push(
      `${describeBanUntil(standing.ban.until)}. You can't post, react, report or join voice.${
        standing.ban.reason ? ` Reason: ${standing.ban.reason}` : ""
      }${standing.ban.appealable ? " You can appeal from the chat page." : ""}`,
    );
  if (standing.timeout)
    limits.push(
      `${describeTimeoutUntil(standing.timeout.until)}. You can't send messages, react or join voice.${
        standing.timeout.reason ? ` Reason: ${standing.timeout.reason}` : ""
      }`,
    );
  if (standing.slowmodeSeconds > 0)
    limits.push(
      `Slowmode: one message every ${standing.slowmodeSeconds}s in every channel while you have ${standing.slowmodeAt}+ active infractions.`,
    );
  if (standing.voiceMuted) limits.push("Server-muted in voice: others can't hear you.");
  if (standing.mediaRevoked)
    limits.push("Images and GIFs turned off by staff: you can't upload images or send GIFs in chat.");

  return (
    <>
      <div className="p-4 flex items-center justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium text-(--bright-text)">
            Account standing <span className={chip.className}>{chip.label}</span>
          </p>
          <p className="text-xs text-(--text-muted) mt-0.5">
            Your infractions and anything limiting your account.
          </p>
        </div>
        <button
          onClick={() => setOpen(true)}
          className="h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors shrink-0"
        >
          View
        </button>
      </div>

      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setOpen(false)}
            >
              <motion.div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-full w-full max-w-md flex-col rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
              >
                <div className="flex items-center justify-between border-b border-(--border-4) px-4 py-3">
                  <h2 className="flex items-center gap-2 text-base font-semibold text-(--bright-text)">
                    Account standing <span className={chip.className}>{chip.label}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close"
                    title="Close"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                  <section>
                    <span className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                      Limits right now
                    </span>
                    {limits.length === 0 ? (
                      <p className="text-sm text-(--text)">Nothing is limiting your account.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {limits.map((l) => (
                          <li
                            key={l}
                            // --bright-text, not the error banner's rose-300,
                            // which washes out on the light theme.
                            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-(--bright-text)"
                          >
                            {l}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <section>
                    <span className="mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)">
                      Infractions
                    </span>
                    {appealError && (
                      <p className="mb-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-(--bright-text)">
                        {appealError}
                      </p>
                    )}
                    {standing.infractions.length === 0 ? (
                      <p className="text-sm text-(--text)">You have no infractions.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {standing.infractions.map((i) => (
                          <li
                            key={i.id}
                            className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3"
                          >
                            <div className="flex items-center gap-2 text-[11px] text-(--text-muted)">
                              <span
                                className={
                                  i.active
                                    ? "rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)"
                                    : "text-[10px] font-semibold uppercase tracking-wide"
                                }
                              >
                                {i.kind === "ban" ? "Ban" : i.kind === "mute" ? "Timeout" : "Warning"}
                              </span>
                              {i.automatic && <span>Automatic</span>}
                              {i.appeal === "pending" && <span>· Appeal pending</span>}
                              {i.appeal === "rejected" && <span>· Appeal rejected</span>}
                              <span className="ml-auto">
                                {i.excused ? "Excused" : i.active ? `${relTime(i.createdAt)} ago` : "Expired"}
                              </span>
                            </div>
                            <p
                              className={`mt-1 text-sm ${
                                i.active ? "text-(--bright-text)" : "text-(--text-muted)"
                              }`}
                            >
                              {i.reason}
                            </p>
                            {i.automatic && i.active && !i.appeal && (
                              <button
                                type="button"
                                onClick={() => void appeal(i.id)}
                                className="mt-2 h-8 px-3 rounded-lg bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
                              >
                                Appeal
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  <p className="text-[11px] text-(--text-muted)">
                    Warnings expire after {standing.windowDays.warn} days, timeouts and bans after{" "}
                    {standing.windowDays.mute}. {standing.slowmodeAt} active means a 10s slowmode;{" "}
                    {standing.autoMuteAt} means a 24h timeout.
                  </p>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        appRoot(),
      )}
    </>
  );
}
