// A signed-in listener's music taste: what they play, skip, like and hide,
// folded into per-song and per-artist rows (music_taste_tracks,
// music_taste_artists) that autoplay, the mixes and the DJ lean on.

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../data/db";
import { musicTasteArtists, musicTasteTracks } from "../data/schema";
import type { ClientTrack, MusicSource } from "./tidal";
import { LruCache } from "./userCache";

export type TasteFeedback = 1 | -1 | 0;

export interface ListenEvent {
  track: ClientTrack;
  listenedS: number;
  durationS: number;
  ended: boolean;
  auto: boolean;
  /** Epoch ms. */
  at: number;
}

export interface TasteArtist {
  key: string;
  name: string;
  artistId: number | null;
  affinity: number;
  plays: number;
}

export interface TasteMix {
  key: string;
  kind: "repeat" | "discover" | "artist" | "throwback";
  title: string;
  subtitle: string;
  covers: string[];
  seeds: ClientTrack[];
  tracks?: ClientTrack[];
  artistId?: number;
  discover?: boolean;
}

/** GET /api/taste. src/lib/taste.ts mirrors this shape. */
export interface TasteSummary {
  artists: TasteArtist[];
  hidden: {
    artists: { key: string; name: string }[];
    tracks: { key: string; track: ClientTrack }[];
  };
  recent: string[];
  mixes: TasteMix[];
  stats: { plays: number; tracks: number; liked: number };
}

// The same song comes back from Tidal, YouTube Music and SoundCloud under
// different ids and slightly different names, so songs and artists are matched
// on these keys. src/lib/taste.ts carries an identical copy: change both.

const ARTIST_SPLIT = /\s*(?:,(?!\s*the\s)|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i;

// Defensive on the client too: a listening party's controller can relay a
// song with no title, and a key must not throw in the playback effect.
function norm(s: string): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** "Drake, 21 Savage" leads with Drake. "Tyler, The Creator" is one name.
 * ponytail: "Earth, Wind & Fire" still splits; a Tidal artist id beats a name
 * wherever one is known. */
export function primaryArtist(artist: string): string {
  return (artist ?? "").split(ARTIST_SPLIT)[0]?.trim() || (artist ?? "").trim();
}

export function artistKey(name: string): string {
  return norm(name);
}

/** Every name in an artist string, the whole string first, for matching it
 * against hidden or favoured artists. */
export function artistKeys(artist: string): string[] {
  const keys = [artistKey(artist), ...(artist ?? "").split(ARTIST_SPLIT).map(artistKey)];
  return [...new Set(keys.filter(Boolean))];
}

/** "Song (Remastered 2011)", "Song - Remastered" and "Sóng [Live]" are one
 * song by the track's lead artist. */
export function trackKey(t: Pick<ClientTrack, "title" | "artist">): string {
  const title = norm(
    (t.title ?? "")
      .replace(/\s*[([][^)\]]*[)\]]/g, "")
      .replace(/\s+-\s+.*$/, ""),
  );
  return `${title}|${artistKey(primaryArtist(t.artist))}`;
}

// --- What comes in --------------------------------------------------------

export const MAX_TEXT = 200;
export const MAX_URL = 500;
// A SoundCloud song's id is its whole URL.
export const MAX_ID = 512;
export const MAX_SECONDS = 7200;
const EVENT_MAX_AGE_MS = 7 * 86_400_000;
const SOURCES: MusicSource[] = ["tidal", "ytm", "scdlp", "soundcloud"];

function str(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s && s.length <= max ? s : undefined;
}

function posInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

function seconds(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(MAX_SECONDS, Math.max(0, v)) : undefined;
}

/** The fields a radio seed needs and nothing else, each checked: the JSON is
 * stored and handed back on every summary read. A bad optional field is
 * dropped; a bad id, title or artist drops the track. */
export function cleanTrack(raw: unknown): ClientTrack | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "number" && Number.isFinite(r.id) ? r.id : str(r.id, MAX_ID);
  const title = str(r.title, MAX_TEXT);
  const artist = str(r.artist, MAX_TEXT);
  if (id === undefined || !title || !artist) return null;
  return {
    id,
    source: SOURCES.find((s) => s === r.source),
    title,
    artist,
    artistId: posInt(r.artistId),
    album: str(r.album, MAX_URL),
    albumId: posInt(r.albumId),
    artwork: str(r.artwork, MAX_URL) ?? "",
    duration: seconds(r.duration) ?? 0,
    isrc: str(r.isrc, MAX_ID),
  };
}

export function cleanArtist(raw: unknown): { name: string; artistId?: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name, MAX_TEXT);
  return name ? { name, artistId: posInt(r.artistId) } : null;
}

export function cleanEvent(raw: unknown, now: number): ListenEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const track = cleanTrack(r.track);
  const listenedS = seconds(r.listenedS);
  const durationS = seconds(r.durationS);
  if (!track || listenedS === undefined || durationS === undefined) return null;
  const at = typeof r.at === "number" && Number.isFinite(r.at) ? r.at : now;
  return {
    track,
    listenedS,
    durationS,
    ended: r.ended === true,
    auto: r.auto === true,
    // A client clock running ahead would otherwise pin a song to the top of
    // "recent" for as long as the clock is off.
    at: Math.max(now - EVENT_MAX_AGE_MS, Math.min(now, at)),
  };
}

// --- The arithmetic -------------------------------------------------------

export type TrackRow = typeof musicTasteTracks.$inferSelect;
export type ArtistRow = typeof musicTasteArtists.$inferSelect;
type TrackStats = Pick<TrackRow, "plays" | "skips" | "completions" | "listenS" | "completionEma" | "lastPlayedAt">;
type ArtistStats = Pick<ArtistRow, "affinity" | "plays" | "skips">;

/** How far liking or disliking a song moves its artist. */
export const LIKE_NUDGE = 1.5;
export const DISLIKE_NUDGE = -1;

export function listenOutcome(e: Pick<ListenEvent, "listenedS" | "durationS" | "ended">): {
  completion: number;
  skip: boolean;
} {
  const completion = e.durationS > 0 ? Math.min(1, e.listenedS / e.durationS) : e.ended ? 1 : 0;
  // Half of a short song is a fair listen; on anything longer, 30 s is.
  const skip = !e.ended && e.listenedS < Math.min(30, e.durationS / 2);
  return { completion, skip };
}

export function applyListen<T extends TrackStats>(row: T, e: ListenEvent): T {
  const { completion, skip } = listenOutcome(e);
  const at = new Date(e.at).toISOString();
  return {
    ...row,
    plays: row.plays + (skip ? 0 : 1),
    skips: row.skips + (skip ? 1 : 0),
    completions: row.completions + (completion >= 0.9 ? 1 : 0),
    listenS: row.listenS + Math.round(e.listenedS),
    // A row made by a like has heard nothing yet, so its 0 is no average.
    completionEma: row.plays + row.skips === 0 ? completion : row.completionEma * 0.8 + completion * 0.2,
    // A batch flushed late from another tab must not move recency backwards.
    lastPlayedAt: row.lastPlayedAt && row.lastPlayedAt > at ? row.lastPlayedAt : at,
  };
}

/** Monochrome's weights. An autoplayed song skipped counts like any skip. */
export function affinityWeight(o: { completion: number; skip: boolean }): number {
  if (o.skip) return -0.5;
  if (o.completion > 0.8) return 1;
  if (o.completion > 0.5) return 0.5;
  if (o.completion > 0.3) return 0.2;
  return -0.2;
}

export function applyArtistListen<T extends ArtistStats>(row: T, e: ListenEvent): T {
  const o = listenOutcome(e);
  return {
    ...row,
    affinity: row.affinity * 0.9 + affinityWeight(o),
    plays: row.plays + (o.skip ? 0 : 1),
    skips: row.skips + (o.skip ? 1 : 0),
  };
}

// --- Mixes ----------------------------------------------------------------

const MONTH_MS = 30 * 86_400_000;

function parseTrack(json: string): ClientTrack | null {
  try {
    const t = JSON.parse(json) as ClientTrack;
    return typeof t?.title === "string" && typeof t.artist === "string" ? t : null;
  } catch {
    return null;
  }
}

function score(r: TrackRow): number {
  return r.plays * r.completionEma + (r.feedback === 1 ? 1 : 0);
}

function nameLine(tracks: ClientTrack[]): string {
  const names = [...new Set(tracks.flatMap((t) => t.artist.split(ARTIST_SPLIT).map((n) => n.trim())))].filter(Boolean);
  return names.length > 1 ? `${names[0]}, ${names[1]} and more` : `${names[0]} and more`;
}

function mix(
  key: string,
  kind: TasteMix["kind"],
  title: string,
  subtitle: string,
  picked: ClientTrack[],
  extra: Partial<TasteMix> = {},
): TasteMix {
  const covers = [...new Set(picked.map((t) => t.artwork).filter(Boolean))].slice(0, 4);
  return { key, kind, title, subtitle, covers, seeds: picked.slice(0, 5), ...extra };
}

/** Seed sets only: the client asks the radio for the songs when a mix is
 * opened, so a summary read never waits on Tidal. */
export function buildMixes(tracks: TrackRow[], artists: ArtistRow[], now: number): TasteMix[] {
  const hidden = new Set(artists.filter((a) => a.feedback === -1).map((a) => a.artistKey));
  const pool: { row: TrackRow; track: ClientTrack }[] = [];
  for (const row of tracks) {
    if (row.feedback === -1) continue;
    const track = parseTrack(row.trackJson);
    if (track && !artistKeys(track.artist).some((k) => hidden.has(k))) pool.push({ row, track });
  }
  pool.sort((a, b) => score(b.row) - score(a.row));
  const byArtist = new Map<string, ClientTrack[]>();
  for (const { track } of pool) {
    const k = artistKey(primaryArtist(track.artist));
    byArtist.set(k, [...(byArtist.get(k) ?? []), track]);
  }
  const monthAgo = new Date(now - MONTH_MS).toISOString();
  const mixes: TasteMix[] = [];

  const repeat = pool
    .filter((e) => e.row.plays > 0 && (e.row.lastPlayedAt ?? "") >= monthAgo)
    .slice(0, 30)
    .map((e) => e.track);
  if (repeat.length >= 5)
    mixes.push(mix("repeat", "repeat", "On Repeat", "Songs you can't stop playing", repeat, { tracks: repeat }));

  const fans = artists
    .filter((a) => a.feedback === 0 && a.affinity > 0)
    .sort((a, b) => b.affinity - a.affinity);
  if (fans.length >= 3) {
    const seeds = fans.flatMap((a) => byArtist.get(a.artistKey)?.slice(0, 1) ?? []).slice(0, 5);
    if (seeds.length)
      mixes.push(mix("discover", "discover", "Discover Mix", "New songs picked for you", seeds, { discover: true }));
  }

  let artistMixes = 0;
  for (const a of fans) {
    if (artistMixes === 6) break;
    const seeds = byArtist.get(a.artistKey)?.slice(0, 5) ?? [];
    if ((a.plays < 2 && a.affinity < 1.5) || seeds.length === 0) continue;
    artistMixes++;
    mixes.push(
      mix(`artist:${a.artistKey}`, "artist", `${a.name} Mix`, nameLine(seeds), seeds, a.artistId ? { artistId: a.artistId } : {}),
    );
  }

  const throwback = pool
    .filter((e) => e.row.feedback === 1 && (!e.row.lastPlayedAt || e.row.lastPlayedAt < monthAgo))
    .slice(0, 30)
    .map((e) => e.track);
  if (throwback.length >= 5)
    mixes.push(
      mix("throwback", "throwback", "Throwback", "Liked songs you haven't played in a while", throwback, {
        tracks: throwback,
      }),
    );

  return mixes;
}

export function summarize(tracks: TrackRow[], artists: ArtistRow[], now: number): TasteSummary {
  const visible = artists.filter((a) => a.feedback !== -1);
  const topPositive = visible
    .filter((a) => a.affinity >= 0)
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, 24);
  // Keep up to 6 strongly negative-affinity (frequently skipped) artists in the
  // summary so favorArtists pushes them down in radio ranking even before they
  // are explicitly hidden.
  const topNegative = visible
    .filter((a) => a.affinity <= -1)
    .sort((a, b) => a.affinity - b.affinity)
    .slice(0, 6);
  const summaryArtists = [...topPositive, ...topNegative].map((a) => ({
    key: a.artistKey,
    name: a.name,
    artistId: a.artistId,
    affinity: a.affinity,
    plays: a.plays,
  }));
  return {
    artists: summaryArtists,
    hidden: {
      artists: artists.filter((a) => a.feedback === -1).map((a) => ({ key: a.artistKey, name: a.name })),
      tracks: tracks.flatMap((r) => {
        const track = r.feedback === -1 ? parseTrack(r.trackJson) : null;
        return track ? [{ key: r.trackKey, track }] : [];
      }),
    },
    // Autoplay and the mixes leave these out. 50 was a couple of hours of
    // listening, after which the same top songs came straight back.
    recent: tracks
      .filter((r) => r.lastPlayedAt)
      .sort((a, b) => (b.lastPlayedAt! > a.lastPlayedAt! ? 1 : -1))
      .slice(0, RECENT_KEEP)
      .map((r) => r.trackKey),
    mixes: buildMixes(tracks, artists, now),
    stats: {
      plays: tracks.reduce((n, r) => n + r.plays, 0),
      tracks: tracks.length,
      liked: tracks.filter((r) => r.feedback === 1).length,
    },
  };
}

// --- The database ---------------------------------------------------------

export const KEEP_TRACKS = 2000;
export const KEEP_ARTISTS = 500;
export const RECENT_KEEP = 200;
const PRUNE_CHANCE = 0.02;
// Liked and hidden rows are never pruned, so this is only a ceiling for a
// listener who likes thousands of songs.
const READ_CAP = 5000;

const T = musicTasteTracks;
const A = musicTasteArtists;
type Tx = Pick<typeof db, "select" | "insert" | "delete">;

// Read by autoplay on every queue top-up and by the AI routes; a write drops it.
const summaries = new LruCache<TasteSummary>("tasteSummary", 500, 60_000);

// bun:sqlite is synchronous, so one transaction per request is one stall
// instead of one per statement, and a half-applied batch can't happen.
function write<R>(userId: string, fn: (tx: Tx) => R): R {
  const out = db.transaction((tx) => fn(tx));
  summaries.delete(userId);
  return out;
}

function getTrack(tx: Tx, userId: string, key: string, now: string): TrackRow {
  return (
    tx.select().from(T).where(and(eq(T.userId, userId), eq(T.trackKey, key))).get() ?? {
      userId,
      trackKey: key,
      trackJson: "",
      plays: 0,
      skips: 0,
      completions: 0,
      listenS: 0,
      completionEma: 0,
      feedback: 0,
      lastPlayedAt: null,
      updatedAt: now,
    }
  );
}

function putTrack(tx: Tx, row: TrackRow, track: ClientTrack, now: string): void {
  const next = { ...row, trackJson: JSON.stringify(track), updatedAt: now };
  tx.insert(T).values(next).onConflictDoUpdate({ target: [T.userId, T.trackKey], set: next }).run();
}

function artistOf(track: ClientTrack): { name: string; artistId?: number } {
  // Only Tidal's ids are Tidal artist ids, and only those can seed its radio.
  return { name: track.artist, artistId: track.source === "tidal" ? track.artistId : undefined };
}

function touchArtist(
  tx: Tx,
  userId: string,
  artist: { name: string; artistId?: number },
  now: string,
  change: (row: ArtistRow) => ArtistRow,
): void {
  const name = primaryArtist(artist.name);
  const key = artistKey(name);
  if (!key) return;
  const row = tx.select().from(A).where(and(eq(A.userId, userId), eq(A.artistKey, key))).get() ?? {
    userId,
    artistKey: key,
    name,
    artistId: null,
    affinity: 0,
    plays: 0,
    skips: 0,
    feedback: 0,
    updatedAt: now,
  };
  const next = { ...change(row), name, artistId: artist.artistId ?? row.artistId, updatedAt: now };
  tx.insert(A).values(next).onConflictDoUpdate({ target: [A.userId, A.artistKey], set: next }).run();
}

/** Featured/co-credited artists on a track (everything after primaryArtist),
 * so liking or replaying collaborations builds taste for co-artists too. */
function featuredArtists(artist: string): string[] {
  const parts = (artist ?? "")
    .split(ARTIST_SPLIT)
    .map((n) => n.trim())
    .filter(Boolean);
  if (parts.length <= 1) return [];
  const leadKey = artistKey(parts[0]);
  const seen = new Set<string>([leadKey]);
  const out: string[] = [];
  for (const name of parts.slice(1)) {
    const k = artistKey(name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
  }
  return out;
}

function listenTx(tx: Tx, userId: string, e: ListenEvent, now: string): void {
  const key = trackKey(e.track);
  putTrack(tx, applyListen(getTrack(tx, userId, key, now), e), e.track, now);
  touchArtist(tx, userId, artistOf(e.track), now, (a) => applyArtistListen(a, e));
  const o = listenOutcome(e);
  const featWeight = affinityWeight(o) * 0.5;
  for (const name of featuredArtists(e.track.artist)) {
    touchArtist(tx, userId, { name }, now, (a) => ({
      ...a,
      affinity: a.affinity * 0.9 + featWeight,
      plays: a.plays + (o.skip ? 0 : 1),
      skips: a.skips + (o.skip ? 1 : 0),
    }));
  }
}

function feedbackTx(tx: Tx, userId: string, track: ClientTrack, value: TasteFeedback, now: string): void {
  const row = getTrack(tx, userId, trackKey(track), now);
  putTrack(tx, { ...row, feedback: value }, track, now);
  // Only on a change: liking the same song from two tabs is still one like.
  const nudge = value === row.feedback ? 0 : value === 1 ? LIKE_NUDGE : value === -1 ? DISLIKE_NUDGE : 0;
  if (nudge) {
    touchArtist(tx, userId, artistOf(track), now, (a) => ({ ...a, affinity: a.affinity + nudge }));
    for (const name of featuredArtists(track.artist)) {
      touchArtist(tx, userId, { name }, now, (a) => ({ ...a, affinity: a.affinity + nudge * 0.5 }));
    }
  }
}

export function recordListens(userId: string, events: ListenEvent[]): void {
  if (events.length === 0) return;
  const now = new Date().toISOString();
  write(userId, (tx) => {
    for (const e of events) listenTx(tx, userId, e, now);
  });
  // ponytail: pruned inline on a random ~2% of writes. If it ever shows up in
  // profiles, move it to the DB maintenance worker (lib/dbMaintenanceWorker.ts).
  if (Math.random() < PRUNE_CHANCE) pruneUser(userId);
}

export function setTrackFeedback(userId: string, track: ClientTrack, value: TasteFeedback): void {
  write(userId, (tx) => feedbackTx(tx, userId, track, value, new Date().toISOString()));
}

/** -1 hides the artist from autoplay and every mix, 0 brings it back. */
export function setArtistFeedback(userId: string, artist: { name: string; artistId?: number }, value: 0 | -1): void {
  write(userId, (tx) => touchArtist(tx, userId, artist, new Date().toISOString(), (a) => ({ ...a, feedback: value })));
}

/** Seeds an empty store from the likes and recents a browser already has.
 * Does nothing once the listener has any rows, so it can only ever run once. */
export function importTaste(userId: string, favs: ClientTrack[], recent: ClientTrack[]): number {
  const at = Date.now();
  const now = new Date(at).toISOString();
  return write(userId, (tx) => {
    const has =
      tx.select({ k: T.trackKey }).from(T).where(eq(T.userId, userId)).limit(1).get() ??
      tx.select({ k: A.artistKey }).from(A).where(eq(A.userId, userId)).limit(1).get();
    if (has) return 0;
    const keys = new Set<string>();
    for (const t of favs) {
      feedbackTx(tx, userId, t, 1, now);
      keys.add(trackKey(t));
    }
    // Recents come newest first; a second apart keeps that order in "recent".
    recent.forEach((t, i) => {
      listenTx(tx, userId, { track: t, listenedS: t.duration, durationS: t.duration, ended: true, auto: false, at: at - i * 1000 }, now);
      keys.add(trackKey(t));
    });
    return keys.size;
  });
}

export function clearTaste(userId: string): void {
  write(userId, (tx) => {
    tx.delete(T).where(eq(T.userId, userId)).run();
    tx.delete(A).where(eq(A.userId, userId)).run();
  });
}

/** Keeps a listener to KEEP_TRACKS songs and KEEP_ARTISTS artists. Likes and
 * hides are never dropped: forgetting one would undo something they asked for. */
export function pruneUser(userId: string): void {
  write(userId, (tx) => {
    const count = (table: typeof T | typeof A) =>
      tx.select({ n: sql<number>`count(*)` }).from(table).where(eq(table.userId, userId)).get()?.n ?? 0;
    const tracks = count(T);
    if (tracks > KEEP_TRACKS) {
      const oldest = tx
        .select({ k: T.trackKey })
        .from(T)
        .where(and(eq(T.userId, userId), eq(T.feedback, 0)))
        .orderBy(asc(T.lastPlayedAt))
        .limit(tracks - KEEP_TRACKS);
      tx.delete(T).where(and(eq(T.userId, userId), inArray(T.trackKey, oldest))).run();
    }
    const artists = count(A);
    if (artists > KEEP_ARTISTS) {
      const weakest = tx
        .select({ k: A.artistKey })
        .from(A)
        .where(and(eq(A.userId, userId), eq(A.feedback, 0)))
        .orderBy(sql`abs(${A.affinity})`)
        .limit(artists - KEEP_ARTISTS);
      tx.delete(A).where(and(eq(A.userId, userId), inArray(A.artistKey, weakest))).run();
    }
  });
}

/** Top artists, hidden things, recent keys and mix seeds for one listener. */
export async function readTasteSummary(userId: string): Promise<TasteSummary> {
  return summaries.getOrLoad(userId, async () => {
    const tracks = await db
      .select()
      .from(T)
      .where(eq(T.userId, userId))
      .orderBy(desc(T.lastPlayedAt))
      .limit(READ_CAP);
    const artists = await db.select().from(A).where(eq(A.userId, userId)).limit(READ_CAP);
    return summarize(tracks, artists, Date.now());
  });
}
