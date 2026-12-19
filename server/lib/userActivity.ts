import { and, asc, desc, eq, gt, gte, lt, sql } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { db, sqlite } from "../data/db";
import { userActivityLog, users } from "../data/schema";
import { getTokenFromHeader, tokenSubject } from "./auth";
import { isUserIdle, isUserOnline, onlineUserIds } from "./realtime";
import { firstIdAtOrAfter } from "./messageDates";
import {
  categoryOf,
  describeVisit,
  sessionize,
  summarize,
  type ActivityCat,
  type ActivityRow,
} from "./activitySessions";

// The staff-only history behind the "last seen" line on a profile: status
// changes, logged whatever the user's sharing scope (managers asked to see
// everyone), and every successful write request. Buffered and written in
// batches so no request pays for an insert.

export const ACTIVITY_RETENTION_DAYS = 30;
export const ACTIVITY_PAGE_SIZE = 50;
/** Newest rows a live poll gets in one go; more than this reports a gap. */
export const ACTIVITY_LIVE_MAX = 200;
// How many rows one filtered request reads. bun:sqlite is synchronous, so a
// search for something rare must stop and hand back a cursor rather than
// walk 30 days of everyone while chat waits.
export const ACTIVITY_SCAN_USER = 5_000;
export const ACTIVITY_SCAN_SITE = 5_000;
export const VISITS_READ = 4_000;
export const VISITS_SCAN = 5_000;
export const VISITS_PAGE = 15;
// ponytail: caps a pathological week; the summary undercounts past it
export const SUMMARY_MAX_ROWS = 15_000;
const FLUSH_INTERVAL_MS = 10_000;
const PRESENCE_TICK_MS = 60_000;
// Small batches every few minutes rather than an hour's rows at once: each
// delete is one synchronous transaction on the thread that serves chat.
const PRUNE_INTERVAL_MS = 5 * 60_000;
const PRUNE_BATCH = 5_000;
const MAX_PENDING = 10_000;
const MAX_PARAM_LENGTH = 100;
const CHUNK = 500;

// Fired by timers or on every page load, so they would bury the actions staff
// actually look for.
const SKIP = new Set([
  "POST /api/presence/heartbeat",
  "POST /api/presence/activity", // logged as a status by its own handler
  "POST /api/auth/refresh",
  // Logged by their handlers, which know the account; a stale bearer here
  // would pin it on whoever was signed in before.
  "POST /api/auth/login",
  "POST /api/auth/register",
  "POST /api/voice/heartbeat",
  "POST /api/party/:id/position",
  "POST /api/music/ping",
  "POST /api/push/subscribe",
  "DELETE /api/push/subscribe",
  "PUT /api/saves",
  "POST /api/ai/title",
  // Every bet and payout is already in the coin ledger.
  "POST /api/casino/command",
  "POST /api/casino/messages/:id/action",
  // Every move and quick chat line of a game would bury everything else.
  "POST /api/play/:id/act",
  "POST /api/play/:id/say",
]);
// The alt list never hands staff a fingerprint; a log row must not either.
const REDACTED_PARAMS = new Set(["fingerprint", "ip"]);

type PendingRow = { userId: string; action: string; detail: string | null; at: string };
const pending: PendingRow[] = [];
const lastStatus = new Map<string, { detail: string; at: string }>();
// When each online account was first seen online this visit, for the
// presence.offline marker that closes it.
const onlineSince = new Map<string, string>();
let presenceTickAt = 0;
let started = false;

export function logAction(userId: string, action: string, detail: string | null = null): void {
  // ponytail: drops new rows past the cap; only reachable while flushes keep failing
  if (pending.length >= MAX_PENDING) return;
  pending.push({ userId, action, detail, at: new Date().toISOString() });
}

export function logStatus(
  userId: string,
  activity: { kind: string; title: string; subtitle?: string },
): void {
  // Hostname-level title only, never the url: a full address can carry a
  // search or a token.
  const detail = JSON.stringify({
    kind: activity.kind,
    title: activity.title,
    subtitle: activity.subtitle,
  });
  if (lastStatus.get(userId)?.detail === detail) return;
  lastStatus.set(userId, { detail, at: new Date().toISOString() });
  logAction(userId, "status", detail);
}

/** A client cleared its activity: the online list stops showing the old one,
 * and the same status coming back logs again. */
export function clearStatus(userId: string): void {
  lastStatus.delete(userId);
}

export function liveSince(userId: string): string | null {
  return onlineSince.get(userId) ?? null;
}

export function onlineStatuses() {
  return onlineUserIds().map((id) => {
    const status = lastStatus.get(id);
    return {
      id,
      idle: isUserIdle(id),
      status: status ? { ...JSON.parse(status.detail), at: status.at } : null,
    };
  });
}

/** The log row a finished request makes, or null. Bodies are never logged. */
export function requestAction(
  method: string,
  route: string | undefined,
  params: unknown,
  status: number,
): { action: string; detail: string | null } | null {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (status >= 400 || !route) return null;
  const action = `${method} ${route}`;
  if (SKIP.has(action)) return null;
  const kept: Record<string, string> = {};
  if (params && typeof params === "object") {
    for (const [key, value] of Object.entries(params)) {
      if (!REDACTED_PARAMS.has(key)) kept[key] = String(value).slice(0, MAX_PARAM_LENGTH);
    }
  }
  return { action, detail: Object.keys(kept).length ? JSON.stringify(kept) : null };
}

export function logRequest(req: FastifyRequest, status: number): void {
  // Only the process that flushes collects; v3-media never starts the log.
  // Reads leave before routeOptions, which Fastify builds afresh on each access.
  if (!started || req.method === "GET" || req.method === "HEAD") return;
  const row = requestAction(req.method, req.routeOptions?.url, req.params, status);
  if (!row) return;
  // Signature only, no query: this runs after every write request.
  const userId = tokenSubject(getTokenFromHeader(req.headers.authorization));
  if (userId) logAction(userId, row.action, row.detail);
}

const INSERT_ROW =
  "INSERT INTO user_activity_log (user_id, action, detail, at) VALUES (?, ?, ?, ?)";

// One transaction and one cached statement for the whole batch: a commit per
// chunk rewrote each user's index page and the table's last page every time.
function insertRows(rows: PendingRow[]) {
  const insert = sqlite.query(INSERT_ROW);
  sqlite.transaction(() => {
    for (const r of rows) insert.run(r.userId, r.action, r.detail, r.at);
  })();
}

// Last seen is written once, when someone leaves: getSeen reports "now" for
// anyone online, and stamping every online account each minute rewrote a
// thousand wide users rows and forced a WAL checkpoint a minute.
function stampLastSeen(ids: string[], at: string) {
  if (!ids.length) return;
  sqlite.transaction(() => {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      sqlite.run(
        `UPDATE users SET last_seen_at = ? WHERE id IN (${chunk.map(() => "?").join(",")})`,
        [at, ...chunk],
      );
    }
  })();
}

/** For shutdown: everyone online now was last seen now. */
export function stampOnlineLastSeen(): void {
  stampLastSeen(onlineUserIds(), new Date().toISOString());
}

export async function flushUserActivity(now = Date.now()): Promise<void> {
  const rows = pending.splice(0);
  if (rows.length) {
    try {
      insertRows(rows);
    } catch (err) {
      pending.unshift(...rows);
      throw err;
    }
  }
  if (now - presenceTickAt < PRESENCE_TICK_MS) return;
  presenceTickAt = now;
  const online = onlineUserIds();
  const here = new Set(online);
  const at = new Date(now).toISOString();
  // Statuses dedupe within a visit, so the map only needs who is here.
  for (const id of lastStatus.keys()) if (!here.has(id)) lastStatus.delete(id);
  // One row per visit carrying its whole span, so someone who only reads
  // still shows how long they were on.
  for (const id of online) if (!onlineSince.has(id)) onlineSince.set(id, at);
  const left: string[] = [];
  for (const [id, since] of onlineSince) {
    if (here.has(id)) continue;
    onlineSince.delete(id);
    left.push(id);
    logAction(id, "presence.offline", JSON.stringify({ since }));
  }
  stampLastSeen(left, at);
}

/** The id of the last expired row in an oldest-first page, or null. Ids rise
 * with `at`, so the expired rows are always a prefix. Exported for the test. */
export function expiredThrough(rows: { id: number; at: string }[], cutoff: string): number | null {
  let last: number | null = null;
  for (const r of rows) {
    if (r.at >= cutoff) break;
    last = r.id;
  }
  return last;
}

export async function pruneUserActivity(now = Date.now()): Promise<number> {
  const cutoff = new Date(now - ACTIVITY_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  const oldest = sqlite.query("SELECT id, at FROM user_activity_log ORDER BY id LIMIT ?");
  const remove = sqlite.query("DELETE FROM user_activity_log WHERE id <= ?");
  let removed = 0;
  for (;;) {
    const rows = oldest.all(PRUNE_BATCH) as { id: number; at: string }[];
    const through = expiredThrough(rows, cutoff);
    if (through === null) return removed;
    removed += Number(remove.run(through).changes ?? 0);
    if (through !== rows[rows.length - 1].id) return removed;
    // More is due: let the requests waiting behind this batch in first.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export function startUserActivityLog(): void {
  started = true;
  const flush = () =>
    flushUserActivity().catch((err) => console.error("[activity] flush failed", err));
  setInterval(flush, FLUSH_INTERVAL_MS).unref?.();
  // Not at boot: that is when every client reconnects at once.
  const prune = () =>
    pruneUserActivity().catch((err) => console.error("[activity] prune failed", err));
  setInterval(prune, PRUNE_INTERVAL_MS).unref?.();
}

const entryColumns = {
  id: userActivityLog.id,
  action: userActivityLog.action,
  detail: userActivityLog.detail,
  at: userActivityLog.at,
};

/** The newest row still waiting for a flush, with id 0. */
function newestPending(userId: string) {
  for (let i = pending.length - 1; i >= 0; i--) {
    const r = pending[i];
    if (r.userId === userId) return { id: 0, action: r.action, detail: r.detail, at: r.at };
  }
  return null;
}

export async function getSeen(userId: string) {
  const online = isUserOnline(userId);
  const [user] = await db
    .select({ lastSeenAt: users.lastSeenAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  // Reads don't flush (that kept batches small and put writes on request
  // paths), so the action they just did may still be in memory.
  const last =
    newestPending(userId) ??
    (
      await db
        .select(entryColumns)
        .from(userActivityLog)
        .where(eq(userActivityLog.userId, userId))
        .orderBy(desc(userActivityLog.id))
        .limit(1)
    )[0] ??
    null;
  return {
    online,
    idle: online && isUserIdle(userId),
    lastSeenAt: online ? new Date().toISOString() : (user?.lastSeenAt ?? null),
    last,
  };
}

const rowColumns = { ...entryColumns, userId: userActivityLog.userId };

/** The lowest id logged at or after `iso`; ids rise with `at`. */
export async function activityIdBound(iso: string): Promise<number> {
  const [top] = await db
    .select({ maxId: sql<number | null>`max(${userActivityLog.id})` })
    .from(userActivityLog);
  return firstIdAtOrAfter(
    async (id) =>
      (
        await db
          .select({ id: userActivityLog.id, sentAt: userActivityLog.at })
          .from(userActivityLog)
          .where(gte(userActivityLog.id, id))
          .orderBy(asc(userActivityLog.id))
          .limit(1)
      )[0] ?? null,
    0,
    (top?.maxId ?? 0) + 1,
    iso,
  );
}

export type ActivityFilter = { cat?: ActivityCat; q?: string };

export function activityMatcher({ cat, q }: ActivityFilter) {
  const needle = q?.toLowerCase();
  if (!cat && !needle) return undefined;
  return (row: ActivityRow) =>
    (!cat || categoryOf(row.action, row.detail).cat === cat) &&
    (!needle || `${row.action} ${row.detail ?? ""}`.toLowerCase().includes(needle));
}

/**
 * The flat feed, newest first: one user's, or everyone's when `userId` is
 * unset. `after` alone is the live poll; `before` pages back; both bound a
 * range. A filtered read stops after a fixed number of rows and returns
 * `next` and `scannedTo` so staff can search further back on purpose.
 */
export async function queryActivity(
  opts: ActivityFilter & { userId?: string; before?: number; after?: number },
) {
  // No flush: the console reads what the 10 s flush has written.
  const [top] = await db
    .select({ maxId: sql<number | null>`max(${userActivityLog.id})` })
    .from(userActivityLog);
  const latest = top?.maxId ?? 0;
  const matches = activityMatcher(opts);
  const live = opts.after !== undefined && opts.before === undefined;
  const limit = live ? ACTIVITY_LIVE_MAX : ACTIVITY_PAGE_SIZE;
  const read = matches ? (opts.userId ? ACTIVITY_SCAN_USER : ACTIVITY_SCAN_SITE) : limit + 1;
  const conditions = [
    opts.userId ? eq(userActivityLog.userId, opts.userId) : undefined,
    opts.before !== undefined ? lt(userActivityLog.id, opts.before) : undefined,
    opts.after !== undefined ? gt(userActivityLog.id, opts.after) : undefined,
  ].filter((c) => c !== undefined);
  const rows = await db
    .select(rowColumns)
    .from(userActivityLog)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(userActivityLog.id))
    .limit(read);
  const kept = (matches ? rows.filter(matches) : rows).slice(0, limit + 1);
  const full = kept.length > limit;
  const entries = kept.slice(0, limit).map((row) => ({ ...row, ...categoryOf(row.action, row.detail) }));
  const scanCut = !!matches && !full && rows.length === read;
  const oldest = rows[rows.length - 1];
  return {
    entries,
    latest,
    // A live poll that overflowed skipped rows; the client reloads instead.
    gap: live && full,
    next: live ? null : full ? entries[entries.length - 1].id : scanCut ? oldest.id : null,
    scannedTo: scanCut ? oldest.at : null,
  };
}

/** Visits newest first, each with its folded groups. */
export async function listVisits(
  userId: string,
  opts: ActivityFilter & { before?: number },
  now = Date.now(),
) {
  const matches = activityMatcher(opts);
  const read = matches ? VISITS_SCAN : VISITS_READ;
  const rows = (
    await db
      .select(entryColumns)
      .from(userActivityLog)
      .where(
        opts.before !== undefined
          ? and(eq(userActivityLog.userId, userId), lt(userActivityLog.id, opts.before))
          : eq(userActivityLog.userId, userId),
      )
      .orderBy(desc(userActivityLog.id))
      .limit(read + 1)
  ).reverse();
  const cut = rows.length > read;
  if (cut) rows.shift();
  let raw = sessionize(rows, opts.before === undefined ? liveSince(userId) : null, now);
  let partial = false;
  // The oldest visit may continue past what was read: leave it for the next
  // page, unless it is all there is (one enormous sitting).
  if (cut && raw.length > 1) raw = raw.slice(1);
  else if (cut) partial = true;
  const described = raw.reverse().map((v) => describeVisit(v, matches));
  // Everything from the oldest visit read upward has been looked at, matched or not.
  const resumeAt = described.length ? described[described.length - 1].firstId : null;
  const visits = matches ? described.filter((v) => v.groups.some((g) => g.match)) : described;
  const page = visits.slice(0, VISITS_PAGE);
  if (partial && page.length) page[page.length - 1].partial = true;
  return {
    visits: page,
    next:
      visits.length > VISITS_PAGE ? page[page.length - 1].firstId : cut ? resumeAt : null,
  };
}

/** The last 7 days for the console header. */
export async function summarizeUser(userId: string, now = Date.now()) {
  const from = await activityIdBound(new Date(now - 7 * 24 * 60 * 60_000).toISOString());
  const rows = await db
    .select(entryColumns)
    .from(userActivityLog)
    .where(and(eq(userActivityLog.userId, userId), gte(userActivityLog.id, from)))
    .orderBy(asc(userActivityLog.id))
    .limit(SUMMARY_MAX_ROWS);
  const visits = sessionize(rows, liveSince(userId), now);
  return {
    ...summarize(rows, visits),
    visits7d: visits.map((v) => [v.start, v.end] as const),
  };
}
