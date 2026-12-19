import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createReadStream, promises as fsp } from "node:fs";
import path from "node:path";
import {
  tidalApi,
  tidalCoverUrl,
  tidalPlaylistTracks,
  tidalSearchTracks,
  tidalStreamTrack,
  toClientTrack,
  type ClientTrack,
  type MusicSource,
  type TidalAlbum,
  type TidalArtist,
  type TidalTrack,
} from "../lib/tidal";
import { proxyUpstreamRanged } from "../lib/rangeProxy";
import {
  MONOCHROME_ID_RE,
  MonochromeNotFoundError,
  enrichWithTidalMetadata,
  filterReleasesByAvailable,
  findMonochromeArtist,
  findMonochromeRelease,
  matchAlbumTracksToStreamer,
  monochromeTracksEnabled,
  normalizeCatalogText,
  resolveMonochromeTrack,
  searchMonochromeReleases,
  searchMonochromeTracks,
} from "../lib/monochromeTracks";
import musicSources from "../config/music-sources.json";
import {
  isYtmVideoId,
  ytmMimeType,
  ytmStoredFile,
} from "../lib/ytm";
import { getArt, isAllowedArtUrl, openArt } from "../lib/artCache";
import { startCacheSweep, touchIfStale } from "../lib/cacheSweep";
import { musicSourceBreaker, SourceParkedError } from "../lib/sourceBreaker";
import { LruCache } from "../lib/userCache";
import { parseRadioRequest, recommend, resolveTidalTrack } from "../lib/recs";
import {
  PLAY_TICKET_TTL_SECONDS,
  createPlayTicket,
  getUserFromAccessToken,
  verifyPlayTicket,
} from "../lib/auth";
import { requireActor } from "../lib/requireActor";

/**
 * Release a response we're not going to read.
 *
 * An un-consumed `Response` body keeps its socket and the buffers behind it
 * alive until GC gets around to it. On the happy path that never matters,
 * because the success branch reads the body via .json()/.text(). It matters a
 * great deal on error paths: when the upstreams are unhealthy, every play
 * cascades through five providers and each failed leg abandons a live body.
 * That is a slow OOM that only shows up when something else is already broken.
 */
function discard(res: { body?: { cancel(): Promise<void> } | null }): void {
  res.body?.cancel().catch(() => {});
}

// Instance lists live in music-sources.json — edit that file to add/remove/
// reorder mirrors (first entry wins) without touching code. An env var with
// the same name still overrides the whole list (comma-separated) if set, for
// per-deployment tweaks without editing the checked-in file.
function sourceBases(envVar: string, fallback: string[]): string[] {
  const raw = process.env[envVar];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const MUSIC_API_BASES = sourceBases(
  "MUSIC_API_BASES",
  musicSources.musicApiBases,
);
// The standalone yt-dlp-backed SoundCloud service (soundcloud-backend/). It
// reaches SoundCloud through yt-dlp rather than the api-v2 client_id flow, so
// it keeps working when the scraped client_id is dead or rate-limited — which
// is the whole reason it exists as a separate fallback from "soundcloud".
const SCDLP_BASES = sourceBases("SC_DLP_BASES", musicSources.scdlpBases);

const MUSIC_TIMEOUT_MS = 4000;

// The ytm source resolves to an audio file this same server holds on disk, and
// every consumer of a StreamResult (the playability probe, the /api/music
// stream proxy) takes an absolute URL. Point them back at our own listener
// rather than at the public hostname: a loopback hop costs nothing and keeps
// working when the deploy sits behind Caddy under a name we don't know here.
const SELF_ORIGIN = `http://127.0.0.1:${Number(process.env.BACKEND_PORT) || 2001}`;

// Tidal's own playback path (DASH manifests relayed through a third-party
// audio proxy, plus the Deezer and Qobuz ISRC resolvers that sat beside it) is
// gone: Tidal now only supplies search results and metadata, and every stream
// is resolved by ytm. That removed the
// audio-proxy segment relay and the expired-cert workaround along with it.

interface TidalSearchResp {
  data?: {
    items?: TidalTrack[];
    totalNumberOfItems?: number;
  };
}

interface ClientAlbum {
  id: number;
  title: string;
  cover: string;
  artist: { id: number; name: string };
  releaseDate?: string;
  numberOfTracks?: number;
  type?: string;
}

interface ClientArtist {
  id: number;
  name: string;
  picture: string;
}

interface SoundcloudTrack {
  id: number;
  title: string;
  user: {
    username: string;
    avatar_url?: string;
    permalink_url?: string;
  };
  artwork_url?: string;
  duration: number;
  explicit?: boolean;
  isrc?: string | null;
  permalink_url: string;
  stream_url?: string;
  tag_list?: string;
  description?: string;
  genre?: string;
  release_year?: number;
  play_count?: number;
  likes_count?: number;
  reposts_count?: number;
}

interface SoundcloudTranscoding {
  url: string;
  format: { protocol: "progressive" | "hls"; mime_type: string };
  quality?: string;
}

interface SoundcloudTrackInfo extends SoundcloudTrack {
  stream_url?: string;
  downloadable?: boolean;
  download_url?: string;
  media?: { transcodings?: SoundcloudTranscoding[] };
}

interface SoundcloudSearchResp {
  collection?: SoundcloudTrack[];
  total_results?: number;
}

interface SoundcloudPlaylist {
  id: number;
  title: string;
  user: {
    username: string;
    avatar_url?: string;
  };
  tracks: SoundcloudTrack[];
  track_count: number;
  artwork_url?: string;
  permalink_url: string;
  description?: string;
}

type SourcePriority = MusicSource;

/** Sources that search but never stream. SoundCloud stays search-only;
 * its results resolve to Tidal by name when played. */
const SEARCH_ONLY_SOURCES: ReadonlySet<SourcePriority> = new Set<SourcePriority>(
  ["scdlp", "soundcloud"],
);

/** Canonical source order for search fallback and ping. Keep in sync with
 * MUSIC_SOURCES in src/lib/music.ts. */
const SOURCE_ORDER: SourcePriority[] = [
  "tidal",
  "scdlp",
  "soundcloud",
];

/** Where audio comes from, in tiers: monochrome (the env-configured track
 * streamer via MONOCHROME_TRACKS_URL) is primary, matching Tidal metadata by
 * ISRC or artist + title + duration. Tier 2 falls back to the Tidal stream API
 * when a track isn't found, and Tier 3 checks local disk / R2 cache for legacy
 * ytm video ids without touching Invidious. */
const STREAM_TIERS: SourcePriority[][] = [["monochrome"], ["tidal"], ["ytm"]];

let currentSourcePriority: SourcePriority = "tidal";
const sourceLatencies: Map<SourcePriority, number> = new Map();
let lastPingTime = 0;

/* Stream proxy instrumentation, read by /api/system/memory.
 *
 * `open` is the number of upstream audio streams currently being piped. If it
 * climbs and never comes back down, streams are not being torn down when the
 * client goes away — which is exactly the shape of a native memory leak that
 * the JS heap cannot see, because the buffered audio lives in the stream
 * plumbing rather than in any JS object we hold. */
const streamProxy = { open: 0, started: 0, finished: 0 };
export function musicStats() {
  return { ...streamProxy, sources: musicSourceBreaker.stats() };
}
const PING_INTERVAL = 300000;

let cachedClientId: string | null = null;
let clientIdExpiry: number = 0;

function tidalArtistPictureUrl(
  picture: string | null | undefined,
  size = 320,
): string {
  if (!picture) return "";
  return `https://resources.tidal.com/images/${picture.replace(/-/g, "/")}/${size}x${size}.jpg`;
}

function toClientAlbum(a: any): ClientAlbum {
  const artist =
    a.artist || (Array.isArray(a.artists) ? a.artists[0] : null) || {};
  return {
    id: a.id,
    title: a.title || "Unknown Album",
    cover: tidalCoverUrl(a.cover),
    artist: { id: artist.id || 0, name: artist.name || "Unknown" },
    releaseDate: a.releaseDate,
    numberOfTracks: a.numberOfTracks,
    type: a.type,
  };
}

function toClientArtist(a: any): ClientArtist {
  return {
    id: a.id,
    name: a.name || "Unknown Artist",
    picture: tidalArtistPictureUrl(a.picture || a.selectedAlbumCoverFallback),
  };
}

function soundcloudArtworkUrl(url: string | undefined, size = 500): string {
  if (!url) return "";
  return url.replace(/-(t500x500|large|original)/, `-t${size}x${size}`);
}

function musicError(
  reply: FastifyReply,
  status: number,
  message: string,
  extra?: Record<string, unknown>,
) {
  reply.code(status);
  return reply.send({ error: message, ...extra });
}

// Playing needs an account; browsing does not. The routes that hand out audio
// (or a URL to it) take the session two ways: the Authorization header, which
// fetch() callers send, or a play ticket in this query key, for an <audio>
// element, which can send neither a header nor a cookie. The ticket is tried
// first: it costs one HMAC, and it is what every Range request carries.
export const PLAY_TICKET_PARAM = "k";

/** Has already replied when it returns false, as requireActor does. */
async function requirePlay(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const ticket = (req.query as Record<string, unknown>)[PLAY_TICKET_PARAM];
  if (verifyPlayTicket(ticket) || (await getUserFromAccessToken(req))) return true;
  musicError(reply, 401, "Sign in to play music.");
  return false;
}

// This server's own requests to its gated ytm route (the playability probe,
// the stream route's fallback) are requests like any other. The ticket goes on
// at the fetch and only for our own listener: never to another host, and never
// into a StreamResult, which /track and /manifest send to the client.
function withOwnTicket(url: string): string {
  if (!url.startsWith(`${SELF_ORIGIN}/`)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${PLAY_TICKET_PARAM}=${createPlayTicket("server")}`;
}

const SC_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const SC_CLIENT_ID_RE = /client_id\s*[:=]\s*\\?"?([a-zA-Z0-9]{20,})/;

async function scFetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": SC_UA } });
  return res.text();
}

/** A client_id is valid if the API doesn't reject it as unauthorized. */
async function clientIdWorks(id: string): Promise<boolean> {
  try {
    const u = new URL("https://api-v2.soundcloud.com/resolve");
    u.searchParams.set("url", "https://soundcloud.com/discover");
    u.searchParams.set("client_id", id);
    const r = await fetch(u.toString(), { headers: { "User-Agent": SC_UA } });
    return r.status !== 401 && r.status !== 403;
  } catch {
    return false;
  }
}

async function getSoundcloudClientId(): Promise<string> {
  const fallbackId = process.env.SOUNDCLOUD_CLIENT_ID;
  if (fallbackId) return fallbackId;

  try {
    const html = await scFetchText("https://soundcloud.com/");

    const assetUrls = [
      ...html.matchAll(
        /src="(https:\/\/a-v2\.(?:sndcdn|soundcloud)\.com\/assets\/[^"]+\.js)"/g,
      ),
    ]
      .map((m) => m[1])
      .reverse();

    let firstFound: string | null = null;
    for (const jsUrl of assetUrls) {
      const js = await scFetchText(jsUrl);
      const m = js.match(SC_CLIENT_ID_RE);
      if (!m) continue;
      const id = m[1];
      if (firstFound === null) firstFound = id;
      // Prefer an id we can confirm still works; otherwise keep the first seen.
      if (await clientIdWorks(id)) return id;
    }
    if (firstFound) return firstFound;

    throw new Error("Could not extract client_id");
  } catch (error) {
    console.error("Failed to get SoundCloud client_id:", error);
    throw new Error("No SoundCloud client_id available");
  }
}

async function getValidClientId(): Promise<string> {
  if (cachedClientId && Date.now() < clientIdExpiry) {
    return cachedClientId;
  }
  cachedClientId = await getSoundcloudClientId();
  clientIdExpiry = Date.now() + 3600000;
  return cachedClientId;
}

async function soundcloudApiRequest<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const clientId = await getValidClientId();
  const url = new URL(path, "https://api-v2.soundcloud.com");

  url.searchParams.set("client_id", clientId);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MUSIC_TIMEOUT_MS);

  try {
    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "application/json, */*",
        Origin: "https://soundcloud.com",
        Referer: "https://soundcloud.com/",
      },
    });
    clearTimeout(timeout);

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        cachedClientId = null;
      }
      throw new Error(`SoundCloud API error: ${response.status}`);
    }

    return (await response.json()) as T;
  } catch (error) {
    clearTimeout(timeout);
    throw error;
  }
}

function toSoundcloudClientTrack(track: SoundcloudTrack): ClientTrack {
  return {
    id: track.id,
    title: track.title,
    artist: track.user.username,
    album: track.genre || undefined,
    artwork: soundcloudArtworkUrl(track.artwork_url || track.user.avatar_url),
    duration: Math.floor(track.duration / 1000),
    explicit: track.explicit || false,
    isrc: track.isrc || undefined,
    source: "soundcloud",
    permalinkUrl: track.permalink_url,
  };
}

async function callMusicApi<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
  bases: string[] = MUSIC_API_BASES,
): Promise<T> {
  // Every base is asked at once and the first answer wins; the rest are
  // aborted rather than read to completion, which used to pull every
  // upstream's full body into memory for nothing.
  const controllers: AbortController[] = [];
  const makeRequest = async (base: string): Promise<T> => {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const ctrl = new AbortController();
    controllers.push(ctrl);
    const t = setTimeout(() => ctrl.abort(), MUSIC_TIMEOUT_MS);
    try {
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Accept: "application/json, */*",
          "Accept-Language": "en-US,en;q=0.9",
          Origin: "https://listen.tidal.com",
          Referer: "https://listen.tidal.com/",
        },
      });
      clearTimeout(t);
      if (!r.ok) {
        discard(r);
        throw new Error(`HTTP ${r.status}`);
      }
      return (await r.json()) as T;
    } catch (e) {
      clearTimeout(t);
      throw e;
    }
  };

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let remaining = bases.length;
    const errors: string[] = [];

    for (const base of bases) {
      makeRequest(base).then(
        (result) => {
          if (!settled) {
            settled = true;
            resolve(result);
            for (const c of controllers) c.abort();
          }
        },
        (err) => {
          errors.push(
            `${base}: ${err instanceof Error ? err.message : String(err)}`,
          );
          remaining--;
          if (remaining === 0 && !settled) {
            reject(
              new Error(`All music upstreams failed: ${errors.join(" | ")}`),
            );
          }
        },
      );
    }
  });
}

// Health probes run under Promise.all, so one hanging upstream stalls the whole
// ping — and /api/music/source and /api/music/ping along with it. A dead mirror
// that accepts the connection and never answers would otherwise hold the
// request open indefinitely.
const PING_REQUEST_TIMEOUT_MS = 3000;
const PING_TOTAL_TIMEOUT_MS = 8000;

/** A bounded fetch for probes. */
async function pingFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PING_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Caps a probe that can't be given an abort signal — tidalSearchTracks and
 * yt-search both wrap their own transports. The underlying work may keep
 * running, but the ping stops waiting on it. */
function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} ping exceeded ${ms}ms`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer)) as Promise<T>;
}

async function testSourceLatency(source: SourcePriority): Promise<number> {
  const start = Date.now();
  try {
    await withDeadline(probeSource(source), PING_TOTAL_TIMEOUT_MS, source);
    const latency = Date.now() - start;
    sourceLatencies.set(source, latency);
    return latency;
  } catch (err) {
    console.log(`${source} ping failed:`, err);
    sourceLatencies.set(source, Infinity);
    return Infinity;
  }
}

async function probeSource(source: SourcePriority): Promise<void> {
  {
    switch (source) {
      case "tidal": {
        await tidalSearchTracks("test", 1);
        break;
      }
      case "soundcloud": {
        const clientId = await getValidClientId();
        const url = new URL("https://api-v2.soundcloud.com/tracks");
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("q", "test");
        url.searchParams.set("limit", "1");
        const res = await pingFetch(url.toString(), {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Accept: "application/json",
          },
        });
        if (!res.ok) {
          discard(res);
          throw new Error(`SoundCloud HTTP ${res.status}`);
        }
        break;
      }
      case "scdlp": {
        if (SCDLP_BASES.length === 0) throw new Error("No scdlp base");
        let success = false;
        for (const base of SCDLP_BASES) {
          try {
            const res = await pingFetch(
              `${base.replace(/\/+$/, "")}/api/music/status`,
            );
            if (!res.ok) {
              discard(res);
              continue;
            }
            const data = (await res.json()) as { ok?: boolean };
            if (data.ok) {
              success = true;
              break;
            }
          } catch {
            continue;
          }
        }
        if (!success) throw new Error("No scdlp base responded");
        break;
      }
    }
  }
}

let pingInFlight = false;

function schedulePing() {
  const now = Date.now();
  if (pingInFlight) return;
  if (now - lastPingTime < PING_INTERVAL && sourceLatencies.size > 0) return;
  pingInFlight = true;
  pingAllSources().finally(() => {
    pingInFlight = false;
  });
}

async function pingAllSources() {
  const now = Date.now();
  lastPingTime = now;

  try {
    await getValidClientId();
  } catch (e) {
    console.log("SoundCloud client ID unavailable:", e);
    sourceLatencies.set("soundcloud", Infinity);
  }

  const pinged = SOURCE_ORDER;
  const results = await Promise.all(pinged.map(testSourceLatency));

  const workingSources: SourcePriority[] = [];
  const sourceLatencyMap: Record<string, number> = {};

  results.forEach((lat, idx) => {
    const source = pinged[idx];
    sourceLatencyMap[source] = lat;
    if (lat !== Infinity) {
      workingSources.push(source);
    }
  });

  const preferred = pinged.find((s) => workingSources.includes(s));
  if (preferred) currentSourcePriority = preferred;

  console.log(
    `[SourcePing] Current: ${currentSourcePriority}, Latencies:`,
    sourceLatencyMap,
  );
}

// Album and artist pages go to api.tidal.com first. They used to go only
// through the hifi mirrors, and by 2026-09-29 one of eleven still answered.
// The mirror stays as the fallback.
const TIDAL_ID_RE = /^\d{1,12}$/;
export const LOOKUP_MAX_LENGTH = 200;

// Every search, album page and name lookup asks api.tidal.com from this one
// box, and listeners open the same few albums and repeat the same queries, so
// an answer is kept for a while instead of asked for again per request. A
// failure is not kept.
const tidalCache = new LruCache<unknown>("tidalCatalog", 3000, 20 * 60_000, Date.now, false);
const tidalInFlight = new Map<string, Promise<unknown>>();
function cachedTidal<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = tidalCache.get(key);
  if (hit !== undefined) return Promise.resolve(hit as T);
  // Concurrent asks for the same thing share one request.
  let job = tidalInFlight.get(key) as Promise<T> | undefined;
  if (!job) {
    job = fn()
      .then((value) => {
        tidalCache.set(key, value);
        return value;
      })
      .finally(() => tidalInFlight.delete(key));
    tidalInFlight.set(key, job);
  }
  return job;
}

const isNotFound = (err: unknown) => err instanceof Error && /→ 404$/.test(err.message);

type TidalPage<T> = { items?: T[]; totalNumberOfItems?: number };

function tidalAlbumPage(id: string): Promise<{ album: ClientAlbum; tracks: ClientTrack[] }> {
  return cachedTidal(`album:${id}`, () => fetchTidalAlbumPage(id));
}

async function fetchTidalAlbumPage(id: string): Promise<{ album: ClientAlbum; tracks: ClientTrack[] }> {
  type Item = { item?: TidalTrack; type?: string };
  const [albumRaw, first] = await Promise.all([
    tidalApi<TidalAlbum>(`/v1/albums/${id}`),
    tidalApi<TidalPage<Item>>(`/v1/albums/${id}/items`, { limit: 100 }),
  ]);
  const items = [...(first.items ?? [])];
  // Box sets run past one page; 500 tracks is plenty for a page anyone scrolls.
  for (let offset = 100; offset < Math.min(first.totalNumberOfItems ?? 0, 500); offset += 100)
    items.push(...((await tidalApi<TidalPage<Item>>(`/v1/albums/${id}/items`, { limit: 100, offset })).items ?? []));
  return {
    album: toClientAlbum(albumRaw),
    // Albums can carry music videos between the tracks.
    tracks: items.filter((i) => i.type === "track" && i.item?.id).map((i) => toClientTrack(i.item!)),
  };
}

const byReleaseDesc = (a: ClientAlbum, b: ClientAlbum) => (b.releaseDate || "").localeCompare(a.releaseDate || "");

/** Tidal lists every edition of a release (explicit, clean, Dolby Atmos,
 * regional) as its own album, so an artist page showed "Man's Best Friend
 * (Bonus Track Version)" six times. Editions share a release date, which
 * keeps two different "Greatest Hits" apart. Each release keeps the place of
 * its first edition and shows its explicit stereo one, the original. */
export function uniqueReleases(albums: TidalAlbum[]): ClientAlbum[] {
  const best = new Map<string, TidalAlbum>();
  const rank = (a: TidalAlbum) => (a.explicit ? 2 : 0) + (a.audioModes?.includes("STEREO") ? 1 : 0);
  for (const a of albums) {
    const c = toClientAlbum(a);
    const key = `${c.artist.name}|${c.title}|${c.releaseDate ?? ""}`.toLowerCase().replace(/[‘’]/g, "'");
    const kept = best.get(key);
    if (!kept) best.set(key, a);
    else if (rank(a) > rank(kept)) {
      // Re-setting an existing key keeps its insertion position.
      best.set(key, a);
    }
  }
  return [...best.values()].map(toClientAlbum);
}

function tidalArtistPage(id: string) {
  return cachedTidal(`artist:${id}`, () => fetchTidalArtistPage(id));
}

async function fetchTidalArtistPage(id: string) {
  const [artistRaw, albums, eps, top, bioRaw, compilations] = await Promise.all([
    tidalApi<TidalArtist>(`/v1/artists/${id}`),
    tidalApi<TidalPage<TidalAlbum>>(`/v1/artists/${id}/albums`, { limit: 50 }),
    tidalApi<TidalPage<TidalAlbum>>(`/v1/artists/${id}/albums`, { filter: "EPSANDSINGLES", limit: 50 }),
    tidalApi<TidalPage<TidalTrack>>(`/v1/artists/${id}/toptracks`, { limit: 15 }),
    tidalApi<{ text?: string; summary?: string }>(`/v1/artists/${id}/bio`).catch(() => null),
    tidalApi<TidalPage<TidalAlbum>>(`/v1/artists/${id}/albums`, { filter: "COMPILATIONS", limit: 24 }).catch(() => ({ items: [] as TidalAlbum[] })),
  ]);
  const mainAlbums = uniqueReleases(albums.items ?? []).sort(byReleaseDesc);
  const mainEps = uniqueReleases(eps.items ?? []).sort(byReleaseDesc);
  const seenIds = new Set([...mainAlbums, ...mainEps].map((a) => a.id));
  const rawAppears = uniqueReleases(compilations.items ?? [])
    .filter((a) => !seenIds.has(a.id))
    .sort(byReleaseDesc);
  // Real artist features first, generic "Various Artists" compilations last.
  const nonVa = rawAppears.filter((a) => !/^various artists$/i.test(a.artist.name.trim()));
  const appearsOn = (nonVa.length >= 4 ? nonVa : [...nonVa, ...rawAppears.filter((a) => /^various artists$/i.test(a.artist.name.trim()))]).slice(0, 12);
  const bio = typeof bioRaw?.text === "string" && bioRaw.text.trim() ? bioRaw.text.trim() : null;
  return {
    artist: toClientArtist(artistRaw),
    albums: mainAlbums,
    eps: mainEps,
    tracks: (top.items ?? []).map(toClientTrack),
    bio,
    appearsOn,
  };
}

/** Tidal has no similar-albums answer for most singles and EPs; the artist's
 * other releases are the next best thing to show under one. */
function tidalSimilarAlbums(id: string): Promise<ClientAlbum[]> {
  return cachedTidal(`similar-albums:${id}`, () => fetchTidalSimilarAlbums(id));
}

async function fetchTidalSimilarAlbums(id: string): Promise<ClientAlbum[]> {
  // Only "none" (Tidal answers 404) falls back; a timeout or 429 must fail
  // rather than get cached as this album's answer.
  const similar = await tidalApi<TidalPage<TidalAlbum>>(`/v1/albums/${id}/similar`, { limit: 12 }).catch((err) => {
    if (isNotFound(err)) return null;
    throw err;
  });
  if (similar?.items?.length) return uniqueReleases(similar.items);
  const album = toClientAlbum(await tidalApi<TidalAlbum>(`/v1/albums/${id}`));
  if (!album.artist.id) return [];
  const [albums, eps] = await Promise.all([
    tidalApi<TidalPage<TidalAlbum>>(`/v1/artists/${album.artist.id}/albums`, { limit: 12 }),
    tidalApi<TidalPage<TidalAlbum>>(`/v1/artists/${album.artist.id}/albums`, { filter: "EPSANDSINGLES", limit: 12 }),
  ]);
  let others = uniqueReleases([...(albums.items ?? []), ...(eps.items ?? [])])
    .filter((a) => String(a.id) !== id && a.title.toLowerCase() !== album.title.toLowerCase());
  if (monochromeTracksEnabled() && !musicSourceBreaker.isOpen("monochrome")) {
    const artistCatalog = await findMonochromeArtist(album.artist.name);
    if (artistCatalog.status === "found") {
      others = filterReleasesByAvailable(others, artistCatalog.data.releases, { checkArtist: false });
    } else if (artistCatalog.status === "not_found") {
      others = [];
    }
  }
  return others.slice(0, 12);
}

/** Filters a Tidal artist page against the configured streamer's discography so
 * albums, EPs, singles, and popular tracks only show playable material while
 * keeping Tidal's artwork, bio, and numeric artist/album ids intact. */
async function applyStreamerArtistFilter<
  T extends {
    artist: ClientArtist;
    albums: ClientAlbum[];
    eps: ClientAlbum[];
    tracks: ClientTrack[];
    appearsOn?: ClientAlbum[];
  },
>(page: T): Promise<T> {
  if (!monochromeTracksEnabled() || musicSourceBreaker.isOpen("monochrome")) return page;
  const lookup = await findMonochromeArtist(page.artist.name);
  if (lookup.status === "error") return page;
  if (lookup.status === "not_found") {
    return {
      ...page,
      albums: [],
      eps: [],
      tracks: [],
      ...(page.appearsOn ? { appearsOn: [] } : {}),
    };
  }

  const { releases, topTracks } = lookup.data;
  const albums = filterReleasesByAvailable(page.albums, releases, { checkArtist: false });
  const eps = filterReleasesByAvailable(page.eps, releases, { checkArtist: false });
  const appearsOn = page.appearsOn
    ? filterReleasesByAvailable(page.appearsOn, releases, { checkArtist: false })
    : undefined;

  const albumByTitle = new Map<string, ClientAlbum>();
  for (const rel of [...albums, ...eps, ...(appearsOn ?? [])]) {
    const k = normalizeCatalogText(rel.title);
    if (k && !albumByTitle.has(k)) albumByTitle.set(k, rel);
  }

  let tracks: ClientTrack[];
  if (topTracks.length > 0) {
    tracks = enrichWithTidalMetadata(topTracks, page.tracks).map((t) => {
      const albumMatch = t.album ? albumByTitle.get(normalizeCatalogText(t.album)) : undefined;
      return {
        ...t,
        artistId: t.artistId ?? page.artist.id,
        album: t.album || albumMatch?.title,
        albumId: t.albumId ?? albumMatch?.id,
        artwork: t.artwork || albumMatch?.cover || "",
      };
    });
  } else {
    tracks = page.tracks.filter((t) => t.album && albumByTitle.has(normalizeCatalogText(t.album)));
  }

  return {
    ...page,
    albums,
    eps,
    tracks,
    ...(appearsOn !== undefined ? { appearsOn } : {}),
  };
}

/** Matches Tidal album tracks against the configured streamer release so every
 * track carries its playable native snowflake id and unavailable tracks drop. */
async function applyStreamerAlbumFilter(page: {
  album: ClientAlbum;
  tracks: ClientTrack[];
}): Promise<{ album: ClientAlbum; tracks: ClientTrack[] }> {
  if (!monochromeTracksEnabled() || musicSourceBreaker.isOpen("monochrome")) return page;
  const lookup = await findMonochromeRelease(page.album.artist.name, page.album.title);
  if (lookup.status === "error") return page;
  if (lookup.status === "not_found") {
    return { album: { ...page.album, numberOfTracks: 0 }, tracks: [] };
  }
  const tracks = matchAlbumTracksToStreamer(page.tracks, lookup.data.tracks, {
    title: page.album.title,
    id: page.album.id,
    artistId: page.album.artist.id,
    artwork: page.album.cover,
  });
  return {
    album: { ...page.album, numberOfTracks: tracks.length },
    tracks,
  };
}

// Non-Latin titles normalise to nothing, and "" would match every candidate.
const matchKey = (s: string) => normalizeForMatch(s) || s.toLowerCase().trim();
/** "Drake, 21 Savage" and "Billie Eilish & Justin Bieber" lead with the artist
 * Tidal files the release under. So does "Tyler, The Creator", which is why
 * the full name is always tried first and the split one only after. */
const primaryArtist = (s: string) => s.split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\bwith\b)\s*/i)[0]?.trim() ?? "";
/** The names to try for an artist string, most specific first. "Unknown" is
 * what a source without an artist fills in, and is no name at all. */
function artistNames(s: string): string[] {
  const full = s.trim();
  if (!full || /^unknown( artist)?$/i.test(full)) return [];
  const primary = primaryArtist(full);
  return primary && primary !== full ? [full, primary] : [full];
}

/** The Tidal album a track from another source (YouTube Music,
 * SoundCloud) belongs to, by name: exact title and artist first, then exact
 * title, then an edition of it ("... (Deluxe)"). */
export function lookupTidalAlbum(artist: string, title: string): Promise<number | null> {
  return cachedTidal(`lookup-album:${artist.toLowerCase()}|${title.toLowerCase()}`, () => findTidalAlbum(artist, title));
}

async function findTidalAlbum(artist: string, title: string): Promise<number | null> {
  type Hit = TidalAlbum & { artist?: TidalArtist; artists?: TidalArtist[] };
  const names = artistNames(artist);
  const wanted = new Set(names.map(matchKey));
  const wantTitle = matchKey(title);
  const byArtist = (a: Hit) =>
    [a.artist, ...(a.artists ?? [])].some((x) => x?.name && wanted.has(matchKey(x.name)));
  // Without an artist only an exact title is trusted; with one, never another
  // artist's album, but an edition of the right one ("... (Deluxe)") is fine.
  for (const name of names.length ? names : [""]) {
    const { items = [] } = await tidalApi<TidalPage<Hit>>("/v1/search/albums", {
      query: `${name} ${title}`.trim(),
      limit: 10,
    });
    const exact = items.filter((a) => matchKey(a.title) === wantTitle);
    const pick = names.length
      ? (exact.find(byArtist) ?? items.find((a) => byArtist(a) && matchKey(a.title).startsWith(wantTitle)))
      : exact[0];
    if (pick) return pick.id;
  }
  return null;
}

export function lookupTidalArtist(name: string): Promise<number | null> {
  return cachedTidal(`lookup-artist:${name.toLowerCase()}`, () => findTidalArtist(name));
}

async function findTidalArtist(name: string): Promise<number | null> {
  for (const candidate of artistNames(name)) {
    const want = matchKey(candidate);
    const { items = [] } = await tidalApi<TidalPage<TidalArtist>>("/v1/search/artists", { query: candidate, limit: 5 });
    const hit = items.find((a) => matchKey(a.name) === want);
    if (hit) return hit.id;
  }
  return null;
}

/** Albums and artists for a search come from Tidal whatever the track source
 * is, since the album and artist pages are Tidal's. They used to show only
 * when the listener had picked Tidal, so most people never saw an album. */
// The track search never waits on this longer than the budget; after a
// failure Tidal is left alone briefly instead of costing every search again.
const CATALOG_BUDGET_MS = 2000;
const CATALOG_PAUSE_MS = 30_000;
let catalogPausedUntil = 0;
async function searchCatalog(q: string): Promise<{
  albums: ClientAlbum[];
  artists: ClientArtist[];
  tracks: ClientTrack[];
}> {
  const none = { albums: [], artists: [], tracks: [] };
  if (q.length > LOOKUP_MAX_LENGTH || Date.now() < catalogPausedUntil) return none;
  const job = cachedTidal(`search:${q.toLowerCase()}`, async () => {
    const r = await tidalApi<{
      albums?: TidalPage<TidalAlbum>;
      artists?: TidalPage<TidalArtist>;
      tracks?: TidalPage<TidalTrack>;
    }>("/v1/search", {
      query: q,
      types: "ALBUMS,ARTISTS,TRACKS",
      limit: 20,
    });
    return {
      albums: uniqueReleases(r.albums?.items ?? []).slice(0, 12),
      artists: (r.artists?.items ?? []).map(toClientArtist).slice(0, 12),
      tracks: (r.tracks?.items ?? []).map(toClientTrack),
    };
  }).catch(() => {
    catalogPausedUntil = Date.now() + CATALOG_PAUSE_MS;
    return none;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof none>((resolve) => (timer = setTimeout(() => resolve(none), CATALOG_BUDGET_MS)));
  // A late answer still lands in the cache for the next search.
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

/** Tidal editorial playlists behind the Music page's browse rows, keyed like
 * BROWSE_ROWS in Music.tsx. The rows used to be keyword searches ("top hits
 * 2025"), which on YouTube Music meant random songs with those words in the
 * title, and cost ten searches per visit. The uuids have been stable since
 * 2018-20 and the playlists are refreshed weekly. */
const BROWSE_PLAYLISTS: Record<string, string> = {
  hits: "edf3b7d2-cb42-41d7-93c0-afa2a395521b",
  pop: "36ea71a8-445e-41a4-82ab-6628c581535d",
  hiphop: "406948b1-a8d4-493d-9672-90df47580540",
  indie: "13f9d6c8-58e6-4869-8d9b-000d0ff95f0b",
  rock: "94fe2b9b-096d-4b39-8129-d5b8e774e9b3",
  rnb: "3dd419f2-ab69-4c94-b418-9e8f7595c684",
  latin: "e4d5a592-5957-421c-8106-a28616a5feff",
  electronic: "4261748a-4287-4758-aaab-6d5be3e99e52",
  kpop: "ef02ddf5-f1c3-46cb-8110-8cdc797fce82",
  chill: "f2e0f969-2e48-49bc-b03f-9354ad50fe14",
};
const BROWSE_ROW_LIMIT = 30;
const BROWSE_TTL_MS = 30 * 60_000;
type Rows = Record<string, ClientTrack[]>;
type Browse = { rows: Rows; albums: ClientAlbum[] };
let browseCache: { at: number; rows: Rows } | null = null;
let browseJob: Promise<Rows> | null = null;

/** A row whose playlist fails comes back empty and the client falls back to
 * its keyword search for it; a set with any empty row is not cached, so the
 * next visit asks Tidal again. `albums` is Tidal's new-releases feed, cached
 * on its own so a failing feed doesn't keep the rows from being cached. */
export async function browseRows(): Promise<Browse> {
  const albums = cachedTidal("new-albums", async () =>
    uniqueReleases((await tidalApi<TidalPage<TidalAlbum>>("/v1/featured/new/albums", { limit: 20 })).items ?? []),
  ).catch(() => [] as ClientAlbum[]);
  return { rows: await playlistRows(), albums: await albums };
}

function playlistRows(): Promise<Rows> {
  if (browseCache && Date.now() - browseCache.at < BROWSE_TTL_MS) return Promise.resolve(browseCache.rows);
  browseJob ??= (async () => {
    const entries = await Promise.all(
      Object.entries(BROWSE_PLAYLISTS).map(async ([key, uuid]) => {
        try {
          const { items } = await tidalPlaylistTracks(uuid, BROWSE_ROW_LIMIT);
          return [key, ((items ?? []) as TidalTrack[]).map(toClientTrack)] as const;
        } catch (err) {
          console.warn(`[music] browse row ${key} failed:`, err instanceof Error ? err.message : err);
          return [key, [] as ClientTrack[]] as const;
        }
      }),
    );
    const rows = Object.fromEntries(entries);
    if (entries.every(([, tracks]) => tracks.length > 0)) browseCache = { at: Date.now(), rows };
    return rows;
  })().finally(() => (browseJob = null));
  return browseJob;
}

async function searchWithPriority(
  query: string,
  limit: number,
  requestedSource?: SourcePriority,
): Promise<ClientTrack[]> {
  schedulePing();

  const sourceToUse = requestedSource || currentSourcePriority;

  const fallbackOrder = SOURCE_ORDER;
  const startIndex = Math.max(0, fallbackOrder.indexOf(sourceToUse));
  const orderedSources = [
    ...fallbackOrder.slice(startIndex),
    ...fallbackOrder.slice(0, startIndex),
  ];

  for (const source of orderedSources) {
    if (musicSourceBreaker.isOpen(source)) continue;
    try {
      let results: ClientTrack[] = [];

      if (source === "tidal") {
        let items: TidalTrack[] | undefined;
        try {
          items = (await tidalSearchTracks(query, limit)).items as TidalTrack[];
        } catch {
          const data = await callMusicApi<TidalSearchResp>("/search/", {
            s: query,
            limit: limit,
          });
          items = data?.data?.items;
        }
        results = (items || []).map(toClientTrack);
      } else if (source === "soundcloud") {
        const data = await soundcloudApiRequest<SoundcloudSearchResp>(
          "/tracks",
          {
            q: query,
            limit: limit,
          },
        );
        results = (data?.collection || []).map(toSoundcloudClientTrack);
      } else if (source === "scdlp") {
        results = await scdlpSearch(query, limit);
      }

      musicSourceBreaker.recordSuccess(source);
      if (results.length > 0) {
        return results;
      }
    } catch (error) {
      // One line, and only for the first few of a streak: a dead source used
      // to write the same line for every search until someone fixed it.
      if (musicSourceBreaker.recordFailure(source, error))
        console.error(
          `${source} search failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      continue;
    }
  }

  return [];
}

interface StreamResult {
  url: string;
  /** Public audio URL returned by /api/music/track and /manifest so an internal
   * local egress proxy URL is never exposed to browsers. */
  publicUrl?: string;
  mimeType: string;
  source: string;
  rawDash?: string;
  isDash?: boolean;
  /** A complete copy of the audio on this box, when the source keeps one.
   * /api/music/stream serves it from disk rather than proxying `url`. */
  file?: string;
}

interface StreamMeta {
  isrc?: string;
  title?: string;
  artist?: string;
  /** Real track length in seconds, from search results. Lets us recognise a
   * 30-second preview as a failure rather than a stream. */
  duration?: number;
}

/** Strips internal-only fields (like a loopback egress proxy url) before
 * returning a StreamResult from /api/music/track or /api/music/manifest. */
function publicStreamResult(result: StreamResult): Omit<StreamResult, "publicUrl" | "file"> {
  const out: Omit<StreamResult, "publicUrl" | "file"> = {
    url: result.publicUrl ?? result.url,
    mimeType: result.mimeType,
    source: result.source,
  };
  if (result.rawDash !== undefined) out.rawDash = result.rawDash;
  if (result.isDash !== undefined) out.isDash = result.isDash;
  return out;
}

async function resolveFromSource(
  source: SourcePriority,
  id: string,
  quality: string | undefined,
  sourceHint: SourcePriority | undefined,
  meta: StreamMeta | undefined,
): Promise<StreamResult> {
  if (source === "monochrome") {
    let isrc = meta?.isrc;
    let title = meta?.title;
    let artist = meta?.artist;
    let duration = meta?.duration;
    // Bare Tidal track ids (or callers omitting ISRC/title/artist) fetch Tidal
    // metadata once so monochrome can match by exact ISRC.
    if (
      !MONOCHROME_ID_RE.test(id) &&
      (!isrc || !title || !artist) &&
      (!sourceHint || sourceHint === "tidal") &&
      TIDAL_ID_RE.test(id)
    ) {
      try {
        const raw = await cachedTidal(`track:${id}`, () => tidalApi<TidalTrack>(`/v1/tracks/${id}`));
        const client = toClientTrack(raw);
        isrc = isrc || client.isrc;
        title = title || client.title;
        artist = artist || client.artist;
        duration = duration || client.duration;
      } catch {
        // Proceed with whatever metadata the caller already supplied.
      }
    }
    const resolved = await resolveMonochromeTrack({ id, isrc, title, artist, duration });
    return {
      url: resolved.url,
      publicUrl: resolved.publicUrl,
      mimeType: resolved.mimeType,
      source: "monochrome",
    };
  }
  if (source === "tidal") {
    let tidalId: string | null =
      (!sourceHint || sourceHint === "tidal") && TIDAL_ID_RE.test(id) ? id : null;
    if (!tidalId) {
      if (!meta?.artist || !meta?.title) {
        throw new Error("Missing track metadata to match on Tidal");
      }
      const match = await resolveTidalTrack(meta.artist, meta.title, meta.duration);
      if (!match) throw new Error("No Tidal match for this track");
      tidalId = String(match.id);
    }
    const stream = await tidalStreamTrack(tidalId, quality);
    return {
      url: stream.url,
      mimeType: stream.mimeType,
      source: "tidal",
    };
  }
  if (source === "ytm") {
    // Only serve legacy ytm tracks already held on disk or in R2; never ask
    // Invidious or spawn yt-dlp.
    if (sourceHint !== "ytm" || !isYtmVideoId(id)) {
      throw new Error("No cached YouTube Music audio for this track");
    }
    const file = await ytmStoredFile(id);
    if (!file) throw new Error("Track not in local or R2 cache");
    return {
      url: `${SELF_ORIGIN}/api/music/ytm/audio/${id}`,
      mimeType: ytmMimeType(file),
      source: "ytm",
      file,
    };
  }
  throw new Error(`${source} has no stream resolver`);
}

// ISO 8601 duration as used by DASH: PT29.907S, PT3M42.5S, PT1H2M3S.
function parseIsoDuration(v: string): number | null {
  const m = /^PT(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?$/.exec(v.trim());
  if (!m) return null;
  const [, h, min, s] = m;
  const total =
    (h ? parseFloat(h) * 3600 : 0) +
    (min ? parseFloat(min) * 60 : 0) +
    (s ? parseFloat(s) : 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}

// A source can hand back something that resolves fine and still won't play:
// Tidal serves a 30-second preview when the session isn't entitled to the
// track, and any upstream can go down between resolving and streaming. Both
// used to count as success, so the chain stopped at the first source that
// answered and the player was left spinning on a stream that never arrived.
// Verifying here is what lets a bad source fall through to the next one.
const PLAYABILITY_TIMEOUT_MS = 6000;

async function assertPlayable(
  result: StreamResult,
  meta?: StreamMeta,
): Promise<void> {
  if (result.rawDash) {
    const declared = /mediaPresentationDuration="([^"]+)"/.exec(result.rawDash);
    const seconds = declared ? parseIsoDuration(declared[1]) : null;
    // Only call it a preview when we know the real length and the manifest is
    // dramatically shorter, so genuinely short tracks aren't rejected.
    if (seconds !== null && meta?.duration && meta.duration > 60) {
      if (seconds < meta.duration * 0.5) {
        throw new Error(
          `preview only (${Math.round(seconds)}s of ${Math.round(meta.duration)}s)`,
        );
      }
    }
    return;
  }

  // Direct URL: confirm bytes are actually served before committing to it.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PLAYABILITY_TIMEOUT_MS);
  try {
    const probe = await fetch(withOwnTicket(result.url), {
      headers: { range: "bytes=0-1" },
      signal: ctrl.signal,
    });
    if (!probe.ok && probe.status !== 206) {
      throw new Error(`upstream returned ${probe.status}`);
    }
    await probe.body?.cancel();
  } finally {
    clearTimeout(timer);
  }
}

/** Whether racing `s` can plausibly produce audio for this request, decided
 * locally so a source that cannot possibly match doesn't cost a round trip. */
function streamCandidateAllowed(
  s: SourcePriority,
  id: string,
  sourceHint: SourcePriority | undefined,
  meta?: StreamMeta,
): boolean {
  if (SEARCH_ONLY_SOURCES.has(s)) return false;
  if (s === "monochrome") {
    if (!monochromeTracksEnabled()) return false;
    return (
      MONOCHROME_ID_RE.test(id) ||
      ((!sourceHint || sourceHint === "tidal") && TIDAL_ID_RE.test(id)) ||
      Boolean(meta?.title && meta?.artist)
    );
  }
  if (s === "tidal") {
    return ((!sourceHint || sourceHint === "tidal") && TIDAL_ID_RE.test(id)) || Boolean(meta?.title && meta?.artist);
  }
  if (s === "ytm") {
    return sourceHint === "ytm" && isYtmVideoId(id);
  }
  return true;
}

async function resolveStreamWithFallback(
  id: string,
  isrc?: string,
  quality?: string,
  sourceHint?: SourcePriority,
  meta?: StreamMeta,
): Promise<StreamResult> {
  const started = Date.now();
  const fullMeta = isrc && !meta?.isrc ? { ...meta, isrc } : meta;
  const attempt = async (s: SourcePriority) => {
    // A parked source loses the race at once: no network, no log line.
    musicSourceBreaker.assertAvailable(s);
    try {
      const result = await resolveFromSource(
        s,
        id,
        quality,
        sourceHint,
        fullMeta,
      );
      await assertPlayable(result, fullMeta);
      musicSourceBreaker.recordSuccess(s);
      console.log(`[stream] ${s} ready in ${Date.now() - started}ms`);
      return result;
    } catch (e) {
      // A per-track catalog miss is not an upstream outage: let the next tier
      // try without parking monochrome for everyone else.
      if (e instanceof MonochromeNotFoundError) throw e;
      if (!(e instanceof SourceParkedError) && musicSourceBreaker.recordFailure(s, e))
        console.error(`${s} stream failed:`, e instanceof Error ? e.message : e);
      throw e;
    }
  };

  // Within a tier every source is raced and the first *verified playable*
  // stream wins. A source that needs an ISRC it wasn't given rejects
  // immediately and costs nothing.
  const failures: string[] = [];
  for (const tier of STREAM_TIERS) {
    const candidates = tier.filter((s) => streamCandidateAllowed(s, id, sourceHint, meta));
    if (candidates.length === 0) continue;
    try {
      return await Promise.any(candidates.map(attempt));
    } catch (e) {
      if (e instanceof AggregateError) {
        e.errors.forEach((err, i) =>
          failures.push(`${candidates[i]}: ${err instanceof Error ? err.message : err}`),
        );
      } else failures.push(String(e));
    }
  }
  if (failures.length === 0) throw new Error("No usable stream sources");
  throw new Error(`All stream sources failed — ${failures.join(" | ")}`);
}

// --- yt-dlp SoundCloud backend (soundcloud-backend/) ------------------------

interface ScDlpTrack {
  url: string;
  title: string;
  artist: string;
  artistUrl?: string;
  duration: number;
  thumb?: string;
  src?: string;
}

const SCDLP_TIMEOUT_MS = Number(process.env.SC_DLP_TIMEOUT_MS) || 8000;

/** The backend streams search hits as SSE so the UI can render them as they
 * land. We only want the finished list, so collect until [DONE] or timeout. */
async function scdlpSse(url: string, timeoutMs: number): Promise<ScDlpTrack[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) {
      discard(res);
      throw new Error(`scdlp HTTP ${res.status}`);
    }
    const body = await res.text();
    const out: ScDlpTrack[] = [];
    for (const line of body.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const t = JSON.parse(payload) as ScDlpTrack;
        if (t?.url) out.push(t);
      } catch {}
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function scdlpSearch(
  query: string,
  limit: number,
): Promise<ClientTrack[]> {
  let lastErr: unknown;
  for (const base of SCDLP_BASES) {
    const url = `${base.replace(/\/+$/, "")}/api/music/search?q=${encodeURIComponent(
      query,
    )}&limit=${Math.min(limit, 40)}`;
    try {
      const hits = await scdlpSse(url, SCDLP_TIMEOUT_MS);
      if (hits.length === 0) continue;
      return hits.map((t) => ({
        id: t.url,
        title: t.title || "Unknown",
        artist: t.artist || "Unknown",
        artwork: t.thumb || "",
        duration: t.duration || 0,
        explicit: false,
        source: "scdlp" as const,
        permalinkUrl: t.url,
      }));
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return [];
}

/** Serves a complete local audio file with Range support. A Node file stream
 * through Fastify honours write backpressure, so a paused player costs nothing
 * here — unlike the fetch-based proxy below. */
async function sendLocalAudio(
  req: FastifyRequest,
  reply: FastifyReply,
  file: string,
  contentType: string,
  cacheControl: string,
) {
  let size: number;
  try {
    const st = await fsp.stat(file);
    size = st.size;
    touchIfStale(file, st);
  } catch (e) {
    return musicError(reply, 502, "Audio fetch failed", {
      detail: e instanceof Error ? e.message : String(e),
    });
  }

  reply.header("accept-ranges", "bytes");
  reply.header("content-type", contentType);
  reply.header("cache-control", cacheControl);
  reply.header("access-control-allow-origin", "*");

  const range = req.headers.range;
  if (typeof range !== "string") {
    reply.header("content-length", String(size));
    return reply.send(createReadStream(file));
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) return reply.code(416).send();
  const start = Number(match[1] || 0);
  const end = Math.min(Number(match[2] || size - 1), size - 1);
  if (!Number.isFinite(start) || start > end || start >= size) {
    reply.header("content-range", `bytes */${size}`);
    return reply.code(416).send();
  }

  reply.code(206);
  reply.header("content-range", `bytes ${start}-${end}/${size}`);
  reply.header("content-length", String(end - start + 1));
  return reply.send(createReadStream(file, { start, end }));
}

export async function musicRoutes(fastify: FastifyInstance) {
  // Evict old tracks cached on disk by server/scripts/music-egress.mjs so the
  // cache stays bounded even under heavy listening.
  const monochromeCacheDir =
    (process.env.MUSIC_EGRESS_CACHE_DIR || "").trim() ||
    path.resolve(process.cwd(), "server/data/monochrome-cache");
  startCacheSweep("monochrome", monochromeCacheDir, {
    maxBytes: (Number(process.env.MONOCHROME_CACHE_MAX_GB) || 15) * 1024 * 1024 * 1024,
    maxAgeMs: 14 * 24 * 60 * 60 * 1000,
    // FLAC lands here at up to 40 GB an hour. On the default six hours the
    // cache reached 180 GB between sweeps and filled the disk the database
    // is on, which stopped chat saving messages.
    intervalMs: 10 * 60 * 1000,
  });
  fastify.get("/api/music/source", async (req, reply) => {
    schedulePing();
    const latenciesObj: Record<string, number> = {};
    for (const [k, v] of sourceLatencies.entries()) {
      if (v !== Infinity) {
        latenciesObj[k] = v;
      }
    }
    return reply.send({
      current: currentSourcePriority,
      latencies: latenciesObj,
      lastPing: lastPingTime,
    });
  });

  fastify.post("/api/music/ping", async (req, reply) => {
    schedulePing();
    return reply.send({
      current: currentSourcePriority,
      latencies: Object.fromEntries(sourceLatencies),
    });
  });

  fastify.get("/api/music/browse", async (_req, reply) => {
    const browse = await browseRows();
    // A partial answer (a row or the album feed failed) is not kept by the
    // browser for ten minutes.
    const whole = browse.albums.length > 0 && Object.values(browse.rows).every((r) => r.length > 0);
    reply.header("cache-control", whole ? "public, max-age=600" : "no-store");
    return reply.send(browse);
  });

  fastify.get("/api/music/search", async (req, reply) => {
    const { q, limit, source } = req.query as {
      q?: string;
      limit?: string;
      source?: SourcePriority;
    };
    if (!q?.trim()) return reply.send({ items: [], albums: [], artists: [] });

    const lim = parseInt(limit ?? "30");
    const wantStreamer =
      monochromeTracksEnabled() &&
      (!source || source === "tidal" || source === "monochrome" || source === "ytm") &&
      !musicSourceBreaker.isOpen("monochrome");

    if (wantStreamer) {
      const [streamerItems, streamerReleases, catalog] = await Promise.all([
        searchMonochromeTracks(q, lim)
          .then((list) => {
            musicSourceBreaker.recordSuccess("monochrome");
            return list;
          })
          .catch((err) => {
            if (musicSourceBreaker.recordFailure("monochrome", err))
              console.error(
                `monochrome search failed: ${err instanceof Error ? err.message : String(err)}`,
              );
            return null;
          }),
        searchMonochromeReleases(q, 20).catch(() => null),
        searchCatalog(q.trim()),
      ]);
      if (streamerItems !== null) {
        const items = enrichWithTidalMetadata(streamerItems, catalog.tracks);
        const albums =
          streamerReleases !== null
            ? filterReleasesByAvailable(catalog.albums, streamerReleases, {
                checkArtist: true,
                matchedTracks: items,
              })
            : catalog.albums;
        reply.header("cache-control", "public, max-age=120");
        return reply.send({
          items,
          albums,
          artists: catalog.artists,
          source: "monochrome",
        });
      }
      const fallbackItems =
        catalog.tracks.length > 0 ? catalog.tracks.slice(0, lim) : await searchWithPriority(q, lim, source);
      reply.header("cache-control", "public, max-age=120");
      return reply.send({
        items: fallbackItems,
        albums: catalog.albums,
        artists: catalog.artists,
        source: currentSourcePriority,
      });
    }

    const [items, catalog] = await Promise.all([searchWithPriority(q, lim, source), searchCatalog(q.trim())]);
    reply.header("cache-control", "public, max-age=120");
    return reply.send({ items, albums: catalog.albums, artists: catalog.artists, source: currentSourcePriority });
  });

  // A track from YouTube Music or SoundCloud has no Tidal ids, so its
  // album and artist links find the Tidal page by name.
  fastify.get("/api/music/lookup/album", async (req, reply) => {
    const q = req.query as { artist?: string; title?: string };
    const artist = String(q.artist ?? "").trim();
    const title = String(q.title ?? "").trim();
    if (!title || title.length > LOOKUP_MAX_LENGTH || artist.length > LOOKUP_MAX_LENGTH)
      return musicError(reply, 400, "Album title required");
    try {
      const id = await lookupTidalAlbum(artist, title);
      if (!id) return musicError(reply, 404, "No matching album");
      reply.header("cache-control", "public, max-age=3600");
      return reply.send({ id });
    } catch {
      return musicError(reply, 502, "Album lookup failed");
    }
  });

  fastify.get("/api/music/lookup/artist", async (req, reply) => {
    const name = String((req.query as { name?: string }).name ?? "").trim();
    if (!name || name.length > LOOKUP_MAX_LENGTH) return musicError(reply, 400, "Artist name required");
    try {
      const id = await lookupTidalArtist(name);
      if (!id) return musicError(reply, 404, "No matching artist");
      reply.header("cache-control", "public, max-age=3600");
      return reply.send({ id });
    } catch {
      return musicError(reply, 502, "Artist lookup failed");
    }
  });

  fastify.get("/api/music/album/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!TIDAL_ID_RE.test(id)) return musicError(reply, 400, "Invalid album id");
    try {
      const page = await applyStreamerAlbumFilter(await tidalAlbumPage(id));
      reply.header("cache-control", "public, max-age=300");
      return reply.send(page);
    } catch (err) {
      console.warn(`[music] tidal album ${id} failed, trying the mirrors:`, err instanceof Error ? err.message : err);
    }
    try {
      const data = await callMusicApi<unknown>("/album/", { id });

      const raw: any = (data as any)?.data ?? data;

      let albumRaw: any = null;

      let trackItems: any[] = [];

      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        if ("numberOfTracks" in raw || "title" in raw) {
          albumRaw = raw;
        }
        if (Array.isArray(raw.items)) {
          trackItems = raw.items;
          if (!albumRaw && trackItems.length > 0) {
            const first = trackItems[0].item || trackItems[0];
            if (first?.album) albumRaw = first.album;
          }
        }
      }

      if (!albumRaw) {
        return musicError(reply, 404, "Album not found");
      }

      const album = toClientAlbum(albumRaw);
      const tracks: ClientTrack[] = trackItems

        .map((i: any) => toClientTrack(i.item || i))
        .filter((t) => t.id);

      reply.header("cache-control", "public, max-age=300");
      return reply.send(await applyStreamerAlbumFilter({ album, tracks }));
    } catch (error) {
      return musicError(reply, 502, "Failed to fetch album", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get("/api/music/artist/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!TIDAL_ID_RE.test(id)) return musicError(reply, 400, "Invalid artist id");
    try {
      const page = await applyStreamerArtistFilter(await tidalArtistPage(id));
      reply.header("cache-control", "public, max-age=300");
      return reply.send(page);
    } catch (err) {
      console.warn(`[music] tidal artist ${id} failed, trying the mirrors:`, err instanceof Error ? err.message : err);
    }
    try {
      const data = await callMusicApi<unknown>("/artist/", { id });

      const raw: any = (data as any)?.data ?? data;

      const artistRaw =
        raw?.artist ||
        (Array.isArray(raw) ? raw[0] : null) ||
        (raw?.id ? raw : null);
      if (!artistRaw) return musicError(reply, 404, "Artist not found");

      const artist = toClientArtist(artistRaw);

      const albumMap = new Map<number, ClientAlbum>();
      const trackMap = new Map<number, ClientTrack>();

      const scan = (value: any, visited: Set<unknown>) => {
        if (!value || typeof value !== "object" || visited.has(value)) return;
        visited.add(value);
        if (Array.isArray(value)) {
          value.forEach((item) => scan(item, visited));
          return;
        }
        const item = value.item || value;
        const hasAlbumFields =
          "numberOfTracks" in item || "numberOfItems" in item;
        const hasTrackFields = item.duration && item.trackNumber != null;
        if (hasAlbumFields && item.id)
          albumMap.set(item.id, toClientAlbum(item));
        else if (hasTrackFields && item.id)
          trackMap.set(item.id, toClientTrack(item));
        Object.values(value).forEach((nested) => scan(nested, visited));
      };

      scan(raw, new Set());

      if (albumMap.size === 0) {
        try {
          const albumsData = await callMusicApi<unknown>("/artist/", {
            f: id,
            skip_tracks: "true",
          });
          scan((albumsData as any)?.data ?? albumsData, new Set());
        } catch {}
      }

      const allAlbums = Array.from(albumMap.values()).sort((a, b) =>
        (b.releaseDate || "").localeCompare(a.releaseDate || ""),
      );
      const eps = allAlbums.filter(
        (a) => a.type === "EP" || a.type === "SINGLE",
      );
      const albums = allAlbums.filter((a) => !eps.includes(a));
      const tracks = Array.from(trackMap.values()).slice(0, 15);

      reply.header("cache-control", "public, max-age=300");
      return reply.send(await applyStreamerArtistFilter({ artist, albums, eps, tracks }));
    } catch (error) {
      return musicError(reply, 502, "Failed to fetch artist", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get("/api/music/artist/:id/similar", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!TIDAL_ID_RE.test(id)) return musicError(reply, 400, "Invalid artist id");
    try {
      const artists = await cachedTidal(`similar-artists:${id}`, async () => {
        const selfId = Number(id);
        let items: TidalArtist[] = [];
        try {
          const res = await tidalApi<TidalPage<TidalArtist>>(`/v1/artists/${id}/similar`, { limit: 16 });
          items = res.items ?? [];
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
        if (items.length > 0) return items.map(toClientArtist);
        // Smaller artists often 404 on /similar even though /radio returns
        // real scene peers; extract distinct artists from the artist's radio.
        const radio = await tidalApi<TidalPage<TidalTrack>>(`/v1/artists/${id}/radio`, { limit: 50 });
        const seen = new Set<number>([selfId]);
        const derived: ClientArtist[] = [];
        for (const t of radio.items ?? []) {
          const a = (t.artists && t.artists[0]) || t.artist;
          if (!a?.id || seen.has(a.id)) continue;
          seen.add(a.id);
          derived.push({
            id: a.id,
            name: a.name || "Unknown Artist",
            picture: tidalArtistPictureUrl(a.picture) || tidalCoverUrl(t.album?.cover, 320),
          });
          if (derived.length >= 12) break;
        }
        return derived;
      });
      reply.header("cache-control", "public, max-age=600");
      return reply.send({ artists });
    } catch {
      // mirror below
    }
    try {
      const data = await callMusicApi<any>("/artist/similar/", { id });

      const artists: ClientArtist[] = (
        data?.artists ||
        data?.data?.artists ||
        []
      ).map((a: any) => toClientArtist(a));
      reply.header("cache-control", "public, max-age=600");
      return reply.send({ artists });
    } catch (error) {
      return reply.send({ artists: [] });
    }
  });

  fastify.post(
    "/api/music/radio",
    // Guests are limited per address, and a school's listeners share one.
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const parsed = parseRadioRequest(req.body);
      if (typeof parsed === "string") return musicError(reply, 400, parsed);
      try {
        let tracks = await recommend(parsed);
        // A YouTube-only song has no Tidal radio; its artist usually does.
        // Looked up only after the songs came up empty, so the usual request
        // does not pay for a search it never needs.
        const name = !tracks.length && !parsed.artistId ? parsed.seeds[0]?.artist : undefined;
        const artistId = name ? await lookupTidalArtist(name).catch(() => null) : null;
        if (artistId) tracks = await recommend({ ...parsed, artistId });
        reply.header("cache-control", "no-store");
        return reply.send({ tracks });
      } catch {
        return musicError(reply, 502, "Radio unavailable");
      }
    },
  );

  fastify.get("/api/music/album/:id/similar", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!TIDAL_ID_RE.test(id)) return musicError(reply, 400, "Invalid album id");
    try {
      const albums = await tidalSimilarAlbums(id);
      reply.header("cache-control", "public, max-age=600");
      return reply.send({ albums });
    } catch {
      // mirror below
    }
    try {
      const data = await callMusicApi<any>("/album/similar/", { id });

      const raw = data?.data ?? data;

      const items = Array.isArray(raw?.items)
        ? raw.items
        : Array.isArray(raw)
          ? raw
          : [];

      const albums: ClientAlbum[] = items.map((a: any) => toClientAlbum(a));
      reply.header("cache-control", "public, max-age=600");
      return reply.send({ albums });
    } catch (error) {
      return reply.send({ albums: [] });
    }
  });

  // ytm resolves to a file this server downloaded with yt-dlp, and everything
  // downstream of resolveFromSource wants a URL — so serve the cache over HTTP
  // here, with real range support. /api/music/stream then proxies this the
  // same way it proxies any other upstream, and seeking is a local file read
  // instead of a re-signed googlevideo request that can expire mid-track.
  // Album art, fetched once by us and served from disk. See lib/artCache.ts —
  // the providers rate-limit a browse grid's worth of parallel cover requests
  // and answer 429 with an HTML page, which breaks both <img> tags and the
  // artwork Chrome fetches for the OS media controls.
  fastify.get(
    "/api/music/art",
    { config: { rateLimit: { max: 300, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const { u } = req.query as { u?: string };
    if (!u) return musicError(reply, 400, "Missing required parameter: u");
    if (!isAllowedArtUrl(u))
      return musicError(reply, 400, "Artwork host not allowed");

    try {
      const art = await getArt(u);
      reply.header("content-type", art.contentType);
      reply.header("content-length", String(art.size));
      // Immutable in practice: these URLs carry a content hash or an id.
      reply.header("cache-control", "public, max-age=604800, immutable");
      // Harmless now that the shell no longer sets COEP, but kept so the
      // artwork keeps loading if isolation is ever restored.
      reply.header("cross-origin-resource-policy", "cross-origin");
      reply.header("access-control-allow-origin", "*");
      // Streamed from disk: at a dozen covers a second, reading each one
      // into a Buffer first was steady native churn for no reason.
      return reply.send(openArt(art));
    } catch (error) {
      return musicError(reply, 502, "Artwork fetch failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  },
  );

  fastify.get("/api/music/ticket", async (req, reply) => {
    const me = await requireActor(req, reply);
    if (!me) return;
    reply.header("cache-control", "no-store");
    // Seconds from now rather than a time: the listener's clock may be wrong.
    return reply.send({ ticket: createPlayTicket(me.id), expiresIn: PLAY_TICKET_TTL_SECONDS });
  });

  fastify.get("/api/music/ytm/audio/:id", async (req, reply) => {
    if (!(await requirePlay(req, reply))) return;
    const { id } = req.params as { id: string };
    if (!isYtmVideoId(id)) return musicError(reply, 400, "Invalid video id");

    let file: string | null;
    try {
      file = await ytmStoredFile(id);
    } catch (e) {
      return musicError(reply, 502, "Audio fetch failed", {
        detail: e instanceof Error ? e.message : String(e),
      });
    }
    if (!file) return musicError(reply, 404, "Audio not cached");

    // The cache entry is immutable once renamed into place, so this is safe to
    // hold for a day; it is also what keeps a seek-heavy session from
    // re-reading the whole file through the proxy on every scrub. Private: a
    // shared cache in front of us would hand it to anyone, signed in or not.
    return sendLocalAudio(req, reply, file, ytmMimeType(file), "private, max-age=86400");
  });

  // A resolved stream is good for a while (signed upstream URLs last well
  // over five minutes; local files are immutable). <audio> issues a fresh
  // request for every Range it wants — every seek, every buffer refill — and
  // each one re-ran the whole search-and-probe race, so a seek-heavy listener
  // was worth several YouTube searches a minute.
  const STREAM_CACHE_TTL_MS = 5 * 60_000;
  const resolvedStreams = new LruCache<StreamResult>("resolvedStreams", 2000, STREAM_CACHE_TTL_MS, Date.now, false);
  const resolving = new Map<string, Promise<StreamResult>>();

  fastify.get("/api/music/stream", async (req, reply) => {
    if (!(await requirePlay(req, reply))) return;
    const { id, quality, isrc, source, title, artist, duration } = req.query as {
      id?: string;
      quality?: string;
      isrc?: string;
      source?: SourcePriority;
      title?: string;
      artist?: string;
      duration?: string;
    };
    if (!id) return musicError(reply, 400, "Missing required parameter: id");

    schedulePing();
    const sourceToUse = source || currentSourcePriority;
    const cacheKey = `${sourceToUse}:${id}:${isrc ?? ""}:${quality ?? ""}`;

    let result: StreamResult;
    try {
      const hit = resolvedStreams.get(cacheKey);
      if (hit) result = hit;
      else {
        let job = resolving.get(cacheKey);
        if (!job) {
          job = resolveStreamWithFallback(
            id,
            isrc,
            quality,
            sourceToUse,
            { title, artist, duration: duration ? Number(duration) : undefined },
          );
          resolving.set(cacheKey, job);
          job.then((r) => resolvedStreams.set(cacheKey, r)).catch(() => {}).finally(() => resolving.delete(cacheKey));
        }
        result = await job;
      }
    } catch (error) {
      return musicError(reply, 502, "All stream sources failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    // ytm ends in a complete file on this disk. Read it here
    // rather than fetching it back from our own listener: the loopback hop
    // is where a whole track per listener used to sit in memory.
    if (result.file) {
      const local = await fsp.stat(result.file).then((s) => s.size > 0, () => false);
      if (local) return sendLocalAudio(req, reply, result.file, result.mimeType, "no-store");
    }

    // Remote upstream. Bun's fetch pulls a body into memory with no
    // backpressure, so a plain pipe holds the entire track for as long as the
    // player keeps the connection open. The proxy asks the upstream for one
    // chunk at a time instead, and a client that goes away (skip, seek, tab
    // closed) aborts the chunk in flight.
    const abort = new AbortController();
    req.raw.on("close", () => abort.abort());

    // Counted so /api/system/memory can show whether streams are actually
    // being torn down. A rising `open` that never falls means the proxy is
    // holding requests for clients that are no longer there.
    streamProxy.open++;
    streamProxy.started++;
    try {
      const outcome = await proxyUpstreamRanged(req, reply, withOwnTicket(result.url), {
        signal: abort.signal,
        fallbackContentType: result.mimeType || "audio/mp4",
        responseHeaders: {
          "cache-control": "no-store",
          // The player requests this in CORS mode (crossOrigin="anonymous") so
          // the equalizer's Web Audio graph may read it. Without an ACAO header
          // on a cross-origin build the browser mutes it — or refuses it
          // outright if the page's origin is not in CORS_ORIGINS.
          // Uncredentialed, so "*" is enough, same as /api/music/art.
          "access-control-allow-origin": "*",
        },
      });
      // A signed URL that expired or was revoked: proxyUpstreamRanged replies
      // 502 and returns an error outcome without throwing, so evict it here.
      if (outcome === "upstream-error" || outcome === "upstream-failed") {
        resolvedStreams.delete(cacheKey);
      }
    } catch (e) {
      resolvedStreams.delete(cacheKey);
      throw e;
    } finally {
      streamProxy.open--;
      streamProxy.finished++;
    }
  });

  fastify.get("/api/music/track", async (req, reply) => {
    if (!(await requirePlay(req, reply))) return;
    const { id, quality, isrc, source, title, artist, duration } = req.query as {
      id?: string;
      quality?: string;
      isrc?: string;
      source?: SourcePriority;
      title?: string;
      artist?: string;
      duration?: string;
    };
    if (!id) return musicError(reply, 400, "Missing required parameter: id");

    schedulePing();
    const sourceToUse = source || currentSourcePriority;

    try {
      const result = await resolveStreamWithFallback(
        id,
        isrc,
        quality,
        sourceToUse,
        { title, artist, duration: duration ? Number(duration) : undefined },
      );
      return reply.send(publicStreamResult(result));
    } catch (error) {
      return musicError(reply, 502, "All stream sources failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get("/api/music/manifest", async (req, reply) => {
    if (!(await requirePlay(req, reply))) return;
    const { id, quality, isrc, artist, title, source, duration } =
      req.query as {
        id?: string;
        quality?: string;
        isrc?: string;
        artist?: string;
        title?: string;
        source?: SourcePriority;
        duration?: string;
      };

    if (!id) return musicError(reply, 400, "Missing required parameter: id");

    schedulePing();
    const sourceToUse = source || currentSourcePriority;

    // Nothing streams DASH any more — Tidal was the only source that did, and
    // it no longer plays. This endpoint stays because persisted queues from
    // before the change still carry isDash tracks that route here; it now just
    // resolves through the ordinary race and hands back a plain stream result.
    try {
      const result = await resolveStreamWithFallback(
        id,
        isrc,
        quality,
        sourceToUse,
        { title, artist, duration: duration ? Number(duration) : undefined },
      );

      reply.header("cache-control", "private, max-age=300");
      reply.header("access-control-allow-origin", "*");
      return reply.send(publicStreamResult(result));
    } catch (error) {
      return musicError(reply, 502, "All stream sources failed", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get("/api/music/soundcloud/track/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const track = await soundcloudApiRequest<SoundcloudTrackInfo>(
        `/tracks/${id}`,
      );
      reply.header("cache-control", "public, max-age=300");
      return reply.send(toSoundcloudClientTrack(track as SoundcloudTrack));
    } catch (error) {
      return musicError(reply, 404, "Track not found", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get("/api/music/soundcloud/playlist/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    try {
      const playlist = await soundcloudApiRequest<SoundcloudPlaylist>(
        `/playlists/${id}`,
      );
      const tracks = (playlist.tracks || []).map(toSoundcloudClientTrack);
      reply.header("cache-control", "public, max-age=300");
      return reply.send({
        id: playlist.id,
        title: playlist.title,
        artist: playlist.user.username,
        trackCount: playlist.track_count,
        tracks,
        artwork: soundcloudArtworkUrl(playlist.artwork_url),
        permalinkUrl: playlist.permalink_url,
        description: playlist.description,
      });
    } catch (error) {
      return musicError(reply, 404, "Playlist not found", {
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  fastify.get(
    "/api/music/soundcloud/user/:username/tracks",
    async (req, reply) => {
      const { username } = req.params as { username: string };
      const { limit } = req.query as { limit?: string };
      try {
        const tracks = await soundcloudApiRequest<SoundcloudSearchResp>(
          `/users/${username}/tracks`,
          {
            limit: limit ?? 50,
          },
        );
        const items = (tracks?.collection || []).map(toSoundcloudClientTrack);
        reply.header("cache-control", "public, max-age=300");
        return reply.send({ username, items });
      } catch (error) {
        return musicError(reply, 404, "User tracks not found", {
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );
}
