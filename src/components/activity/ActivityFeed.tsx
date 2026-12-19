import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import { mediaUrl } from "../../lib/assetUrl";
import StillImg from "../StillImg";
import {
  CATEGORIES,
  activityUrl,
  clock,
  describe,
  parseDetail,
  withDayHeaders,
  type ActivityCat,
  type ActivityEntry,
} from "../../lib/staffActivity";
import { formatMinutes } from "../../lib/duration";
import { useVisiblePoll } from "../../hooks/useVisiblePoll";

export type Person = { username: string; display: string; pfp: string };

export interface FeedQuery {
  user: string;
  cat: string;
  q: string;
  until: string;
}

// The everyone feed changes fast and is what staff watch live; one person's
// timeline can wait a little longer between polls.
const SITE_POLL_MS = 5_000;
const USER_POLL_MS = 10_000;
const MAX_ROWS = 500;
const GAP_MS = 30 * 60_000;

export const LOAD_MORE =
  "h-8 w-full rounded-lg border border-(--border-4) bg-(--bg-2) text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:pointer-events-none disabled:opacity-50";

export function CatIcon({ cat, action, flagged }: { cat?: ActivityCat; action: string; flagged?: boolean }) {
  const Icon = CATEGORIES[cat ?? "other"].icon;
  const tone = flagged
    ? "text-amber-400"
    : action.startsWith("auth.")
      ? "text-emerald-400"
      : cat === "app" || cat === "presence" || cat === "other"
        ? "text-(--text-muted)"
        : "text-(--accent)";
  return <Icon size={14} className={`shrink-0 ${tone}`} />;
}

const Row = memo(function Row({
  entry,
  person,
  showUser,
  seconds,
  onSelectUser,
}: {
  entry: ActivityEntry;
  person?: Person;
  showUser: boolean;
  seconds: boolean;
  onSelectUser: (username: string) => void;
}) {
  const params = entry.action === "status" ? null : parseDetail(entry.detail);
  return (
    <details className="group rounded-md hover:bg-(--bg-2)">
      <summary className={`flex cursor-pointer list-none items-center gap-2 ${__FERN__ ? "px-3" : "px-2"} py-1.5 text-xs text-(--text)`}>
        <time className="w-16 shrink-0 text-[11px] tabular-nums text-(--text-muted)" title={new Date(entry.at).toLocaleString()}>
          {clock(entry.at, seconds)}
        </time>
        <CatIcon cat={entry.cat} action={entry.action} flagged={entry.flagged} />
        {showUser && person && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              onSelectUser(person.username);
            }}
            className="flex shrink-0 items-center gap-1.5 font-semibold text-(--bright-text) hover:underline"
          >
            <StillImg src={mediaUrl(person.pfp)} alt="" loading="lazy" decoding="async" className="h-5 w-5 rounded-full object-cover" />@{person.username}
          </button>
        )}
        <span className={`min-w-0 flex-1 truncate ${entry.flagged ? "text-amber-400" : ""}`}>{describe(entry)}</span>
      </summary>
      <dl className="mb-1 ml-[4.5rem] space-y-0.5 px-2 pb-1.5 text-[11px] text-(--text-muted)">
        <div className="flex gap-2">
          <dt className="shrink-0">When</dt>
          <dd className="min-w-0 break-words text-(--text)">{new Date(entry.at).toLocaleString()}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="shrink-0">Action</dt>
          <dd className="min-w-0 break-all font-mono text-(--text)">{entry.action}</dd>
        </div>
        {params &&
          Object.entries(params).map(([key, value]) => (
            <div key={key} className="flex gap-2">
              <dt className="shrink-0">{key}</dt>
              <dd className="min-w-0 break-all font-mono text-(--text)">{String(value)}</dd>
            </div>
          ))}
      </dl>
    </details>
  );
});

/**
 * The flat log: everyone's as a live feed, or one person's timeline. Keyed
 * by its query in the parent, so a filter change starts it fresh.
 */
export default function ActivityFeed({
  authHeaders,
  query,
  paused,
  onSelectUser,
}: {
  authHeaders: Record<string, string>;
  query: FeedQuery;
  paused: boolean;
  onSelectUser: (username: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [people, setPeople] = useState<Record<string, Person>>({});
  const [next, setNext] = useState<number | null>(null);
  const [scannedTo, setScannedTo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [queued, setQueued] = useState<ActivityEntry[]>([]);
  const latest = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const fetchPage = useCallback(
    async (cursor: { before?: number; after?: number }) => {
      const res = await fetch(
        activityUrl("/api/mod/activity", {
          user: query.user,
          cat: query.cat,
          q: query.q,
          until: cursor.after ? undefined : query.until,
          ...cursor,
        }),
        { headers: authHeaders },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load activity");
      return data as {
        entries: ActivityEntry[];
        users: Record<string, Person>;
        next: number | null;
        latest: number;
        gap: boolean;
        scannedTo: string | null;
      };
    },
    [authHeaders, query],
  );

  const loadOlder = useCallback(
    async (before?: number) => {
      setLoading(true);
      try {
        const data = await fetchPage({ before });
        if (!alive.current) return;
        if (before === undefined) latest.current = data.latest;
        setPeople((prev) => ({ ...prev, ...data.users }));
        setEntries((prev) => (before === undefined ? data.entries : [...prev, ...data.entries]));
        setNext(data.next);
        setScannedTo(data.scannedTo);
        setError("");
      } catch (e) {
        if (alive.current) setError(e instanceof Error ? e.message : "Couldn't load activity");
      } finally {
        if (alive.current) setLoading(false);
      }
    },
    [fetchPage],
  );

  useEffect(() => {
    void loadOlder();
  }, [loadOlder]);

  const poll = useCallback(async () => {
    if (!latest.current) return;
    try {
      const data = await fetchPage({ after: latest.current });
      if (!alive.current) return;
      latest.current = data.latest;
      if (data.gap) return void loadOlder();
      if (!data.entries.length) return;
      setPeople((prev) => ({ ...prev, ...data.users }));
      // New rows only slide in while the list is at the top; otherwise they
      // wait behind the pill so what staff are reading doesn't move.
      if ((listRef.current?.scrollTop ?? 0) < 40) {
        setEntries((prev) => [...data.entries, ...prev].slice(0, MAX_ROWS));
      } else {
        setQueued((prev) => [...data.entries, ...prev]);
      }
    } catch {
      // The next tick tries again.
    }
  }, [fetchPage, loadOlder]);

  // A jump to a past date is history, not a live view.
  useVisiblePoll(() => void poll(), paused || query.until ? null : query.user ? USER_POLL_MS : SITE_POLL_MS, rootRef);

  const showQueued = () => {
    setEntries((prev) => [...queued, ...prev].slice(0, MAX_ROWS));
    setQueued([]);
    listRef.current?.scrollTo({ top: 0 });
  };

  const items = useMemo(() => withDayHeaders(entries, GAP_MS), [entries]);
  const siteWide = !query.user;

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col">
      {queued.length > 0 && (
        <button
          type="button"
          onClick={showQueued}
          className="absolute left-1/2 top-2 z-10 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-chip bg-(--accent) px-3 text-xs font-semibold text-black shadow-2xl hover:brightness-110"
        >
          <ArrowUp size={14} /> {queued.length} new
        </button>
      )}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {error && (
          <div className="m-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>
        )}
        {items.map((item) =>
          item.type === "day" ? (
            <p
              key={item.key}
              // A strip of the page's own color is a second coat of it under
              // glass, where every surface is see-through: it showed as a dark
              // square band. The look floats the day as a solid pill instead.
              className={
                __FERN__
                  ? "sticky top-2 z-[1] mx-1 mb-1 mt-3 w-fit rounded-chip bg-(--bg-3-base) px-2.5 py-1 text-[10px] font-medium uppercase tracking-wide text-(--text-muted)"
                  : "sticky top-0 z-[1] bg-(--bg-1) px-2 pb-1 pt-3 text-[10px] uppercase tracking-wide text-(--text-muted)"
              }
            >
              {item.label}
            </p>
          ) : item.type === "gap" ? (
            <p key={item.key} className="flex items-center gap-2 px-2 py-1 text-[11px] text-(--text-muted)">
              <span className="h-px flex-1 bg-(--border-4)" />
              {formatMinutes(item.minutes)} without activity
              <span className="h-px flex-1 bg-(--border-4)" />
            </p>
          ) : (
            <Row
              key={item.key}
              entry={item.entry}
              person={item.entry.userId ? people[item.entry.userId] : undefined}
              showUser={siteWide}
              seconds={siteWide}
              onSelectUser={onSelectUser}
            />
          ),
        )}
        {!loading && !error && entries.length === 0 && (
          <p className="p-6 text-center text-xs text-(--text-muted)">
            {scannedTo
              ? `Nothing matches back to ${new Date(scannedTo).toLocaleString()}.`
              : query.cat || query.q
                ? "Nothing matches."
                : "Nothing logged yet."}
          </p>
        )}
        {next !== null && (
          <div className="px-2 pt-2">
            {scannedTo && entries.length > 0 && (
              <p className="mb-1.5 text-center text-[11px] text-(--text-muted)">
                Searched back to {new Date(scannedTo).toLocaleString()}.
              </p>
            )}
            <button type="button" disabled={loading} onClick={() => void loadOlder(next)} className={LOAD_MORE}>
              {loading ? "Loading…" : scannedTo ? "Search older" : "Load older"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
