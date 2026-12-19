import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Check, Lock } from "lucide-react";
import {
  lastPollFrame,
  pollRefetchDelay,
  totalIsEnough,
  type PollFrame,
} from "../lib/pollRefresh";

export interface PollView {
  id: string;
  question: string;
  options: string[];
  closed: boolean;
  createdBy: string;
  totalVotes: number;
  myVote: number | null;
  /** Null while results are still hidden — the server withholds the split
   * until you've voted, so there is nothing to reveal client-side. */
  counts: number[] | null;
}

/**
 * A poll attached to a chat message.
 *
 * State is fetched rather than embedded in the message row: votes keep moving
 * after the message is written, and every viewer sees a different version of
 * the same poll (results are hidden until you vote). A snapshot in the message
 * could only ever be right for one person at one instant.
 */
export default function PollCard({
  pollId,
  authHeaders,
  canManage,
  refreshKey,
}: {
  pollId: string;
  /** Auth headers only — Content-Type is added per-request below, since the
   * caller's object is shared with GET paths that shouldn't carry it. */
  authHeaders: Record<string, string>;
  /** Whether the viewer may close this poll (creator, or MANAGE_POLLS). */
  canManage?: boolean;
  /** Bumped by the parent when a poll_update arrives for this poll. */
  refreshKey?: number;
}) {
  const [poll, setPoll] = useState<PollView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The frame that was current when the fetch behind `poll` started. A frame
  // newer than this one is newer than what that fetch returned.
  const [baseFrame, setBaseFrame] = useState<PollFrame | undefined>(undefined);

  const load = useCallback(async () => {
    const base = lastPollFrame(pollId);
    try {
      const res = await fetch(`/api/polls/${pollId}`, {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error("Poll unavailable");
      setPoll(await res.json());
      setBaseFrame(base);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Poll unavailable");
    }
  }, [pollId, authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  const pollRef = useRef<PollView | null>(null);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  // A poll_update reaches every card in the room at the same instant, and
  // refetching on the spot made one vote a burst of one request per open chat
  // tab. Each card now waits a random moment, and one pending refetch covers
  // every update that lands before it fires; a sooner one (the poll just
  // closed) replaces a later one.
  const seenKey = useRef(refreshKey);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dueAt = useRef(0);
  useEffect(() => {
    if (refreshKey === seenKey.current) return;
    seenKey.current = refreshKey;
    const delay = pollRefetchDelay(pollRef.current, lastPollFrame(pollId));
    const at = Date.now() + delay;
    if (timer.current && dueAt.current <= at) return;
    if (timer.current) clearTimeout(timer.current);
    dueAt.current = at;
    timer.current = setTimeout(() => {
      timer.current = null;
      void load();
    }, delay);
  }, [refreshKey, pollId, load]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const vote = async (idx: number) => {
    if (busy || !poll || poll.closed) return;
    // Clicking your current choice is a no-op rather than a toggle-off: there
    // is no "no vote" state to return to once you've participated.
    if (poll.myVote === idx) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/polls/${pollId}/vote`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ option: idx }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error || "Couldn't record your vote");
      }
      const base = lastPollFrame(pollId);
      setPoll(await res.json());
      setBaseFrame(base);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't record your vote");
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/polls/${pollId}/close`, {
        method: "POST",
        headers: authHeaders,
      });
      if (res.ok) {
        const base = lastPollFrame(pollId);
        setPoll(await res.json());
        setBaseFrame(base);
      }
    } finally {
      setBusy(false);
    }
  };

  if (error && !poll) {
    return (
      <div className="mt-1 max-w-md rounded-xl border border-(--border-4) bg-(--bg-1) px-3 py-2 text-xs text-(--text-muted)">
        {error}
      </div>
    );
  }
  if (!poll) {
    return (
      <div className="mt-1 max-w-md rounded-xl border border-(--border-4) bg-(--bg-1) px-3 py-2 text-xs text-(--text-muted)">
        Loading poll…
      </div>
    );
  }

  const revealed = poll.counts != null;
  // The frame that bumped refreshKey. Read during render on purpose: the bump
  // is what re-renders this card, so this is always the frame that caused it.
  const frame = lastPollFrame(pollId);
  const total =
    frame !== baseFrame && totalIsEnough(poll, frame) ? (frame?.totalVotes ?? poll.totalVotes) : poll.totalVotes;

  return (
    <div className="mt-1 max-w-md rounded-xl border border-(--border-4) bg-(--bg-1) p-3">
      <div className="mb-2 flex items-start justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-(--bright-text)">
          <BarChart3 size={13} className="shrink-0 text-(--accent)" />
          {poll.question}
        </span>
        {poll.closed && (
          <span className="flex shrink-0 items-center gap-1 rounded-md bg-(--bg-2) px-1.5 py-0.5 text-[10px] text-(--text-muted)">
            <Lock size={9} /> Closed
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1">
        {poll.options.map((label, i) => {
          const count = poll.counts?.[i] ?? 0;
          const pct =
            revealed && poll.totalVotes > 0
              ? Math.round((count / poll.totalVotes) * 100)
              : 0;
          const mine = poll.myVote === i;
          const interactive = !poll.closed && !mine;

          return (
            <button
              key={i}
              type="button"
              disabled={!interactive || busy}
              onClick={() => void vote(i)}
              className={`relative w-full overflow-hidden rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                mine
                  ? "border-(--accent)/50 text-(--bright-text)"
                  : "border-(--border-4) text-(--text)"
              } ${interactive && !busy ? "hover:bg-(--bg-2)" : ""} ${
                interactive ? "cursor-pointer" : "cursor-default"
              }`}
            >
              {/* Fill sits behind the label so the bar reads as part of the row
                  rather than a separate track underneath it. */}
              {revealed && (
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-0 left-0 ${
                    mine ? "bg-(--accent)/20" : "bg-(--bg-2)"
                  }`}
                  style={{ width: `${pct}%` }}
                />
              )}
              <span className="relative flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5">
                  {mine && (
                    <Check size={11} className="shrink-0 text-(--accent)" />
                  )}
                  <span className="truncate">{label}</span>
                </span>
                {revealed && (
                  <span className="shrink-0 tabular-nums text-(--text-muted)">
                    {pct}% · {count}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-(--text-muted)">
        <span>
          {total} {total === 1 ? "vote" : "votes"}
          {!revealed && " · vote to see results"}
          {revealed && !poll.closed && " · click to change"}
        </span>
        {canManage && !poll.closed && (
          <button
            type="button"
            onClick={() => void close()}
            disabled={busy}
            className="rounded-md px-1.5 py-0.5 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
          >
            End poll
          </button>
        )}
      </div>

      {error && <p className="mt-1.5 text-[11px] text-rose-400">{error}</p>}
    </div>
  );
}
