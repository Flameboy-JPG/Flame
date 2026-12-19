// Turns a user's raw activity rows into what the staff activity console
// shows: a category per row, visits (one sitting on the site), folded groups
// inside a visit, and a 7-day summary. Pure functions over rows, so the
// grouping rules are tested without a database.

export const ACTIVITY_CATS = [
  "chat",
  "sites",
  "media",
  "games",
  "social",
  "shop",
  "account",
  "safety",
  "app",
  "presence",
  "other",
] as const;
export type ActivityCat = (typeof ACTIVITY_CATS)[number];
/** The categories staff can filter by; app pages and offline markers are context. */
export const FILTER_CATS: ActivityCat[] = [
  "chat",
  "sites",
  "media",
  "games",
  "social",
  "shop",
  "account",
  "safety",
];

export type ActivityRow = { id: number; action: string; detail: string | null; at: string };

const VISIT_GAP_MS = 30 * 60_000;
const FOLD_GAP_MS = 10 * 60_000;
// The per-minute tick notices someone online up to a minute late, and under
// load timers fire later still, so a visit window starts well before it to
// take in what they did first.
const VISIT_LEAD_MS = 5 * 60_000;
const MAX_GROUP_TITLES = 6;
const MAX_TOPS = 5;

const ROUTE_CATS: Record<string, ActivityCat> = {
  chat: "chat",
  polls: "chat",
  music: "media",
  playlists: "media",
  party: "media",
  emulator: "games",
  saves: "games",
  cloud: "games",
  friends: "social",
  blocks: "social",
  voice: "social",
  shop: "shop",
  wallet: "shop",
  billing: "shop",
  badges: "shop",
  mod: "safety",
  roles: "safety",
  appeals: "safety",
  auth: "account",
  users: "account",
  presence: "account",
  me: "account",
  push: "account",
};

// Worth a second look when tracing someone: removing evidence, moving value
// to another account, hiding from friends, or reporting someone.
const FLAGGED = new Set([
  "DELETE /api/chat/messages/:id",
  "POST /api/shop/gift",
  "POST /api/wallet/gift",
  "POST /api/presence/scope",
]);

export const MESSAGE_ACTION = "POST /api/chat/channels/:name/messages";
export const PROFILE_VIEW_ACTION = "POST /api/users/:username/view";

export function parseDetail(detail: string | null): Record<string, string> {
  if (!detail) return {};
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// A proxied site is reported by hostname; app pages are short phrases.
const isHostname = (title: string | undefined) => !!title && title.includes(".") && !title.includes(" ");

export function categoryOf(action: string, detail: string | null): { cat: ActivityCat; flagged: boolean } {
  if (action === "presence.offline") return { cat: "presence", flagged: false };
  if (action.startsWith("auth.")) return { cat: "account", flagged: false };
  if (action === "status") {
    const d = parseDetail(detail);
    if (d.kind === "game") return { cat: "games", flagged: false };
    if (d.kind === "music" || d.kind === "movie" || d.kind === "youtube") return { cat: "media", flagged: false };
    return { cat: isHostname(d.title) ? "sites" : "app", flagged: false };
  }
  if (action === PROFILE_VIEW_ACTION) return { cat: "social", flagged: false };
  const segment = /^[A-Z]+ \/api\/([^/]+)/.exec(action)?.[1] ?? "";
  const cat = ROUTE_CATS[segment] ?? "other";
  return { cat, flagged: cat === "safety" || FLAGGED.has(action) };
}

type RowInfo = { cat: ActivityCat; flagged: boolean; d: Record<string, string> };
const rowInfo = new WeakMap<ActivityRow, RowInfo>();

// Sessionizing, folding, dwell and the summary each ask the same questions of
// every row; with tens of thousands of rows, parse each one once.
function info(row: ActivityRow): RowInfo {
  let hit = rowInfo.get(row);
  if (!hit) {
    hit = { ...categoryOf(row.action, row.detail), d: parseDetail(row.detail) };
    rowInfo.set(row, hit);
  }
  return hit;
}

export type ActivityGroup = {
  cat: ActivityCat;
  place: string | null;
  firstId: number;
  lastId: number;
  start: string;
  end: string;
  n: number;
  actions: Record<string, number>;
  titles: string[];
  flagged: boolean;
  match?: boolean;
};

export type Visit = {
  start: string;
  end: string;
  live: boolean;
  estimated: boolean;
  partial?: boolean;
  firstId: number;
  lastId: number;
  counts: Partial<Record<ActivityCat, number>>;
  top: string[];
  groups: ActivityGroup[];
};

/** A visit before it is described: its window and the rows inside it. */
export type RawVisit = {
  start: string;
  end: string;
  live: boolean;
  estimated: boolean;
  markerId: number | null;
  rows: ActivityRow[];
};

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (at: string) => new Date(at).getTime();

/**
 * Splits rows (oldest first) into visits. A `presence.offline` marker carries
 * the whole time someone was online, so a visit with no rows (reading chat
 * without a word) still shows at its real length. Rows no marker covers, from
 * before markers existed or a visit a restart cut short, are split on 30
 * minute gaps and marked estimated.
 */
export function sessionize(rows: ActivityRow[], liveSince: string | null, now: number): RawVisit[] {
  const windows: RawVisit[] = [];
  const loose: ActivityRow[] = [];
  for (const row of rows) {
    if (row.action !== "presence.offline") continue;
    const since = info(row).d.since;
    const start = since ? ms(since) - VISIT_LEAD_MS : ms(row.at);
    windows.push({ start: iso(start), end: row.at, live: false, estimated: false, markerId: row.id, rows: [] });
  }
  if (liveSince) {
    windows.push({
      start: iso(ms(liveSince) - VISIT_LEAD_MS),
      end: iso(now),
      live: true,
      estimated: false,
      markerId: null,
      rows: [],
    });
  }
  windows.sort((a, b) => a.start.localeCompare(b.start));
  // Both are in time order, so one pass with a pointer; a filtered search
  // hands this 20k rows.
  let w = 0;
  for (const row of rows) {
    if (row.action === "presence.offline") continue;
    while (w < windows.length && windows[w].end < row.at) w++;
    const home = windows[w];
    if (home && home.start <= row.at) home.rows.push(row);
    else loose.push(row);
  }
  const estimated: RawVisit[] = [];
  for (const row of loose) {
    const last = estimated[estimated.length - 1];
    if (last && ms(row.at) - ms(last.end) <= VISIT_GAP_MS) {
      last.rows.push(row);
      last.end = row.at;
    } else {
      estimated.push({ start: row.at, end: row.at, live: false, estimated: true, markerId: null, rows: [row] });
    }
  }
  return [...windows, ...estimated].sort((a, b) => a.start.localeCompare(b.start));
}

function placeOf(row: ActivityRow, cat: ActivityCat): string | null {
  const { d } = info(row);
  if (cat === "chat") return d.name ? `#${d.name}` : null;
  if (row.action === "status") {
    return d.kind === "game" || d.kind === "movie" || d.kind === "youtube" ? d.title ?? "" : "";
  }
  if (cat === "presence") return "";
  // The id names one message or poll; the rest (a channel, a user) is the place.
  const rest: Record<string, string> = { ...d };
  delete rest.id;
  return `${row.action} ${JSON.stringify(rest)}`;
}

function statusTitle(row: ActivityRow): string | null {
  if (row.action !== "status") return null;
  const { d } = info(row);
  if (!d.title) return null;
  return d.subtitle ? `${d.title} — ${d.subtitle}` : d.title;
}

/**
 * Folds runs of the same kind of thing in the same place into one group:
 * 38 messages in #general become one row, a run of songs becomes one row.
 * Chat rows that only name a message (react, edit, delete) join the open chat
 * group. A gap of over 10 minutes always starts a new group.
 */
export function foldGroups(rows: ActivityRow[], matches?: (row: ActivityRow) => boolean): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  for (const row of rows) {
    const { cat, flagged } = info(row);
    const place = placeOf(row, cat);
    const last = groups[groups.length - 1];
    const samePlace =
      last &&
      (last.place === place || (cat === "chat" && (place === null || last.place === null)));
    const joins = last && last.cat === cat && samePlace && ms(row.at) - ms(last.end) <= FOLD_GAP_MS;
    const group: ActivityGroup = joins
      ? last
      : { cat, place, firstId: row.id, lastId: row.id, start: row.at, end: row.at, n: 0, actions: {}, titles: [], flagged: false };
    if (!joins) groups.push(group);
    if (group.place === null && place !== null) group.place = place;
    group.lastId = row.id;
    group.end = row.at;
    group.n++;
    group.actions[row.action] = (group.actions[row.action] ?? 0) + 1;
    group.flagged ||= flagged;
    const title = statusTitle(row);
    if (title && group.titles.length < MAX_GROUP_TITLES && !group.titles.includes(title)) group.titles.push(title);
    if (matches?.(row)) group.match = true;
  }
  return groups;
}

/** Time spent on each status title, until the next status or the visit's end. */
export function statusDwell(visit: RawVisit): Map<string, { cat: ActivityCat; ms: number }> {
  const out = new Map<string, { cat: ActivityCat; ms: number }>();
  const statuses = visit.rows.filter((r) => r.action === "status");
  statuses.forEach((row, i) => {
    const title = statusTitle(row);
    if (!title) return;
    const { cat } = info(row);
    if (cat === "app") return;
    const until = i + 1 < statuses.length ? statuses[i + 1].at : visit.end;
    const spent = Math.max(0, ms(until) - ms(row.at));
    const prev = out.get(title);
    out.set(title, { cat, ms: (prev?.ms ?? 0) + spent });
  });
  return out;
}

export function formatSpan(spanMs: number): string {
  const minutes = Math.round(spanMs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  return minutes % 60 ? `${h}h ${minutes % 60}m` : `${h}h`;
}

export function describeVisit(raw: RawVisit, matches?: (row: ActivityRow) => boolean): Visit {
  const counts: Partial<Record<ActivityCat, number>> = {};
  const channels = new Map<string, number>();
  for (const row of raw.rows) {
    const { cat, d } = info(row);
    counts[cat] = (counts[cat] ?? 0) + 1;
    if (row.action === MESSAGE_ACTION) {
      const name = d.name;
      if (name) channels.set(name, (channels.get(name) ?? 0) + 1);
    }
  }
  const top: string[] = [];
  const busiest = [...channels].sort((a, b) => b[1] - a[1])[0];
  if (busiest) top.push(`#${busiest[0]} ×${busiest[1]}`);
  for (const [title, d] of [...statusDwell(raw)].sort((a, b) => b[1].ms - a[1].ms).slice(0, 3 - top.length)) {
    top.push(`${title} ${formatSpan(d.ms)}`);
  }
  // Rows arrive oldest first and the marker closes the visit, so the bounds
  // are the ends rather than a min/max over every id.
  const firstRow = raw.rows[0];
  const lastRow = raw.rows[raw.rows.length - 1];
  return {
    start: raw.start,
    end: raw.end,
    live: raw.live,
    estimated: raw.estimated,
    // An empty live window has no rows yet; any id above the newest works as its bounds.
    firstId: firstRow?.id ?? raw.markerId ?? Number.MAX_SAFE_INTEGER,
    lastId: raw.markerId ?? lastRow?.id ?? Number.MAX_SAFE_INTEGER,
    counts,
    top,
    groups: foldGroups(raw.rows, matches),
  };
}

type Top = { label: string; n: number };

/** The week at a glance: totals per category and the top places by count or time. */
export function summarize(rows: ActivityRow[], visits: RawVisit[]) {
  const totals: Partial<Record<ActivityCat, number>> & { messages?: number } = {};
  const channels = new Map<string, number>();
  const profiles = new Map<string, number>();
  for (const row of rows) {
    const { cat, d } = info(row);
    totals[cat] = (totals[cat] ?? 0) + 1;
    if (row.action === MESSAGE_ACTION) {
      totals.messages = (totals.messages ?? 0) + 1;
      if (d.name) channels.set(`#${d.name}`, (channels.get(`#${d.name}`) ?? 0) + 1);
    }
    if (row.action === PROFILE_VIEW_ACTION && d.username) {
      profiles.set(`@${d.username}`, (profiles.get(`@${d.username}`) ?? 0) + 1);
    }
  }
  const dwell = { sites: new Map<string, number>(), media: new Map<string, number>(), games: new Map<string, number>() };
  for (const visit of visits) {
    for (const [title, d] of statusDwell(visit)) {
      const bucket = d.cat === "sites" ? dwell.sites : d.cat === "media" ? dwell.media : d.cat === "games" ? dwell.games : null;
      bucket?.set(title, (bucket.get(title) ?? 0) + d.ms);
    }
  }
  const rank = (m: Map<string, number>): Top[] =>
    [...m].sort((a, b) => b[1] - a[1]).slice(0, MAX_TOPS).map(([label, n]) => ({ label, n }));
  return {
    totals,
    // Counts for channels and profiles, milliseconds for the rest.
    tops: {
      channels: rank(channels),
      sites: rank(dwell.sites),
      media: rank(dwell.media),
      games: rank(dwell.games),
      profiles: rank(profiles),
    },
    flagged: rows.filter((r) => info(r).flagged).length,
  };
}
