import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { formatMinutes } from "../../lib/duration";
import {
  CATEGORIES,
  FILTER_CATS,
  activityUrl,
  clock,
  dayLabel,
  describe,
  groupLabel,
  hourGrid,
  isoDay,
  withDayHeaders,
  type ActivityEntry,
  type ActivityGroup,
  type Visit,
} from "../../lib/staffActivity";
import { CatIcon, LOAD_MORE, type FeedQuery } from "./ActivityFeed";

type Top = { label: string; n: number };
interface Summary {
  totals: Record<string, number>;
  tops: { channels: Top[]; sites: Top[]; media: Top[]; games: Top[]; profiles: Top[] };
  flagged: number;
  visits7d: [string, string][];
}

const CARD = "rounded-xl border border-(--border-4) bg-(--bg-2) p-3";
const LABEL = "mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)";

const hourName = (h: number) => new Date(2000, 0, 1, h % 24).toLocaleTimeString([], { hour: "numeric" });

function cellTone(minutes: number) {
  if (minutes <= 0) return "bg-(--bg-3)";
  if (minutes < 15) return "bg-(--accent)/25";
  if (minutes < 40) return "bg-(--accent)/50";
  return "bg-(--accent)";
}

function ActivitySummary({
  authHeaders,
  user,
  onJumpDay,
}: {
  authHeaders: Record<string, string>;
  user: string;
  onJumpDay: (day: string) => void;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    fetch(activityUrl("/api/mod/activity/summary", { user }), { headers: authHeaders })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't load the summary");
        if (!stale) setSummary(data);
      })
      .catch((e) => {
        if (!stale) setError(e instanceof Error ? e.message : "Couldn't load the summary");
      });
    return () => {
      stale = true;
    };
  }, [authHeaders, user]);

  const grid = useMemo(() => (summary ? hourGrid(summary.visits7d) : []), [summary]);

  if (error) {
    return <div className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>;
  }
  if (!summary) return <div className="m-3 h-40 animate-pulse rounded-xl bg-(--bg-2)" />;

  const week = grid.reduce((sum, row) => sum + row.total, 0);
  const byHour = Array.from({ length: 24 }, (_, h) => grid.reduce((sum, row) => sum + row.cells[h], 0));
  const peak = byHour.reduce(
    (best, _, h) => {
      const sum = byHour[h] + byHour[(h + 1) % 24] + byHour[(h + 2) % 24];
      return sum > best.sum ? { h, sum } : best;
    },
    { h: 0, sum: 0 },
  );
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const visitsToday = summary.visits7d.filter(([, end]) => Date.parse(end) >= today.getTime()).length;
  const tops: [string, Top[], boolean][] = [
    ["Channels", summary.tops.channels, false],
    ["Sites", summary.tops.sites, true],
    ["Media", summary.tops.media, true],
    ["Games", summary.tops.games, true],
    ["Profiles viewed", summary.tops.profiles, false],
  ];

  return (
    <div className="space-y-2 p-3">
      <div className="grid gap-2 @3xl:grid-cols-3">
        <div className={CARD}>
          <span className={LABEL}>Today</span>
          <p className="text-base font-semibold text-(--bright-text)">{formatMinutes(grid[0]?.total ?? 0)} online</p>
          <p className="text-[11px] text-(--text-muted)">
            {visitsToday} {visitsToday === 1 ? "visit" : "visits"}
          </p>
        </div>
        <div className={CARD}>
          <span className={LABEL}>Last 7 days</span>
          <p className="text-base font-semibold text-(--bright-text)">{formatMinutes(week)} online</p>
          <p className="text-[11px] text-(--text-muted)">
            ~{formatMinutes(week / 7)} a day
            {peak.sum > 0 && ` · usually ${hourName(peak.h)}–${hourName(peak.h + 3)}`}
          </p>
        </div>
        <div className={CARD}>
          <span className={LABEL}>This week</span>
          <p className="text-base font-semibold text-(--bright-text)">
            {(summary.totals.messages ?? 0).toLocaleString()} messages
          </p>
          <p className={`text-[11px] ${summary.flagged ? "text-amber-400" : "text-(--text-muted)"}`}>
            {summary.flagged ? `${summary.flagged} flagged` : "Nothing flagged"}
          </p>
        </div>
      </div>

      {tops.some(([, list]) => list.length > 0) && (
        <div className={`${CARD} space-y-1.5`}>
          <span className={LABEL}>Top this week</span>
          {tops.map(
            ([label, list, timed]) =>
              list.length > 0 && (
                <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
                  <span className="w-24 shrink-0 text-[11px] text-(--text-muted)">{label}</span>
                  {list.slice(0, 3).map((t) => (
                    <span key={t.label} className="min-w-0 max-w-full truncate text-(--text)">
                      {t.label}{" "}
                      <span className="text-(--text-muted)">{timed ? formatMinutes(t.n / 60_000) : `×${t.n}`}</span>
                    </span>
                  ))}
                </div>
              ),
          )}
        </div>
      )}

      <div className={CARD}>
        <div className="mb-1 flex items-baseline">
          <span className={`${LABEL} mb-0 flex-1`}>Active hours</span>
          <span className="text-[10px] text-(--text-muted)">Click a day to jump to it</span>
        </div>
        <div className="space-y-1">
          {grid.map((row) => (
            <button
              key={row.start}
              type="button"
              onClick={() => onJumpDay(isoDay(new Date(row.start)))}
              className="flex w-full items-center gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-(--bg-3)"
            >
              <span className="w-20 shrink-0 truncate text-[11px] text-(--text-muted)">
                {dayLabel(new Date(row.start).toISOString())}
              </span>
              <span className="flex min-w-0 flex-1 gap-px">
                {row.cells.map((minutes, h) => (
                  <span
                    key={h}
                    title={`${hourName(h)} · ${formatMinutes(minutes)}`}
                    className={`h-3 flex-1 rounded-sm ${cellTone(minutes)}`}
                  />
                ))}
              </span>
              <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-(--text-muted)">
                {formatMinutes(row.total)}
              </span>
            </button>
          ))}
          <div className="flex gap-2 px-1 text-[10px] text-(--text-muted)">
            <span className="w-20 shrink-0" />
            <span className="flex flex-1 justify-between">
              <span>{hourName(0)}</span>
              <span>{hourName(6)}</span>
              <span>{hourName(12)}</span>
              <span>{hourName(18)}</span>
              <span>{hourName(23)}</span>
            </span>
            <span className="w-10 shrink-0" />
          </div>
        </div>
      </div>
    </div>
  );
}

function GroupRows({
  authHeaders,
  user,
  group,
}: {
  authHeaders: Record<string, string>;
  user: string;
  group: ActivityGroup;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ActivityEntry[] | null>(null);
  const [error, setError] = useState("");

  const toggle = async () => {
    setOpen((v) => !v);
    if (rows) return;
    try {
      const res = await fetch(
        activityUrl("/api/mod/activity", { user, after: group.firstId - 1, before: group.lastId + 1 }),
        { headers: authHeaders },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load these");
      setRows([...data.entries].reverse());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load these");
    }
  };

  const span = clock(group.start) === clock(group.end) ? clock(group.start) : `${clock(group.start)}–${clock(group.end)}`;
  return (
    <li className={`rounded-md ${group.match ? "bg-(--accent)/10" : ""}`}>
      <button
        type="button"
        onClick={() => void toggle()}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
      >
        <span className="w-28 shrink-0 text-[11px] tabular-nums text-(--text-muted)">{span}</span>
        <CatIcon cat={group.cat} action={Object.keys(group.actions)[0] ?? ""} flagged={group.flagged} />
        <span className={`min-w-0 flex-1 truncate ${group.flagged ? "text-amber-400" : ""}`}>{groupLabel(group)}</span>
        {open ? <ChevronDown size={14} className="shrink-0 text-(--text-muted)" /> : <ChevronRight size={14} className="shrink-0 text-(--text-muted)" />}
      </button>
      {open && (
        <ul className="mb-1 ml-[7.5rem] border-l border-(--border-4) pl-2">
          {error && <li className="text-[11px] text-rose-400">{error}</li>}
          {!rows && !error && <li className="py-1 text-[11px] text-(--text-muted)">Loading…</li>}
          {rows?.map((row) => (
            <li key={row.id} className="flex gap-2 py-0.5 text-[11px] text-(--text)" title={new Date(row.at).toLocaleString()}>
              <span className="w-16 shrink-0 tabular-nums text-(--text-muted)">{clock(row.at, true)}</span>
              <span className="min-w-0 flex-1 truncate">{describe(row)}</span>
            </li>
          ))}
          {rows && rows.length < group.n && (
            <li className="py-0.5 text-[11px] text-(--text-muted)">
              First {rows.length} of {group.n}. The timeline view has the rest.
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function VisitRow({
  authHeaders,
  user,
  visit,
  defaultOpen,
}: {
  authHeaders: Record<string, string>;
  user: string;
  visit: Visit;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const minutes = (Date.parse(visit.end) - Date.parse(visit.start)) / 60_000;
  const flagged = visit.groups.filter((g) => g.flagged).length;
  const counts = FILTER_CATS.filter((c) => visit.counts[c]);
  return (
    <li className="rounded-xl border border-(--border-4) bg-(--bg-2)">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 text-left text-xs transition-colors hover:bg-(--bg-3)"
      >
        {open ? <ChevronDown size={14} className="shrink-0 text-(--text-muted)" /> : <ChevronRight size={14} className="shrink-0 text-(--text-muted)" />}
        <span className="font-semibold tabular-nums text-(--bright-text)">
          {visit.estimated && "≈ "}
          {clock(visit.start)}–{visit.live ? "now" : clock(visit.end)}
        </span>
        {visit.live && (
          <span className="rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)">Live</span>
        )}
        <span className="text-[11px] text-(--text-muted)">{formatMinutes(minutes)}</span>
        <span className="flex items-center gap-2">
          {counts.map((c) => {
            const Icon = CATEGORIES[c].icon;
            return (
              <span key={c} className="flex items-center gap-0.5 text-[11px] text-(--text-muted)" title={CATEGORIES[c].label}>
                <Icon size={12} />
                {visit.counts[c]}
              </span>
            );
          })}
        </span>
        {flagged > 0 && <span className="text-[11px] text-amber-400">{flagged} flagged</span>}
        <span className="min-w-0 flex-1 basis-48 truncate text-[11px] text-(--text)">{visit.top.join(" · ")}</span>
        {visit.estimated && (
          <span className="text-[10px] text-(--text-muted)" title="No offline marker: split on a 30 minute gap">
            estimated
          </span>
        )}
        {visit.partial && <span className="text-[10px] text-(--text-muted)">continues in older</span>}
      </button>
      {open && (
        <ul className="space-y-0.5 border-t border-(--border-4) p-1.5">
          {visit.groups.length === 0 && (
            <li className="px-2 py-1.5 text-[11px] text-(--text-muted)">Online, but did nothing that writes a log row.</li>
          )}
          {visit.groups.map((g) => (
            <GroupRows key={`${g.firstId}-${g.lastId}`} authHeaders={authHeaders} user={user} group={g} />
          ))}
        </ul>
      )}
    </li>
  );
}

function VisitList({ authHeaders, query }: { authHeaders: Record<string, string>; query: FeedQuery }) {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = async (before?: number) => {
    setLoading(true);
    try {
      const res = await fetch(
        activityUrl("/api/mod/activity/visits", {
          user: query.user,
          cat: query.cat,
          q: query.q,
          until: query.until,
          before,
        }),
        { headers: authHeaders },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load visits");
      setVisits((prev) => (before === undefined ? data.visits : [...prev, ...data.visits]));
      setNext(data.next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load visits");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // Keyed on its query by the parent, so this runs once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const items = useMemo(
    () => withDayHeaders(visits.map((v) => ({ ...v, id: v.firstId, at: v.start })), Infinity),
    [visits],
  );

  return (
    <div className="px-3 pb-4">
      {error && <div className="mb-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>}
      <ul className="space-y-1.5">
        {items.map((item, i) =>
          item.type === "day" ? (
            <li key={item.key} className="px-1 pt-2 text-[10px] uppercase tracking-wide text-(--text-muted)">
              {item.label}
            </li>
          ) : item.type === "entry" ? (
            <VisitRow
              key={`${item.entry.start}-${item.entry.firstId}`}
              authHeaders={authHeaders}
              user={query.user}
              visit={item.entry}
              defaultOpen={i === 1 || !!query.cat || !!query.q}
            />
          ) : null,
        )}
      </ul>
      {!loading && !error && visits.length === 0 && (
        <p className="p-6 text-center text-xs text-(--text-muted)">
          {query.cat || query.q ? "No visits match." : "No visits logged yet."}
        </p>
      )}
      {next !== null && (
        <div className="pt-2">
          <button type="button" disabled={loading} onClick={() => void load(next)} className={LOAD_MORE}>
            {loading ? "Loading…" : "Load older visits"}
          </button>
        </div>
      )}
    </div>
  );
}

/** One person's activity as visits, under a 7-day summary. */
export default function ActivityVisits({
  authHeaders,
  query,
  onJumpDay,
}: {
  authHeaders: Record<string, string>;
  query: FeedQuery;
  onJumpDay: (day: string) => void;
}) {
  const queryKey = `${query.cat}|${query.q}|${query.until}`;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ActivitySummary authHeaders={authHeaders} user={query.user} onJumpDay={onJumpDay} />
      {query.until && (
        <p className="px-4 pt-3 text-[11px] text-(--text-muted)">
          Visits up to the end of {dayLabel(new Date(Date.parse(query.until) - 1).toISOString())}
        </p>
      )}
      <VisitList key={queryKey} authHeaders={authHeaders} query={query} />
    </div>
  );
}
