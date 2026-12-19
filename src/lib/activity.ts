import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export type ActivityKind = "music" | "game" | "movie" | "youtube" | "page";

export interface ActivityTrack {
  id: number | string;
  title: string;
  artist: string;
  artwork?: string;
  duration?: number;
  isrc?: string;
  source?: string;
  isDash?: boolean;
}

export interface Activity {
  kind: ActivityKind;
  title: string;
  subtitle?: string;
  artwork?: string;
  url?: string;
  since: number;
  /** Set for kind === "music": enough to replay the song locally. */
  track?: ActivityTrack;
}

type Listener = (userId: string, activity: Activity | null) => void;

const store = new Map<string, Activity>();
// Whole-store subscribers (the members list re-sort).
const listeners = new Set<Listener>();
// One entry per mounted status line, keyed by user: a single ingest used to
// walk every mounted line (one per member row and friend), and a 200-user
// response did that 200 times.
const userListeners = new Map<string, Set<() => void>>();

function emit(userId: string, activity: Activity | null) {
  for (const fn of userListeners.get(userId) ?? []) fn();
  for (const fn of listeners) fn(userId, activity);
}

function sameActivity(a: Activity | undefined, b: Activity | null): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.subtitle === b.subtitle &&
    a.artwork === b.artwork &&
    a.url === b.url &&
    a.since === b.since &&
    JSON.stringify(a.track) === JSON.stringify(b.track)
  );
}

export function ingestActivity(userId: string, activity: Activity | null) {
  // Every poll response is freshly parsed, so an unchanged status arrives as a
  // new object; waking its row (and re-sorting the member list) for it is the
  // cost this check exists to avoid.
  if (sameActivity(store.get(userId), activity)) return;
  if (activity) store.set(userId, activity);
  else store.delete(userId);
  emit(userId, activity);
}

export function getActivity(userId: string): Activity | null {
  return store.get(userId) ?? null;
}

export function subscribeActivity(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribes to one user's status; exported for the test. */
export function subscribeActivityFor(userId: string, fn: () => void) {
  let set = userListeners.get(userId);
  if (!set) userListeners.set(userId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) userListeners.delete(userId);
  };
}

const noop = () => {};

export function useActivity(userId: string | null | undefined): Activity | null {
  const subscribe = useCallback(
    (fn: () => void) => (userId ? subscribeActivityFor(userId, fn) : noop),
    [userId],
  );
  return useSyncExternalStore(subscribe, () => (userId ? getActivity(userId) : null));
}

/** Members showing a status (in chat, listening, playing...) first; the
 * order is otherwise kept, since Array.prototype.sort is stable. */
export function activeFirst<T extends { id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(store.has(b.id)) - Number(store.has(a.id)));
}

/**
 * Re-renders when anyone's activity changes, for lists sorted with
 * activeFirst. Coalesced to one render per `ms`: a list that reshuffled on
 * every track change would be impossible to click.
 */
export function useActivityRevision(ms = 2000): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = subscribeActivity(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        setRevision((r) => r + 1);
      }, ms);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [ms]);
  return revision;
}

function authHeaders(sessionToken: string | null): HeadersInit {
  const base: Record<string, string> = { "Content-Type": "application/json" };
  if (sessionToken) base.Authorization = `Bearer ${sessionToken}`;
  return base;
}

export async function reportActivity(
  sessionToken: string | null,
  activity: Activity | null,
): Promise<void> {
  if (!sessionToken) return;
  await fetch("/api/presence/activity", {
    method: "POST",
    headers: authHeaders(sessionToken),
    body: JSON.stringify({ activity }),
  }).catch(() => {});
}

/* --------------------------------------------------------- batching ---- */
/*
 * Every ActivityBadge fetches on mount, and chat renders one per message, per
 * member row and per avatar — so opening a busy channel fired hundreds of
 * single-id requests, each carrying a full URL and each logged server-side.
 * With every client doing that for every other client it is quadratic, and it
 * became a self-inflicted DDoS as the user count grew.
 *
 * Three things fix it, all here rather than in the components:
 *   - coalesce: ids requested in the same tick go out as one request
 *   - dedupe:   an id already known and fresh is not requested again
 *   - single-flight: only one request in the air at a time
 */

/** How long a fetched activity is trusted before it may be refetched. The
 * websocket pushes changes live, so this only bounds the cold-start refetch. */
const ACTIVITY_TTL_MS = 30_000;
/** Coalescing window. One frame is enough to catch a whole list render. */
const BATCH_WINDOW_MS = 50;
/** Matches the server's cap on ids per request. */
const MAX_IDS_PER_REQUEST = 200;

const fetchedAt = new Map<string, number>();
let pending = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;

async function flush(sessionToken: string): Promise<void> {
  flushTimer = null;
  const ids = [...pending].slice(0, MAX_IDS_PER_REQUEST);
  pending = new Set([...pending].slice(MAX_IDS_PER_REQUEST));
  if (!ids.length) return;

  const now = Date.now();
  for (const id of ids) fetchedAt.set(id, now);

  try {
    const url = `/api/presence/activity?userIds=${encodeURIComponent(ids.join(","))}`;
    const res = await fetch(url, { headers: authHeaders(sessionToken) });
    if (!res.ok) {
      // Let a failed batch be retried rather than sitting fresh-but-empty.
      for (const id of ids) fetchedAt.delete(id);
      return;
    }
    const data = (await res.json()) as { activities?: Record<string, Activity> };
    const map = data.activities ?? {};
    for (const [uid, act] of Object.entries(map)) ingestActivity(uid, act);
  } catch {
    for (const id of ids) fetchedAt.delete(id);
  }

  // Anything queued while this was in the air goes out next.
  if (pending.size) schedule(sessionToken);
}

function schedule(sessionToken: string): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    inFlight = (inFlight ?? Promise.resolve())
      .then(() => flush(sessionToken))
      .catch(() => {})
      .finally(() => {
        inFlight = null;
      });
  }, BATCH_WINDOW_MS);
}

/**
 * Request activity for the given users. Safe to call per-component on every
 * mount: ids are coalesced into one batched request and skipped entirely if
 * already known and fresh.
 */
export function fetchActivities(
  sessionToken: string | null,
  userIds: string[],
  maxAgeMs = ACTIVITY_TTL_MS,
): void {
  if (!sessionToken || !userIds.length) return;
  const now = Date.now();
  let queued = false;
  for (const id of userIds) {
    if (!id) continue;
    const at = fetchedAt.get(id);
    if (at !== undefined && now - at < maxAgeMs) continue;
    pending.add(id);
    queued = true;
  }
  if (queued) schedule(sessionToken);
}

/* ---------------------------------------------------- public snapshot ---- */
/*
 * The socket only pushes a status to the owner's friends, so strangers on the
 * chat member list need a pull. It used to be per id on every presence change,
 * which made every open chat tab ask about each newcomer at the same moment.
 * Strangers can only ever see statuses shared with everyone, so one shared
 * snapshot covers them all.
 */

/** Members-sidebar poll of the public snapshot, spread per page load. */
export const PUBLIC_ACTIVITY_POLL_MS = 50_000 + Math.floor(Math.random() * 20_000);
let publicFetchedAt = 0;
let publicIds = new Set<string>();

/** Applies one /api/presence/activity/public body. Exported for the test. */
export function ingestPublicActivities(at: number, map: Record<string, Activity>) {
  for (const [uid, act] of Object.entries(map)) {
    const current = store.get(uid);
    // The snapshot is cached a few seconds; a friend's push can be newer.
    if (!current || act.since >= current.since) ingestActivity(uid, act);
  }
  // A stranger clearing their status is never pushed: dropping out of the
  // snapshot is the only sign of it.
  // ponytail: a friend's pushed clear can be undone until the next poll by a
  // snapshot cached just before it; carry `at` on pushes if that ever shows.
  for (const uid of publicIds) {
    const current = store.get(uid);
    if (!Object.hasOwn(map, uid) && current && current.since <= at) ingestActivity(uid, null);
  }
  publicIds = new Set(Object.keys(map));
}

/** At most one request per half poll, however many callers ask. */
export function fetchPublicActivities(sessionToken: string | null): void {
  if (!sessionToken || Date.now() - publicFetchedAt < PUBLIC_ACTIVITY_POLL_MS / 2) return;
  publicFetchedAt = Date.now();
  fetch("/api/presence/activity/public", { headers: authHeaders(sessionToken) })
    .then((r) => (r.ok ? r.json() : null))
    .then((d: { at?: number; activities?: Record<string, Activity> } | null) => {
      if (d?.activities && typeof d.at === "number") ingestPublicActivities(d.at, d.activities);
      else publicFetchedAt = 0;
    })
    .catch(() => {
      publicFetchedAt = 0;
    });
}
