import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { mediaUrl } from "../../lib/assetUrl";
import { relTime } from "../../lib/duration";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { ACCENT_TAG, BTN_SECONDARY, ERROR_BANNER, btnDense } from "../../lib/ui";

type FlagStatus = "open" | "dismissed" | "actioned";

interface ContextLine {
  id: number;
  fromUserId: string;
  username: string;
  text: string;
  createdAt: string;
}

interface Person {
  id: string;
  username: string;
}

interface DmFlag {
  id: string;
  conversationId: string;
  messageId: number;
  source: "auto" | "report" | "pattern" | "thread";
  labels: string[];
  score: number;
  excerpt: string;
  context: ContextLine[];
  imageUrl: string | null;
  status: FlagStatus;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  sender: Person | null;
  reporter: Person | null;
}

const SOURCE_LABEL: Record<string, string> = {
  auto: "Auto",
  report: "Reported",
  pattern: "Pattern",
  thread: "Thread review",
};

const STATUSES: { id: FlagStatus; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "dismissed", label: "Dismissed" },
  { id: "actioned", label: "Actioned" },
];

const POLL_MS = 30_000;

// Flagged direct messages. Staff only ever see the kept excerpt and the few
// lines around it here; whole threads are the Conversations tab.
export default function DmFlagsTab({
  authHeaders,
  openUser,
}: {
  authHeaders: Record<string, string>;
  openUser: (username: string) => void;
}) {
  const [status, setStatus] = useState<FlagStatus>("open");
  const [flags, setFlags] = useState<DmFlag[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    // A slow answer for a filter already left must not overwrite the new list.
    let stale = false;
    fetch(`/api/mod/dm-flags?status=${status}`, { headers: authHeaders })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json() as Promise<{ flags: DmFlag[]; nextCursor: string | null }>;
      })
      .then((body) => {
        if (stale) return;
        setFlags(body.flags);
        setCursor(body.nextCursor);
        setError("");
      })
      .catch(() => {
        if (!stale) setError("Failed to load DM flags");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders, status, reload]);

  useVisiblePoll(() => setReload((n) => n + 1), POLL_MS, root);

  const more = async () => {
    if (!cursor) return;
    try {
      const res = await fetch(`/api/mod/dm-flags?status=${status}&cursor=${encodeURIComponent(cursor)}`, {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error();
      const body = (await res.json()) as { flags: DmFlag[]; nextCursor: string | null };
      setFlags((prev) => {
        const seen = new Set((prev ?? []).map((f) => f.id));
        return [...(prev ?? []), ...body.flags.filter((f) => !seen.has(f.id))];
      });
      setCursor(body.nextCursor);
    } catch {
      setError("Failed to load more flags");
    }
  };

  const resolve = async (id: string, next: "dismissed" | "actioned") => {
    setBusy(id);
    try {
      const res = await fetch(`/api/mod/dm-flags/${id}/resolve`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      // 409: someone else got there first; the row leaves the list either way.
      if (!res.ok && res.status !== 409) throw new Error();
      setFlags((prev) => prev?.filter((f) => f.id !== id) ?? prev);
      setError("");
    } catch {
      setError("Failed to update the flag.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div ref={root} className="flex-1 min-h-0 overflow-y-auto p-4">
      <div className="mb-3 flex items-center gap-1">
        {STATUSES.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              setFlags(null);
              setStatus(s.id);
            }}
            className={`rounded-md px-2.5 py-1 text-xs ${
              status === s.id
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>
      {error && <div className={`${ERROR_BANNER} mb-3`}>{error}</div>}
      {flags === null && !error && <p className="py-8 text-center text-xs text-(--text-muted)">Loading…</p>}
      {flags?.length === 0 && (
        <p className="py-8 text-center text-xs text-(--text-muted)">Nothing here.</p>
      )}
      <div className="flex flex-col gap-2">
        {flags?.map((f) => {
          const expanded = openId === f.id;
          return (
            <div key={f.id} className="rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
              <button
                type="button"
                onClick={() => setOpenId(expanded ? null : f.id)}
                className="flex w-full items-start gap-2 text-left"
                aria-expanded={expanded}
              >
                <span className="mt-0.5 text-(--text-muted)">
                  {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={ACCENT_TAG}>{SOURCE_LABEL[f.source] ?? f.source}</span>
                    {f.labels.map((l) => (
                      <span key={l} className="rounded-md bg-(--bg-3) px-1.5 py-0.5 text-[10px] text-(--text)">
                        {l}
                      </span>
                    ))}
                    <span className="text-[10px] text-(--text-muted)">score {f.score.toFixed(2)}</span>
                    <span className="ml-auto text-[11px] text-(--text-muted)">{relTime(f.createdAt)}</span>
                  </span>
                  <span className="mt-1.5 block break-words text-sm text-(--bright-text)">{f.excerpt}</span>
                  <span className="mt-1 block text-[11px] text-(--text-muted)">
                    From {f.sender ? `@${f.sender.username}` : "unknown"}
                    {f.reporter && ` · reported by @${f.reporter.username}`}
                  </span>
                </span>
              </button>

              {expanded && (
                <div className="mt-3 border-t border-(--border-4) pt-3">
                  <div className="flex flex-col gap-1">
                    {f.context.map((c) => (
                      <div
                        key={c.id}
                        className={`rounded-lg border px-2 py-1.5 text-xs ${
                          c.id === f.messageId
                            ? "border-(--border-2) bg-(--bg-3)"
                            : "border-transparent bg-(--bg-1)"
                        }`}
                      >
                        <span className="font-medium text-(--bright-text)">{c.username}</span>
                        <span className="ml-2 text-[10px] text-(--text-muted)">{relTime(c.createdAt)}</span>
                        <p className="mt-0.5 whitespace-pre-wrap break-words text-(--text)">{c.text}</p>
                      </div>
                    ))}
                  </div>
                  {f.imageUrl && (
                    <button
                      type="button"
                      onClick={() => setRevealed((prev) => new Set(prev).add(f.id))}
                      aria-label="Reveal image"
                      title="Click to reveal"
                      className="mt-2 block overflow-hidden rounded-lg border border-(--border-4)"
                    >
                      <img
                        src={mediaUrl(f.imageUrl)}
                        alt="Flagged attachment"
                        className={`max-h-64 max-w-full object-contain ${revealed.has(f.id) ? "" : "blur-xl"}`}
                      />
                    </button>
                  )}
                  {f.status !== "open" && (
                    <p className="mt-2 text-[11px] text-(--text-muted)">
                      {f.status === "dismissed" ? "Dismissed" : "Actioned"}
                      {f.reviewedBy && ` by ${f.reviewedBy}`}
                      {f.reviewedAt && ` · ${relTime(f.reviewedAt)}`}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {f.sender && (
                  <button
                    type="button"
                    onClick={() => openUser(f.sender!.username)}
                    className={`${btnDense(BTN_SECONDARY)} inline-flex items-center`}
                  >
                    Warn, mute or ban @{f.sender.username}
                  </button>
                )}
                {f.status === "open" && (
                  <>
                    <button
                      type="button"
                      disabled={busy === f.id}
                      onClick={() => void resolve(f.id, "dismissed")}
                      className={`${btnDense(BTN_SECONDARY)} inline-flex items-center gap-1.5`}
                    >
                      <X size={14} /> Dismiss
                    </button>
                    <button
                      type="button"
                      disabled={busy === f.id}
                      onClick={() => void resolve(f.id, "actioned")}
                      className={`${btnDense(BTN_SECONDARY)} inline-flex items-center gap-1.5`}
                    >
                      <Check size={14} /> Mark actioned
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {cursor && (
        <button type="button" onClick={() => void more()} className={`${BTN_SECONDARY} mx-auto mt-3 block`}>
          Load more
        </button>
      )}
    </div>
  );
}
