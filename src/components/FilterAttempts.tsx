import { useEffect, useState } from "react";
import { Check, XCircle } from "lucide-react";
import { relTime } from "../lib/duration";
import { confirmDialog } from "../lib/dialog";
import { type Person, personLabel } from "../lib/reports";

interface Attempt {
  id: string;
  room: string;
  content: string;
  words: string[];
  action: "block" | "censor" | "flag";
  source: "message" | "edit" | "caption";
  status: "pending" | "resolved" | "dismissed";
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  user: Person | null;
}

const ACTION_LABEL: Record<Attempt["action"], string> = {
  block: "Blocked",
  censor: "Starred",
  flag: "Flagged",
};

// Messages the word filter caught, one card per attempt, reviewed like
// reports: resolve when someone acted on it, dismiss a false positive.
export default function FilterAttempts({
  authHeaders,
  openUser,
}: {
  authHeaders: Record<string, string>;
  openUser: (username: string) => void;
}) {
  const [view, setView] = useState<"pending" | "past">("pending");
  const [attempts, setAttempts] = useState<Attempt[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    // A slow answer for the view just left must not overwrite the new one.
    let stale = false;
    fetch(`/api/mod/filter-hits?status=${view}`, { headers: authHeaders })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json() as Promise<Attempt[]>;
      })
      .then((rows) => {
        if (stale) return;
        setAttempts(rows);
        setError("");
      })
      .catch(() => {
        if (!stale) setError("Failed to load filter attempts");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders, view, reload]);

  const decide = async (id: string, action: "resolve" | "dismiss") => {
    try {
      const res = await fetch(`/api/mod/filter-hits/${id}/${action}`, {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error();
      setAttempts((prev) => prev?.filter((a) => a.id !== id) ?? prev);
    } catch {
      setError("Failed to update the attempt.");
    }
  };

  const resolveAll = async () => {
    const ok = await confirmDialog({
      title: "Resolve every pending attempt?",
      message: "Marks all pending filter attempts as resolved.",
      confirmText: "Resolve all",
    });
    if (!ok) return;
    try {
      const res = await fetch("/api/mod/filter-hits/resolve-all", {
        method: "POST",
        headers: authHeaders,
      });
      if (!res.ok) throw new Error();
      setReload((n) => n + 1);
    } catch {
      setError("Failed to resolve the attempts.");
    }
  };

  return (
    <section className="mt-3 border-t border-(--border-4) pt-3">
      <div className="flex items-center justify-between px-2 pb-2">
        <div className="flex items-center gap-1">
          <span className="mr-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
            Attempts
          </span>
          {(["pending", "past"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setAttempts(null);
                setView(v);
              }}
              className={`rounded-lg px-2.5 py-1 text-xs ${
                view === v
                  ? "bg-(--bg-3) text-(--bright-text)"
                  : "text-(--text-muted) hover:bg-(--bg-2)"
              }`}
            >
              {v === "pending" ? "Pending" : "Past"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          {view === "pending" && attempts !== null && attempts.length > 0 && (
            <button
              type="button"
              onClick={() => void resolveAll()}
              className="text-xs text-(--text-muted) hover:text-(--bright-text)"
            >
              Resolve all
            </button>
          )}
          <button
            type="button"
            onClick={() => setReload((n) => n + 1)}
            className="text-xs text-(--text-muted) hover:text-(--bright-text)"
          >
            Refresh
          </button>
        </div>
      </div>
      {error && (
        <div className="mx-2 mb-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}
      {attempts === null ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">Loading…</p>
      ) : attempts.length === 0 ? (
        <p className="p-4 text-center text-xs text-(--text-muted)">
          {view === "pending" ? "No attempts to review." : "No past attempts."}
        </p>
      ) : (
        <ul className="flex flex-col gap-2 px-2 pb-2">
          {attempts.map((a) => (
            <li key={a.id} className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-(--text-muted)">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        a.status === "pending"
                          ? "bg-amber-500/20 text-amber-400"
                          : a.status === "resolved"
                            ? "bg-emerald-500/20 text-emerald-400"
                            : "bg-(--bg-3) text-(--text-muted)"
                      }`}
                    >
                      {a.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => a.user && openUser(a.user.username)}
                      className="font-semibold text-(--text) hover:text-(--bright-text)"
                    >
                      {a.user ? personLabel(a.user) : "Deleted user"}
                    </button>
                    <span>in #{a.room}</span>
                    <span>·</span>
                    <span>{relTime(a.createdAt)} ago</span>
                    {a.source !== "message" && <span>· {a.source}</span>}
                    {a.status !== "pending" && a.resolvedAt && (
                      <span>
                        · {a.status} by @{a.resolvedBy} {relTime(a.resolvedAt)} ago
                      </span>
                    )}
                  </div>
                  <div className="mb-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-(--text-muted)">{ACTION_LABEL[a.action]}:</span>
                    {a.words.map((w) => (
                      <span
                        key={w}
                        className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)"
                      >
                        {w}
                      </span>
                    ))}
                  </div>
                  <p className="whitespace-pre-wrap break-words rounded-lg bg-(--bg-1) p-2 text-xs text-(--text)">
                    {a.content}
                  </p>
                </div>
                {a.status === "pending" && (
                  <div className="flex shrink-0 flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => void decide(a.id, "resolve")}
                      className="flex items-center gap-1 rounded-lg bg-emerald-500/20 px-2 py-1 text-xs font-medium text-emerald-400 hover:bg-emerald-500/30"
                    >
                      <Check size={12} /> Resolve
                    </button>
                    <button
                      type="button"
                      onClick={() => void decide(a.id, "dismiss")}
                      className="flex items-center gap-1 rounded-lg bg-(--bg-3) px-2 py-1 text-xs font-medium text-(--text) hover:bg-(--bg-4)"
                    >
                      <XCircle size={12} /> Dismiss
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
