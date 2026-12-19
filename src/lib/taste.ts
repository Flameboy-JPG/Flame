// What a signed-in listener plays, skips, likes and hides, kept on the server
// (/api/taste) so autoplay, the mixes and the DJ can lean towards it. Guests
// have none of it: every call here is a no-op without a session.

import { getMe } from "./me";
import { MUSIC_FAVS_KEY, MUSIC_RECENT_KEY, type MusicTrack } from "./music";
import { authHeaders, getSessionToken, sessionUserId } from "./session";
import { readJson, writeJson } from "./storage";

export type TasteFeedback = 1 | -1 | 0;

/** One finished or abandoned song, as the player saw it. */
export interface ListenEvent {
  track: MusicTrack;
  /** Seconds actually heard, seeks excluded (the element's `played` ranges). */
  listenedS: number;
  durationS: number;
  ended: boolean;
  /** Put on by autoplay or the DJ rather than picked. */
  auto: boolean;
  /** Epoch ms when it stopped. */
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
  /** Stable per listener: "repeat", "discover", "throwback", "artist:<artistKey>". */
  key: string;
  kind: "repeat" | "discover" | "artist" | "throwback";
  title: string;
  subtitle: string;
  /** Up to four raw cover URLs for the card (wrap with artworkUrl). */
  covers: string[];
  /** Radio seeds, at most five. */
  seeds: MusicTrack[];
  /** Played as they are, with autoplay after (On Repeat, Throwback). */
  tracks?: MusicTrack[];
  artistId?: number;
  discover?: boolean;
}

export interface TasteSummary {
  /** Highest affinity first, hidden artists left out. */
  artists: TasteArtist[];
  hidden: {
    artists: { key: string; name: string }[];
    tracks: { key: string; track: MusicTrack }[];
  };
  /** Track keys of the last 200 songs played, newest first. */
  recent: string[];
  mixes: TasteMix[];
  stats: { plays: number; tracks: number; liked: number };
}

// The same song comes back from Tidal, YouTube Music and SoundCloud under
// different ids and slightly different names, so songs and artists are matched
// on these keys. server/lib/taste.ts carries an identical copy: change both.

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
export function trackKey(t: Pick<MusicTrack, "title" | "artist">): string {
  const title = norm(
    (t.title ?? "")
      .replace(/\s*[([][^)\]]*[)\]]/g, "")
      .replace(/\s+-\s+.*$/, ""),
  );
  return `${title}|${artistKey(primaryArtist(t.artist))}`;
}

/** The likes and recents this browser keeps for the Music page (Music.tsx
 * writes both), for a listener the server knows nothing about yet. */
export function readLocalLibrary(): { favs: MusicTrack[]; recent: MusicTrack[] } {
  const ok = (t: unknown): t is MusicTrack =>
    !!t && typeof (t as MusicTrack).title === "string" && typeof (t as MusicTrack).artist === "string";
  const favs = readJson<unknown>(MUSIC_FAVS_KEY, {});
  const recent = readJson<unknown>(MUSIC_RECENT_KEY, []);
  return {
    favs: favs && typeof favs === "object" && !Array.isArray(favs) ? Object.values(favs).filter(ok) : [],
    recent: Array.isArray(recent) ? recent.filter(ok) : [],
  };
}

const EVENTS_PER_POST = 50;
const BUFFER_MAX = 200;
const FLUSH_MS = 60_000;
const TASTE_TTL_MS = 10 * 60_000;
// An older server without /api/taste, or one that is down, is asked again
// after this rather than on every song.
const TASTE_RETRY_MS = 60_000;
const IMPORTED_KEY = "cherri_music_taste_imported";

/** Whose taste is cached: the account in the token rather than the token,
 * which getMe() rotates under the same account. */
function who(): string | null {
  const token = getSessionToken();
  return token ? (sessionUserId(token) ?? token) : null;
}

// A module array and no React state: one event per song, and nothing draws it.
let buffer: ListenEvent[] = [];
const retried = new WeakSet<ListenEvent>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let pageHooked = false;

function scheduleFlush() {
  flushTimer ??= setTimeout(() => {
    flushTimer = undefined;
    void flushListens();
  }, FLUSH_MS);
}

/** Hooked on the first listen rather than at import, so a page that never
 * plays music never carries the listeners. */
function hookPage() {
  if (pageHooked || typeof window === "undefined") return;
  pageHooked = true;
  window.addEventListener("pagehide", () => void flushListens());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushListens();
  });
}

/** What an element heard of `track`, read before its source changes: the
 * summed `played` ranges, which leave out what a seek jumped over. */
export function listenOf(
  audio: Pick<HTMLMediaElement, "played" | "duration">,
  track: MusicTrack,
  ended: boolean,
): ListenEvent {
  let listenedS = 0;
  for (let i = 0; i < audio.played.length; i++) listenedS += audio.played.end(i) - audio.played.start(i);
  const durationS = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.duration;
  return { track, listenedS, durationS, ended, auto: !!track.auto, at: Date.now() };
}

/** The server's skip rule (listenOutcome in server/lib/taste.ts): left before the
 * end and before 30 s or half the song, whichever is shorter. */
export function wasSkipped(e: ListenEvent): boolean {
  return !e.ended && e.listenedS < Math.min(30, e.durationS / 2);
}

export function recordListen(e: ListenEvent): void {
  if (!getSessionToken()) return;
  buffer.push({ ...e, track: { ...e.track, auto: undefined } });
  if (buffer.length > BUFFER_MAX) buffer.splice(0, buffer.length - BUFFER_MAX);
  hookPage();
  scheduleFlush();
}

async function postEvents(batch: ListenEvent[]): Promise<void> {
  let retry: boolean;
  try {
    // keepalive so a flush from pagehide still lands after the page is gone.
    const res = await fetch("/api/taste/events", {
      method: "POST",
      keepalive: true,
      headers: authHeaders(true),
      body: JSON.stringify({ events: batch }),
    });
    retry = res.status === 429 || res.status >= 500;
  } catch {
    retry = true;
  }
  if (!retry) return;
  // Once: a server that keeps refusing them would otherwise grow the buffer
  // into a resend of the same plays every minute.
  const again = batch.filter((e) => !retried.has(e));
  if (again.length === 0) return;
  for (const e of again) retried.add(e);
  buffer.unshift(...again);
  if (buffer.length > BUFFER_MAX) buffer.splice(0, buffer.length - BUFFER_MAX);
  scheduleFlush();
}

/** Sends what is buffered. Every request is started before the first await,
 * which is what lets a pagehide handler call this and be done. */
export async function flushListens(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  if (!getSessionToken()) {
    buffer = [];
    return;
  }
  const posts: Promise<void>[] = [];
  while (buffer.length > 0) posts.push(postEvents(buffer.splice(0, EVENTS_PER_POST)));
  await Promise.all(posts);
}

let cache: { user: string; value: TasteSummary | null; until: number } | null = null;
let inflight: { user: string; promise: Promise<TasteSummary | null> } | null = null;
let fetchSeq = 0;
const listeners = new Set<() => void>();

function setCache(user: string | null, value: TasteSummary | null, until: number) {
  const before = peekTaste();
  cache = user ? { user, value, until } : null;
  if (peekTaste() !== before) for (const fn of listeners) fn();
}

function parseSummary(v: unknown): TasteSummary | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<TasteSummary>;
  const list = <T>(x: unknown): T[] => (Array.isArray(x) ? x : []);
  return {
    artists: list(s.artists),
    hidden: { artists: list(s.hidden?.artists), tracks: list(s.hidden?.tracks) },
    recent: list(s.recent),
    mixes: list(s.mixes),
    stats: {
      plays: Number(s.stats?.plays) || 0,
      tracks: Number(s.stats?.tracks) || 0,
      liked: Number(s.stats?.liked) || 0,
    },
  };
}

/** The last summary fetched, without waiting. */
export function peekTaste(): TasteSummary | null {
  return cache && cache.user === who() ? cache.value : null;
}

/** null for a guest or when the server can't be reached. */
export function getTaste(force = false): Promise<TasteSummary | null> {
  const user = who();
  if (!user) {
    if (cache) setCache(null, null, 0);
    return Promise.resolve(null);
  }
  if (!force) {
    if (inflight?.user === user) return inflight.promise;
    if (cache?.user === user && Date.now() < cache.until) return Promise.resolve(cache.value);
  }
  const seq = ++fetchSeq;
  const promise = fetch("/api/taste", { headers: authHeaders() })
    .then(async (res) => (res.ok ? parseSummary(await res.json()) : null))
    .catch(() => null)
    .then((value) => {
      if (inflight?.promise === promise) inflight = null;
      // A newer fetch (a refetch after feedback) or another account owns the
      // cache now.
      if (seq !== fetchSeq || who() !== user) return value;
      // A failure keeps the last good copy for peekTaste.
      const kept = cache?.user === user ? cache.value : null;
      setCache(user, value ?? kept, Date.now() + (value ? TASTE_TTL_MS : TASTE_RETRY_MS));
      return value;
    });
  inflight = { user, promise };
  return promise;
}

export function onTasteChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Hidden songs and artists change in the cached copy at once, so autoplay
 * stops picking them before the refetch lands. */
function applyFeedback(
  target: { track?: MusicTrack; artist?: { name: string } },
  value: TasteFeedback,
) {
  const s = peekTaste();
  if (!s || !cache) return;
  let { hidden, artists } = s;
  if (target.track) {
    const key = trackKey(target.track);
    const tracks = hidden.tracks.filter((h) => h.key !== key);
    if (value === -1) tracks.unshift({ key, track: target.track });
    hidden = { ...hidden, tracks };
  } else if (target.artist) {
    const key = artistKey(target.artist.name);
    const list = hidden.artists.filter((a) => a.key !== key);
    if (value === -1) {
      list.unshift({ key, name: target.artist.name });
      artists = artists.filter((a) => a.key !== key);
    }
    hidden = { ...hidden, artists: list };
  }
  setCache(cache.user, { ...s, hidden, artists }, cache.until);
}

export async function sendFeedback(
  target: { track?: MusicTrack; artist?: { name: string; artistId?: number } },
  value: TasteFeedback,
): Promise<boolean> {
  if (!getSessionToken() || (!target.track && !target.artist)) return false;
  applyFeedback(target, value);
  const body = target.track
    ? { track: { ...target.track, auto: undefined }, value }
    : { artist: target.artist, value };
  let ok = false;
  try {
    const res = await fetch("/api/taste/feedback", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify(body),
    });
    ok = res.ok;
  } catch {
    // The refetch below puts the cached copy back to what the server has.
  }
  void getTaste(true);
  return ok;
}

export async function clearTaste(): Promise<boolean> {
  const user = who();
  if (!user) return false;
  try {
    const res = await fetch("/api/taste", { method: "DELETE", headers: authHeaders() });
    if (!res.ok) return false;
  } catch {
    return false;
  }
  // Plays still in the buffer would put some of it straight back.
  buffer = [];
  fetchSeq++;
  setCache(user, null, 0);
  void getTaste(true);
  return true;
}

let importing = false;

/** Seeds a new taste store from the likes and recents this browser already
 * has, once per account. */
export async function importTasteOnce(): Promise<void> {
  if (importing || !getSessionToken()) return;
  importing = true;
  try {
    const me = await getMe().catch(() => null);
    if (!me?.id) return;
    const stored = readJson<unknown>(IMPORTED_KEY, []);
    const done = Array.isArray(stored) ? stored.filter((x): x is string => typeof x === "string") : [];
    if (done.includes(me.id)) return;
    const { favs, recent } = readLocalLibrary();
    if (favs.length > 0 || recent.length > 0) {
      const res = await fetch("/api/taste/import", {
        method: "POST",
        headers: authHeaders(true),
        // ponytail: favourites are keyed by numeric id, which objects order
        // by number rather than by when they were liked, so past 500 the cut
        // is arbitrary; nobody that far in is short of signal.
        body: JSON.stringify({ favs: favs.slice(0, 500), recent: recent.slice(0, 30) }),
      });
      // An older server (404) or a hiccup: asked again on the next start.
      if (!res.ok) return;
    }
    try {
      writeJson(IMPORTED_KEY, [...done, me.id].slice(-20));
    } catch {
      // Storage full: the server ignores a second import for an account that
      // already has plays, so asking again costs one request.
    }
    void getTaste(true);
  } catch {
    // Network: asked again on the next start.
  } finally {
    importing = false;
  }
}
