import { createContext } from "react";
import { apiOrigin } from "./api-origin";
import { authHeaders, getSessionToken } from "./session";

export interface MusicTrack {
  id: number;
  title: string;
  artist: string;
  artistId?: number;
  album?: string;
  albumId?: number;
  artwork: string;
  duration: number;
  explicit?: boolean;
  isrc?: string;
  isDash?: boolean;
  source?: string;
  /** 30-second Deezer preview MP3 (signed, expires). Played direct from CDN. */
  previewUrl?: string;
  /** Put on the queue by autoplay or the DJ rather than by the listener: the
   * queue shows these under their own header, a song the listener adds goes
   * in front of them, and a quick skip of one counts against its artist. */
  auto?: boolean;
}

export type Track = MusicTrack;

/** The DJ as the player shows it: whether a session is running and the line
 * it last wrote, shown as a caption. */
export interface MusicDjState {
  on: boolean;
  /** Working out the next segment or its line. */
  loading: boolean;
  line: string | null;
}

export interface MusicHostState {
  current: MusicTrack | null;
  queue: MusicTrack[];
  index: number;
  playing: boolean;
  loading: boolean;
  progress: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: boolean;
  streamError: string | null;
  dj: MusicDjState;
}

export const MUSIC_VOLUME_KEY = "flame_music_volume";
export const MUSIC_FAVS_KEY = "flame_music_favs_v2";
export const MUSIC_RECENT_KEY = "flame_music_recent_v2";
// Only read now, to move a pre-server library across once (see the migrated flag).
export const MUSIC_PLAYLISTS_KEY = "flame_music_playlists_v2";
export const MUSIC_PLAYLISTS_MIGRATED_KEY = "flame_music_playlists_migrated";
// Device-local: cloud save skips this prefix (src/lib/cloudSave.ts).
export const MUSIC_QUEUE_KEY = "flame_music_queue_v1";

export const initialMusicState = (): MusicHostState => ({
  current: null,
  queue: [],
  index: 0,
  playing: false,
  loading: false,
  progress: 0,
  duration: 0,
  volume: (() => {
    const v = parseFloat(localStorage.getItem(MUSIC_VOLUME_KEY) || "0.7");
    return isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.7;
  })(),
  muted: false,
  shuffle: false,
  repeat: false,
  streamError: null,
  dj: { on: false, loading: false, line: null },
});

/** A song's place in a queue, for putting a shuffled queue back in order. */
export const queueKey = (t: Pick<MusicTrack, "id" | "source">) => `${t.source ?? ""}:${t.id}`;

/** Shuffle the way other players do it: what is still to come gets one random
 * order, played straight through. Picking a random song for every next one
 * replayed songs a few tracks apart in a playlist and never reached others. */
export function shuffleAfter<T>(queue: T[], index: number, random = Math.random): T[] {
  const rest = queue.slice(index + 1);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [...queue.slice(0, index + 1), ...rest];
}

/** Shuffle off: what is still to come goes back to the list's order (`order`
 * maps queueKey to position), carrying on from the playing song; songs the
 * list did not have (added since) keep their place at the end. */
export function unshuffleAfter(queue: MusicTrack[], index: number, order: Map<string, number>): MusicTrack[] {
  const cur = queue[index] ? (order.get(queueKey(queue[index])) ?? -1) : -1;
  const rank = (t: MusicTrack) => {
    const p = order.get(queueKey(t));
    if (p === undefined) return Number.MAX_SAFE_INTEGER;
    return p > cur ? p : p + order.size;
  };
  const rest = queue.slice(index + 1).map((t, i) => ({ t, i, r: rank(t) }));
  rest.sort((a, b) => a.r - b.r || a.i - b.i);
  return [...queue.slice(0, index + 1), ...rest.map((x) => x.t)];
}

export function streamUrlFor(track: Track): { url: string; isDash: boolean } {
  // Live API origin, not location.origin — these URLs end up in media
  // elements that bypass the window.fetch shim (see lib/api-origin.ts).
  const base = apiOrigin() || window.location.origin;
  // The track's own source, even "tidal": it tells the server a Tidal result
  // has to be matched on YouTube Music by name.
  const source = track.source;

  // No source streams DASH any more. Tidal was the only one, and it now only
  // supplies search results — so even a track persisted with isDash from an
  // older queue goes through the plain stream proxy rather than being handed
  // to shaka, which would choke on the JSON /api/music/manifest returns.
  const url = new URL("/api/music/stream", base);
  url.searchParams.set("id", String(track.id));
  if (track.isrc) url.searchParams.set("isrc", track.isrc);
  if (source) url.searchParams.set("source", source);
  // Anything that isn't already a YouTube Music track is matched on YouTube
  // Music by name, which it can't do without a title and artist.
  if (track.title) url.searchParams.set("title", track.title);
  if (track.artist) url.searchParams.set("artist", track.artist);
  if (track.duration) url.searchParams.set("duration", String(track.duration));
  return { url: url.toString(), isDash: false };
}

// Playing needs an account, and an <audio> element can send neither the
// Authorization header nor a cookie, so its URL carries a play ticket the
// server issues to whoever is signed in. It is a credential for the audio
// routes: kept here in memory and put on the URL as a song is loaded, never
// stored with a queue or anywhere else that outlives the page.
const PLAY_TICKET_PARAM = "k";
// Fetched again once it has less than this left, so the URL a song is loaded
// with outlasts the song.
const PLAY_TICKET_MARGIN_MS = 2 * 60 * 60_000;
const PLAY_TICKET_TIMEOUT_MS = 8000;

// `session` is the token it was issued to. One for another session is never
// used, which is what drops it on a sign-out or a change of account.
let playTicket: { value: string; until: number; session: string } | null = null;
let playTicketJob: Promise<string | null> | null = null;

/** Null when nobody is signed in, or the server no longer takes the session.
 * Rejects when the ticket could not be asked for at all. */
function getPlayTicket(): Promise<string | null> {
  const session = getSessionToken();
  if (!session) {
    playTicket = null;
    return Promise.resolve(null);
  }
  if (playTicket?.session === session && playTicket.until - Date.now() > PLAY_TICKET_MARGIN_MS)
    return Promise.resolve(playTicket.value);
  // One request, however many songs ask while it is out. Timed: every play
  // waits on it, and one that hung would hold them all on a spinner.
  playTicketJob ??= fetch("/api/music/ticket", {
    headers: authHeaders(),
    signal: AbortSignal.timeout(PLAY_TICKET_TIMEOUT_MS),
  })
    .then(async (res) => {
      if (res.status === 401) {
        playTicket = null;
        return null;
      }
      const body = (res.ok ? await res.json() : null) as { ticket?: unknown; expiresIn?: unknown } | null;
      if (typeof body?.ticket !== "string" || typeof body.expiresIn !== "number")
        throw new Error("No play ticket");
      playTicket = { value: body.ticket, until: Date.now() + body.expiresIn * 1000, session };
      return body.ticket;
    })
    .finally(() => {
      playTicketJob = null;
    });
  return playTicketJob;
}

/** The URL a player loads `track` from, or null when it may not: nobody is
 * signed in, and the caller asks them to instead of loading anything. Every
 * path that starts a song ends in one of the two players' load effects
 * (App.tsx in the shell, Music.tsx on its own), and both get the URL here. */
export async function playUrlFor(track: Track): Promise<string | null> {
  if (!getSessionToken()) return null;
  if (track.previewUrl) return track.previewUrl;
  // Saved tracks (playlists/favs/recents) have no stored previewUrl: signed
  // URLs expire, so ask the backend for a fresh one by Deezer id.
  if (/^\d+$/.test(String(track.id))) {
    try {
      const res = await fetch(`/api/music/track/${track.id}`);
      if (res.ok) {
        const data = (await res.json()) as { track?: Track };
        if (data.track?.previewUrl) return data.track.previewUrl;
      }
    } catch { /* fall through to redirect route */ }
  }
  const { url } = streamUrlFor(track);
  return url;
}

/** Posted by a player that refused to load a song for someone signed out.
 * The Music page that is showing asks them to sign in. */
export const MUSIC_SIGN_IN_MESSAGE = "flame:music:sign-in";

const ARTWORK_CACHE_MAX = 500;
const artworkCache = new Map<string, string>();

/**
 * Route album art through the server's caching proxy.
 *
 * The providers answer a browse grid's worth of parallel cover requests with
 * 429 and an HTML body, which shows up as broken images and as a blank icon in
 * the OS media controls. Wrapping at render time rather than rewriting the API
 * response means tracks restored from localStorage (recents, favourites,
 * persisted queues) get the benefit too, and it keeps the proxy pointed at the
 * live API origin, which matters on the CDN build where a bare /api path would
 * resolve against the CDN.
 *
 * Non-http values (same-origin uploads, data: URLs, empty) are passed through.
 */
export function artworkUrl(raw: string | undefined | null): string {
  // Deezer artwork serves direct from its CDN; proxying every cover through
  // the Worker would burn the free daily request quota.
  return raw ?? "";
}

export type MusicCommand =
  | { type: "flame:music:play"; track: MusicTrack; queue: MusicTrack[] }
  | { type: "flame:music:toggle" }
  | { type: "flame:music:pause" }
  | { type: "flame:music:resume" }
  | { type: "flame:music:next" }
  | { type: "flame:music:prev" }
  | { type: "flame:music:seek"; seconds: number }
  | { type: "flame:music:set-volume"; volume: number }
  | { type: "flame:music:toggle-mute" }
  | { type: "flame:music:toggle-shuffle" }
  | { type: "flame:music:toggle-repeat" }
  | { type: "flame:music:select-index"; index: number }
  | { type: "flame:music:queue-add"; track: MusicTrack }
  | { type: "flame:music:queue-next"; track: MusicTrack }
  | { type: "flame:music:queue-remove"; index: number }
  | { type: "flame:music:queue-clear" }
  | { type: "flame:music:queue-reorder"; queue: MusicTrack[] }
  | { type: "flame:music:request-state" }
  /** Play `track` and keep going with songs like it, or (with `artistId`)
   * an artist's radio. */
  | { type: "flame:music:radio-start"; track?: MusicTrack; artistId?: number; artist?: string }
  | { type: "flame:music:dj-start" }
  | { type: "flame:music:dj-stop" }
  /** Like (1), not interested (-1) or neither (0), for a song or an artist.
   * The host drops a disliked song or artist from what is coming up and skips
   * it if it is playing. */
  | {
      type: "flame:music:feedback";
      track?: MusicTrack;
      artist?: { name: string; artistId?: number };
      value: 1 | -1 | 0;
    };

export interface MusicStateMessage {
  type: "flame:music:state";
  state: MusicHostState;
}

/** Sent on every playback tick instead of the whole state, queue included. */
export interface MusicProgressMessage {
  type: "flame:music:progress";
  progress: number;
}

/**
 * The playback position outside React state. `timeupdate` fires ~4 times a
 * second; kept in component state it re-rendered the entire shell each time,
 * so only the leaves that draw it subscribe (via useSyncExternalStore).
 */
export interface ProgressStore {
  get: () => number;
  set: (v: number) => void;
  subscribe: (fn: () => void) => () => void;
}

export function createProgressStore(): ProgressStore {
  let value = 0;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set: (v) => {
      if (v === value) return;
      value = v;
      subs.forEach((fn) => fn());
    },
    subscribe: (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}







export interface PartyMember {
  userId: string;
  username: string;
  avatarUrl: string;
  joinedAt: number;
}

export interface PartyRoster {
  id: string;
  hostId: string;
  openControl: boolean;
  members: PartyMember[];
}


export const SYNCED_PARTY_COMMANDS: ReadonlySet<MusicCommand["type"]> = new Set([
  "flame:music:play",
  "flame:music:toggle",
  "flame:music:pause",
  "flame:music:resume",
  "flame:music:next",
  "flame:music:prev",
  "flame:music:seek",
  "flame:music:select-index",
  "flame:music:queue-add",
  "flame:music:queue-next",
  "flame:music:queue-remove",
  "flame:music:queue-clear",
  "flame:music:queue-reorder",
]);


export type PartyCommand =
  | { type: "flame:party:create" }
  | { type: "flame:party:join"; partyId: string }
  | { type: "flame:party:leave" }
  | { type: "flame:party:set-open-control"; openControl: boolean }
  | { type: "flame:party:request-state" }
  
  | { type: "flame:party:open-chat" }
  
  | { type: "flame:party:open-music" };


export const PARTY_INVITE_KEY = "flame_pending_party_invite";


export interface PartyStateMessage {
  type: "flame:party:state";
  roster: PartyRoster | null;
}


export type PartySyncEvent =
  | { type: "roster"; id: string; hostId: string; openControl: boolean; members: PartyMember[] }
  | { type: "sync"; command: MusicCommand }
  
  | { type: "position"; seconds: number; playing: boolean }
  | { type: "ended" };

export interface ClientAlbum {
  id: number;
  title: string;
  cover: string;
  artist: { id: number; name: string };
  releaseDate?: string;
  numberOfTracks?: number;
  type?: string;
}

export interface ClientArtist {
  id: number;
  name: string;
  picture: string;
}

// Keyed by name, not track: every track of an album asks the same question.
const catalogIds = new Map<string, Promise<number | null>>();

function lookupId(path: string, params: Record<string, string>): Promise<number | null> {
  const key = `${path}?${new URLSearchParams(params)}`;
  let hit = catalogIds.get(key);
  if (!hit) {
    hit = fetch(`/api/music/lookup/${key}`)
      .then(async (r) => {
        if (r.ok) return ((await r.json()) as { id?: number }).id ?? null;
        if (r.status === 404) return null;
        throw new Error(`lookup HTTP ${r.status}`);
      })
      // A clean "no match" stays cached; a failure is worth asking again.
      .catch(() => {
        catalogIds.delete(key);
        return null;
      });
    catalogIds.set(key, hit);
  }
  return hit;
}

/** The Tidal album page for a track. Tidal results carry the id; a track
 * from YouTube Music or SoundCloud only has the album's name, so the
 * server looks it up. Null when there is no album to go to. */
export function albumIdFor(track: Pick<Track, "albumId" | "album" | "artist">): Promise<number | null> {
  if (track.albumId) return Promise.resolve(track.albumId);
  if (!track.album) return Promise.resolve(null);
  return lookupId("album", { artist: track.artist, title: track.album });
}

/** Sources without an artist fill in "Unknown"; that is no artist to open. */
export function hasArtistPage(track: Pick<Track, "artistId" | "artist">): boolean {
  return !!track.artistId || (!!track.artist && !/^unknown( artist)?$/i.test(track.artist.trim()));
}

export function artistIdFor(track: Pick<Track, "artistId" | "artist">): Promise<number | null> {
  if (track.artistId) return Promise.resolve(track.artistId);
  if (!hasArtistPage(track)) return Promise.resolve(null);
  return lookupId("artist", { name: track.artist });
}

/**
 * True inside a shell tab. The shell provides this through context, which is
 * deterministic at first render; the window flag below is only a fallback for
 * framed panes, where no context crosses the frame boundary. Relying on the
 * flag alone left Music in standalone mode (playing locally, toolbar widget
 * on "Nothing playing") whenever the flag was not visible to its chunk.
 */
export const FlameHostContext = createContext(false);

export function isFlameHostAvailable(): boolean {
  try {
    const host = window.parent !== window ? window.parent : window;
    // Bracket access with a string key: the build obfuscates app chunks and
    // can rename dot-accessed properties per chunk, so `host.__flameHost`
    // written by the shell chunk may not be the property read here.
    const flag = (host as unknown as Record<string, unknown>)["__flameHost"];
    return flag === true;
  } catch {
    return false;
  }
}

export const PREFERRED_STREAM_SOURCE_KEY = "flame_music_stream_source";

/**
 * The stream source the user last picked in the music source switcher.
 * localStorage is shared same-origin between the shell (App.tsx) and the Music
 * frame, so this is how the host player learns which source is the pick — no
 * need to thread it through the postMessage protocol.
 */
export function getPreferredStreamSource(): string | null {
  try {
    const v = localStorage.getItem(PREFERRED_STREAM_SOURCE_KEY);
    // Qobuz and ytm were removed as active sources; listeners who had picked
    // either fall back to the default (Tidal) instead of sending a dead source.
    return v && v.length > 0 && v !== "qobuz" && v !== "ytm" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Fired on window by setPreferredStreamSource with the pick as `detail`
 * ("" when cleared). Shell tabs are React roots in one window, and the
 * `storage` event never reaches the document that wrote the key, so an open
 * Music page learns of a pick made in Settings only through this.
 */
export const PREFERRED_STREAM_SOURCE_EVENT = "flame:music-source";

export function setPreferredStreamSource(source: string): void {
  try {
    if (!source) localStorage.removeItem(PREFERRED_STREAM_SOURCE_KEY);
    else localStorage.setItem(PREFERRED_STREAM_SOURCE_KEY, source);
  } catch {
    // Storage unavailable, e.g. private mode — the pick just won't persist.
  }
  // Outside the try: with no storage the open page should still follow the pick.
  try {
    window.dispatchEvent(
      new CustomEvent(PREFERRED_STREAM_SOURCE_EVENT, { detail: source }),
    );
  } catch {
    // No window (tests, SSR) — nobody to tell.
  }
}

/**
 * Follow the pick from this window and, through `storage`, from a Music page
 * in a split-view iframe (a different window, same origin). Null = default.
 */
export function onPreferredStreamSourceChange(
  handler: (source: string | null) => void,
): () => void {
  const fromLocal = (e: Event) =>
    handler((e as CustomEvent<string>).detail || null);
  const fromStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === PREFERRED_STREAM_SOURCE_KEY)
      handler(getPreferredStreamSource());
  };
  window.addEventListener(PREFERRED_STREAM_SOURCE_EVENT, fromLocal);
  window.addEventListener("storage", fromStorage);
  return () => {
    window.removeEventListener(PREFERRED_STREAM_SOURCE_EVENT, fromLocal);
    window.removeEventListener("storage", fromStorage);
  };
}

// The sources the music search can use, in the order SOURCE_ORDER in
// server/routes/music.ts tries them. The Music page's switcher and the
// Settings picker both render this list; keep it in step with the server.
export const MUSIC_SOURCES = [{ id: "deezer", label: "Deezer previews", icon: "" }];

