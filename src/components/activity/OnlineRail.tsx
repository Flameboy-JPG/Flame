import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { mediaUrl } from "../../lib/assetUrl";
import StillImg from "../StillImg";
import { relTime } from "../../lib/duration";
import type { ActivityKind } from "../../lib/activity";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";
import { KindIcon } from "../ActivityBadge";

interface OnlineUser {
  id: string;
  username: string;
  display: string;
  pfp: string;
  idle: boolean;
  status: { kind: ActivityKind; title: string; subtitle?: string; at: string } | null;
}

const POLL_MS = 30_000;
// Past this the list is a wall nobody reads; the filter narrows it instead.
const MAX_ROWS = 150;

const FIELD =
  "h-8 w-full min-w-0 rounded-lg border border-(--border-4) bg-(--bg-2) px-2 text-xs text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)";

export default function OnlineRail({
  authHeaders,
  selected,
  onSelect,
}: {
  authHeaders: Record<string, string>;
  selected: string;
  onSelect: (username: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<{ count: number; users: OnlineUser[] } | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const lastBody = useRef("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/mod/online", { headers: authHeaders });
      const text = await res.text();
      if (!res.ok) throw new Error(JSON.parse(text).error || "Couldn't load who is online");
      setError("");
      // An unchanged list keeps its old object, so the rows don't re-render.
      if (text === lastBody.current) return;
      lastBody.current = text;
      setData(JSON.parse(text));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load who is online");
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);
  useVisiblePoll(() => void load(), POLL_MS, rootRef);

  const shown = useMemo(() => {
    const needle = filter.trim().replace(/^@/, "").toLowerCase();
    const users = data?.users ?? [];
    const matches = needle
      ? users.filter((u) =>
          [u.username, u.display, u.status?.title, u.status?.subtitle].some((v) => v?.toLowerCase().includes(needle)),
        )
      : users;
    return { total: matches.length, rows: matches.slice(0, MAX_ROWS) };
  }, [data, filter]);

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 pt-3">
        <p className="flex-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
          Online{data ? ` · ${data.count.toLocaleString()}` : ""}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh who is online"
          title="Refresh who is online"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        </button>
      </div>
      <div className="px-3 pb-2">
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            // Nobody online matches: treat it as a username, for tracing someone offline.
            if (e.key === "Enter" && filter.trim() && shown.total === 0) onSelect(filter.trim().replace(/^@/, ""));
          }}
          placeholder="Name, site, game… (Enter for @user)"
          aria-label="Filter who is online"
          className={FIELD}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {error && (
          <div className="mx-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>
        )}
        <ul className="space-y-0.5">
          {shown.rows.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                onClick={() => onSelect(u.username)}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-(--bg-3) hover:text-(--bright-text) ${
                  selected.toLowerCase() === u.username.toLowerCase() ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text)"
                }`}
              >
                <span className="relative shrink-0">
                  <StillImg src={mediaUrl(u.pfp)} alt="" loading="lazy" decoding="async" className="h-7 w-7 rounded-full object-cover" />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-(--bg-1) ${
                      u.idle ? "bg-amber-500" : "bg-emerald-500"
                    }`}
                  />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{u.display || u.username}</span>
                  {u.status ? (
                    <span className="flex min-w-0 items-center gap-1 text-[11px] text-(--text-muted)">
                      <KindIcon kind={u.status.kind} />
                      <span className="min-w-0 truncate">
                        {u.status.subtitle ? `${u.status.title} — ${u.status.subtitle}` : u.status.title}
                      </span>
                      <span className="shrink-0">· {relTime(u.status.at)}</span>
                    </span>
                  ) : (
                    <span className="block truncate text-[11px] text-(--text-muted)">
                      @{u.username}
                      {u.idle ? " · idle" : ""}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {data && shown.total === 0 && (
          <p className="px-2 py-4 text-center text-xs text-(--text-muted)">
            {filter.trim() ? "Nobody online matches. Press Enter to open them anyway." : "Nobody is online."}
          </p>
        )}
        {shown.total > shown.rows.length && (
          <p className="px-2 py-2 text-center text-[11px] text-(--text-muted)">
            {(shown.total - shown.rows.length).toLocaleString()} more. Narrow the filter.
          </p>
        )}
      </div>
    </div>
  );
}
