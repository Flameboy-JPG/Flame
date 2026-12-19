import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "../data/db";
import { friends, users } from "../data/schema";
import { detectBioLink } from "./bioModeration";
import { broadcast } from "./realtime";
import { safeArtworkUrl } from "./shareCards";

export type ActivityKind = "music" | "game" | "movie" | "youtube" | "page";
export type ActivityScope = "everyone" | "friends" | "nobody";
export const ACTIVITY_SCOPES: ActivityScope[] = ["everyone", "friends", "nobody"];
export const DEFAULT_ACTIVITY_SCOPE: ActivityScope = "friends";

export interface Activity {
  kind: ActivityKind;
  title: string;
  subtitle?: string;
  artwork?: string;
  url?: string;
  since: number;
  /** Enough of the track to replay it, so listeners can hear the same song.
   * Only ever set for kind === "music". */
  track?: ActivityTrack;
}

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

const MAX_STRING = 200;
const STALE_AFTER_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;
const FRIEND_CACHE_TTL_MS = 10_000;
const MIN_WRITE_INTERVAL_MS = 500;
const SCOPE_CACHE_MAX = 5_000;

const activities = new Map<string, Activity>();
const scopeCache = new Map<string, ActivityScope>();
const friendsCache = new Map<string, { ids: string[]; expiresAt: number }>();
const lastWriteAt = new Map<string, number>();

function cacheScope(userId: string, scope: ActivityScope): void {
  scopeCache.delete(userId);
  scopeCache.set(userId, scope);
  while (scopeCache.size > SCOPE_CACHE_MAX) {
    const oldest = scopeCache.keys().next().value;
    if (oldest === undefined) break;
    scopeCache.delete(oldest);
  }
}

function trim(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (!s) return undefined;
  return s.length > MAX_STRING ? s.slice(0, MAX_STRING) : s;
}

const KINDS: ActivityKind[] = ["music", "game", "movie", "youtube", "page"];

export function sanitizeActivity(input: unknown): Activity | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const kind = raw.kind as ActivityKind;
  if (!KINDS.includes(kind)) return null;
  const title = trim(raw.title);
  if (!title) return null;
  return {
    kind,
    title,
    subtitle: trim(raw.subtitle),
    // Broadcast to other users and rendered as an <img>, so it is held to the
    // same cover-CDN allowlist as a shared song card.
    artwork: safeArtworkUrl(raw.artwork) || undefined,
    url: trim(raw.url),
    since: Date.now(),
    track: kind === "music" ? sanitizeTrack(raw.track) : undefined,
  };
}

const PLAIN_TITLE: Record<ActivityKind, string> = {
  music: "Listening to music",
  game: "Playing a game",
  movie: "Watching a movie",
  youtube: "Watching a video",
  page: "Browsing the web",
};
const HOST_SHAPED = /^[\w-]+(?:\.[\w-]+)+$/;

/** What other people are shown. A status sits on the profile for anyone to
 * read, and the shell reports the host of whatever a tab has open, so opening
 * a site was a way to post its address where the link rule never looked. The
 * address is swapped for a plain line and an outside url is dropped; the
 * staff log is written from the unedited status. */
export function withoutLinks(a: Activity): Activity {
  const linky = (s?: string) => !!s && detectBioLink(s) !== null;
  const titleBad = linky(a.title) || (a.kind === "page" && HOST_SHAPED.test(a.title));
  const trackBad = !!a.track && (linky(a.track.title) || linky(a.track.artist));
  return {
    ...a,
    title: titleBad ? PLAIN_TITLE[a.kind] : a.title,
    subtitle: linky(a.subtitle) ? undefined : a.subtitle,
    url: a.url?.startsWith("/") && !a.url.startsWith("//") ? a.url : undefined,
    track: titleBad || trackBad ? undefined : a.track,
  };
}

// Whitelisted rather than passed through: this blob is broadcast to other
// users, so only the fields the player needs to replay the song get out.
function sanitizeTrack(input: unknown): ActivityTrack | undefined {
  if (!input || typeof input !== "object") return undefined;
  const raw = input as Record<string, unknown>;
  const id =
    typeof raw.id === "number" || typeof raw.id === "string" ? raw.id : null;
  const title = trim(raw.title);
  const artist = trim(raw.artist);
  if (id === null || id === "" || !title || !artist) return undefined;
  const duration =
    typeof raw.duration === "number" && Number.isFinite(raw.duration)
      ? raw.duration
      : undefined;
  return {
    id,
    title,
    artist,
    artwork: safeArtworkUrl(raw.artwork) || undefined,
    duration,
    isrc: trim(raw.isrc),
    source: trim(raw.source),
    isDash: raw.isDash === true ? true : undefined,
  };
}

async function acceptedFriendIds(userId: string): Promise<string[]> {
  const now = Date.now();
  const cached = friendsCache.get(userId);
  if (cached && cached.expiresAt > now) return cached.ids;
  const rows = await db
    .select({ a: friends.userOneId, b: friends.userTwoId })
    .from(friends)
    .where(
      and(
        eq(friends.status, "accepted"),
        or(eq(friends.userOneId, userId), eq(friends.userTwoId, userId)),
      ),
    );
  const ids = rows.map((r) => (r.a === userId ? r.b : r.a));
  friendsCache.set(userId, { ids, expiresAt: now + FRIEND_CACHE_TTL_MS });
  return ids;
}

export function invalidateFriendCache(userId: string) {
  friendsCache.delete(userId);
}

export async function getScope(userId: string): Promise<ActivityScope> {
  const cached = scopeCache.get(userId);
  if (cached) return cached;
  const [row] = await db
    .select({ scope: users.activityScope })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const scope = (row?.scope as ActivityScope) ?? DEFAULT_ACTIVITY_SCOPE;
  const value = ACTIVITY_SCOPES.includes(scope) ? scope : DEFAULT_ACTIVITY_SCOPE;
  cacheScope(userId, value);
  return value;
}

async function scopesFor(userIds: string[]): Promise<Map<string, ActivityScope>> {
  const out = new Map<string, ActivityScope>();
  const missing: string[] = [];
  for (const id of userIds) {
    const c = scopeCache.get(id);
    if (c) out.set(id, c);
    else missing.push(id);
  }
  if (missing.length) {
    const rows = await db
      .select({ id: users.id, scope: users.activityScope })
      .from(users)
      .where(inArray(users.id, missing));
    for (const r of rows) {
      const scope = ACTIVITY_SCOPES.includes(r.scope as ActivityScope)
        ? (r.scope as ActivityScope)
        : DEFAULT_ACTIVITY_SCOPE;
      cacheScope(r.id, scope);
      out.set(r.id, scope);
    }
  }
  return out;
}

export async function setScope(userId: string, scope: ActivityScope) {
  await db
    .update(users)
    .set({ activityScope: scope })
    .where(eq(users.id, userId));
  cacheScope(userId, scope);
  if (scope === "nobody") {
    await clearActivity(userId);
  }
}

async function broadcastActivity(userId: string, activity: Activity | null) {
  const payload = { type: "activity" as const, userId, activity };
  // Actor's own tabs always see their own activity.
  broadcast(`user:${userId}`, payload);
  const scope = await getScope(userId);
  if (scope === "nobody") return;
  // Only friends get pushed updates. "Everyone" scope means strangers CAN
  // pull the activity via GET; live push stays scoped to friends so a
  // stranger opening a profile doesn't get a persistent broadcast target.
  const friendIds = await acceptedFriendIds(userId);
  for (const fid of friendIds) broadcast(`user:${fid}`, payload);
}

export async function setActivity(userId: string, activity: Activity) {
  const scope = await getScope(userId);
  if (scope === "nobody") return;
  const prev = activities.get(userId);
  if (
    prev &&
    prev.kind === activity.kind &&
    prev.title === activity.title &&
    prev.subtitle === activity.subtitle &&
    prev.artwork === activity.artwork &&
    prev.url === activity.url
  ) {
    return;
  }
  const now = Date.now();
  const last = lastWriteAt.get(userId) ?? 0;
  if (now - last < MIN_WRITE_INTERVAL_MS) return;
  lastWriteAt.set(userId, now);
  activities.set(userId, activity);
  await broadcastActivity(userId, activity);
}

export async function clearActivity(userId: string) {
  if (!activities.delete(userId)) return;
  lastWriteAt.delete(userId);
  await broadcastActivity(userId, null);
}

export function getActivity(userId: string): Activity | null {
  return activities.get(userId) ?? null;
}

export async function getActivitiesFor(
  viewerId: string,
  userIds: string[],
): Promise<Record<string, Activity>> {
  const out: Record<string, Activity> = {};
  const scopes = await scopesFor(userIds);

  // The viewer's friend list, fetched once from the cache, instead of one
  // uncached areFriends() query per id. The default scope is "friends", so the
  // old loop issued a query for very nearly every id on every request — a
  // member list of 40 meant 40 sequential SQLite round-trips per poll, times
  // every connected client. Same answer, one lookup.
  let friendIds: Set<string> | null = null;
  const isFriend = async (id: string): Promise<boolean> => {
    if (id === viewerId) return true;
    if (!friendIds) friendIds = new Set(await acceptedFriendIds(viewerId));
    return friendIds.has(id);
  };

  for (const id of userIds) {
    const a = activities.get(id);
    if (!a) continue;
    const scope = scopes.get(id) ?? DEFAULT_ACTIVITY_SCOPE;
    if (id === viewerId || scope === "everyone") {
      out[id] = a;
      continue;
    }
    if (scope === "friends" && (await isFriend(id))) {
      out[id] = a;
    }
  }
  return out;
}

/** Every status whose owner shows it to everyone: what getActivitiesFor hands
 * any viewer who is neither the owner nor a friend, so one copy serves them all. */
export async function publicActivities(): Promise<Record<string, Activity>> {
  const scopes = await scopesFor([...activities.keys()]);
  const out: Record<string, Activity> = {};
  for (const [id, a] of activities) if (scopes.get(id) === "everyone") out[id] = a;
  return out;
}

const activitySweep = setInterval(() => {
  const now = Date.now();
  for (const [userId, a] of activities) {
    if (now - a.since > STALE_AFTER_MS) {
      activities.delete(userId);
      lastWriteAt.delete(userId);
      void broadcastActivity(userId, null);
    }
  }
  for (const [userId, cached] of friendsCache) {
    if (cached.expiresAt <= now) friendsCache.delete(userId);
  }
}, SWEEP_INTERVAL_MS);
activitySweep.unref?.();

/** Diagnostic sizes for /api/system/memory. */
export function activityStats() {
  return {
    activities: activities.size,
    scopeCache: scopeCache.size,
    friendsCache: friendsCache.size,
    lastWriteAt: lastWriteAt.size,
  };
}
