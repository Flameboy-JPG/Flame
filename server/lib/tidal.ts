



import musicSources from "../config/music-sources.json";

const CLIENT_ID = process.env.TIDAL_CLIENT_ID || "txNoH4kkV41MfH25";
const CLIENT_SECRET =
  process.env.TIDAL_CLIENT_SECRET ||
  "dQjy0MinCEvxi1O4UmxvxWnDjt4cgHBPw8ll6nYBk98=";
const COUNTRY = process.env.TIDAL_COUNTRY || "US";


// The old default proxy (td.if-it-runs-ship-it.lol) no longer resolves, so
// every call here failed on DNS and search leaned on a single hifi mirror.
// api.tidal.com answers the prod box directly (checked 2026-09-29).
const TIDAL_PROXY = process.env.TIDAL_PROXY || "https://api.tidal.com";

const TIMEOUT_MS = Number(process.env.TIDAL_TIMEOUT_MS) || 8000;

const STREAM_TIMEOUT_MS = Number(process.env.TIDAL_STREAM_TIMEOUT_MS) || 8000;
const ALLOWED_QUALITIES = new Set(["LOW", "HIGH", "LOSSLESS", "HI_RES_LOSSLESS"]);

/** Base URLs for the HiFi-compatible Tidal stream API (GET /track, /search,
 * /recommendations). Env var overrides music-sources.json (comma-separated). */
export function tidalStreamBases(): string[] {
  const raw = process.env.TIDAL_STREAM_BASES;
  if (raw) {
    const list = raw
      .split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean);
    if (list.length) return list;
  }
  return (musicSources.tidalStreamBases ?? []).map((s) => s.replace(/\/+$/, ""));
}

async function fetchStreamApi<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const bases = tidalStreamBases();
  if (!bases.length) throw new Error("No Tidal stream API configured");
  const errors: string[] = [];
  for (const base of bases) {
    const u = new URL(path, `${base}/`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) u.searchParams.set(k, String(v));
    }
    try {
      const res = await fetch(u.toString(), {
        signal: AbortSignal.timeout(STREAM_TIMEOUT_MS),
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      errors.push(`${base}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`Tidal stream API ${path} failed: ${errors.join(" | ")}`);
}

export interface DecodedTidalManifest {
  url: string;
  mimeType: string;
  codecs?: string;
}

export class TidalDashManifestError extends Error {
  constructor() {
    super("Tidal returned a DASH manifest");
    this.name = "TidalDashManifestError";
  }
}

interface RawTidalTrackPayload {
  assetPresentation?: string;
  audioQuality?: string;
  manifestMimeType?: string;
  manifest?: string;
}

/** Extracts a direct unencrypted audio URL from a HiFi /track response.
 * Rejects 30-second previews, DRM-encrypted manifests and non-HTTPS URLs. */
export function decodeTidalManifest(raw: unknown): DecodedTidalManifest {
  const root = raw as { data?: RawTidalTrackPayload } & RawTidalTrackPayload;
  const data = root?.data ?? root;
  if (!data || typeof data !== "object") throw new Error("Empty Tidal track response");
  if (data.assetPresentation && data.assetPresentation !== "FULL") {
    throw new Error(`Tidal track is ${data.assetPresentation}, not FULL`);
  }
  if (typeof data.manifest !== "string" || !data.manifest.trim()) {
    throw new Error("Tidal track response missing manifest");
  }
  const decoded = Buffer.from(data.manifest, "base64").toString("utf8").trim();
  if (data.manifestMimeType === "application/dash+xml" || decoded.startsWith("<")) {
    throw new TidalDashManifestError();
  }
  let parsed: {
    mimeType?: string;
    codecs?: string;
    encryptionType?: string;
    urls?: unknown;
  };
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error("Tidal manifest is not valid JSON");
  }
  if (parsed.encryptionType && parsed.encryptionType !== "NONE") {
    throw new Error(`Unsupported Tidal encryption: ${parsed.encryptionType}`);
  }
  const urls = Array.isArray(parsed.urls) ? parsed.urls : [];
  const url = urls.find((u): u is string => typeof u === "string" && /^https:\/\//i.test(u));
  if (!url) throw new Error("Tidal manifest contains no HTTPS audio URL");
  return {
    url,
    mimeType: typeof parsed.mimeType === "string" && parsed.mimeType ? parsed.mimeType : "audio/mp4",
    codecs: typeof parsed.codecs === "string" ? parsed.codecs : undefined,
  };
}

/** Resolves a Tidal track id to a direct audio URL via the configured stream
 * API. Defaults to HIGH (320 kbps AAC MP4, playable natively in every browser
 * <audio> element with Range seeking). If a higher quality returns a DASH MPD,
 * falls back once to HIGH for a direct MP4 URL. */
export async function tidalStreamTrack(
  id: string | number,
  quality?: string,
): Promise<{ url: string; mimeType: string; quality: string }> {
  const upper = quality?.toUpperCase();
  const requested = upper && ALLOWED_QUALITIES.has(upper) ? upper : "HIGH";
  const ask = async (q: string) => {
    const raw = await fetchStreamApi<{ data?: RawTidalTrackPayload } & RawTidalTrackPayload>(
      "/track/",
      { id: String(id), quality: q },
    );
    const decoded = decodeTidalManifest(raw);
    const actualQuality = (raw?.data ?? raw)?.audioQuality || q;
    return { url: decoded.url, mimeType: decoded.mimeType, quality: actualQuality };
  };
  try {
    return await ask(requested);
  } catch (err) {
    if (err instanceof TidalDashManifestError && requested !== "HIGH") {
      return await ask("HIGH");
    }
    throw err;
  }
}

/** Track recommendations from the stream API (GET /recommendations/?id=), used
 * when api.tidal.com's /v1/tracks/{id}/radio fails or is empty. */
export async function tidalRecommendations(id: number | string): Promise<TidalTrack[]> {
  const raw = await fetchStreamApi<{
    data?: { items?: { track?: TidalTrack }[] };
    items?: { track?: TidalTrack }[];
  }>("/recommendations/", { id: String(id) });
  const items = raw?.data?.items ?? raw?.items ?? [];
  return items.map((entry) => entry?.track).filter((t): t is TidalTrack => Boolean(t && t.id));
}

let cachedToken: { value: string; exp: number } | null = null;
let tokenJob: Promise<string> | null = null;

// One token request at a time, and bounded: every search waits on Tidal for
// its albums, so a hung token fetch used to hang them all.
function getToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.exp) return Promise.resolve(cachedToken.value);
  tokenJob ??= fetchToken().finally(() => (tokenJob = null));
  return tokenJob;
}

async function fetchToken(): Promise<string> {
  const res = await fetch("https://auth.tidal.com/v1/oauth2/token", {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization:
        "Basic " +
        Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64"),
    },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error(`Tidal token failed: ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedToken = {
    value: data.access_token,
    
    exp: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
  };
  return cachedToken.value;
}

export async function tidalApi<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const token = await getToken();
  const u = new URL(`https://api.tidal.com${path}`);
  u.searchParams.set("countryCode", COUNTRY);
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) u.searchParams.set(k, String(v));
  const url = u.toString().replace("https://api.tidal.com", TIDAL_PROXY);

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Tidal ${path} → ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}


export async function tidalSearchTracks(
  query: string,
  limit: number,
): Promise<{ items?: unknown[]; totalNumberOfItems?: number }> {
  try {
    return await tidalApi("/v1/search/tracks", { query, limit });
  } catch (err) {
    try {
      const fallback = await fetchStreamApi<{
        data?: { items?: unknown[]; totalNumberOfItems?: number };
        items?: unknown[];
        totalNumberOfItems?: number;
      }>("/search/", { s: query, limit });
      const data = fallback?.data ?? fallback;
      if (Array.isArray(data?.items)) return data;
    } catch {
      // keep the original api.tidal.com error
    }
    throw err;
  }
}


export async function tidalPlaylistTracks(
  uuid: string,
  limit: number,
): Promise<{ items?: unknown[] }> {
  return tidalApi(`/v1/playlists/${uuid}/tracks`, { limit });
}


// The catalogue shapes and the one mapping to what the client plays. They live
// here rather than in routes/music.ts so the chat process can use them without
// importing that file, which starts the source pings when it loads.
export interface TidalArtist {
  id: number;
  name: string;
  picture?: string | null;
  type?: string;
}

export interface TidalAlbum {
  id: number;
  title: string;
  cover?: string | null;
  vibrantColor?: string | null;
  releaseDate?: string;
  explicit?: boolean;
  audioModes?: string[];
  artist?: TidalArtist;
  artists?: TidalArtist[];
}

export interface TidalTrack {
  id: number;
  title: string;
  duration: number;
  version?: string | null;
  explicit?: boolean;
  copyright?: string;
  popularity?: number;
  bpm?: number | null;
  key?: string | null;
  keyScale?: string | null;
  streamStartDate?: string | null;
  audioQuality?: string;
  audioModes?: string[];
  artist?: TidalArtist;
  artists?: TidalArtist[];
  album?: TidalAlbum;
  isrc?: string;
}

export type MusicSource =
  | "monochrome"
  | "tidal"
  | "ytm"
  | "scdlp"
  | "soundcloud";

export interface ClientTrack {
  id: number | string;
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
  source?: MusicSource;
  permalinkUrl?: string;
}

export function tidalCoverUrl(cover: string | null | undefined, size = 640): string {
  if (!cover) return "";
  return `https://resources.tidal.com/images/${cover.replace(/-/g, "/")}/${size}x${size}.jpg`;
}

export function toClientTrack(t: TidalTrack): ClientTrack {
  const primaryArtist =
    t.artists && t.artists.length > 0 ? t.artists[0] : t.artist;
  const artist =
    (t.artists && t.artists.length > 0
      ? t.artists.map((a) => a.name).join(", ")
      : t.artist?.name) || "Unknown";
  return {
    id: t.id,
    title: t.title + (t.version ? ` (${t.version})` : ""),
    artist,
    artistId: primaryArtist?.id,
    album: t.album?.title,
    albumId: t.album?.id,
    artwork: tidalCoverUrl(t.album?.cover),
    duration: t.duration,
    explicit: t.explicit,
    isrc: t.isrc,
    source: "tidal",
  };
}
