import { LruCache } from "./userCache";
import type { ClientTrack } from "./tidal";

/** Streamer tracks use 17-20 digit numeric snowflakes; Tidal ids are 1-12 digits. */
export const MONOCHROME_ID_RE = /^\d{17,20}$/;

// Synthetic non-routable hostname used for streamer-hosted cover images so
// track JSON never leaks the private upstream host while existing clients still
// route the URL through /api/music/art?u=... automatically.
export const INTERNAL_COVER_HOST = "mi.local.invalid";
export const INTERNAL_COVER_PATH_RE = /^\/([A-Za-z0-9._-]{1,128}\.(?:jpg|jpeg|png|webp))$/i;

/** Rewrites an upstream `/proxy/mi/<file>` cover URL to the neutral internal
 * hostname so browsers never see the upstream origin. */
export function toInternalCoverUrl(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    const m = /^\/proxy\/mi\/([^/]+)$/.exec(u.pathname);
    if (!m || m[1].includes("..") || !INTERNAL_COVER_PATH_RE.test(`/${m[1]}`)) return "";
    return `https://${INTERNAL_COVER_HOST}/${m[1]}`;
  } catch {
    return "";
  }
}

const SEARCH_TIMEOUT_MS = Number(process.env.MONOCHROME_TRACKS_TIMEOUT_MS) || 10_000;
const SEARCH_LIMIT = 6;
const MIN_MATCH_SCORE = 85;
const RESOLVE_CACHE_TTL_MS = 6 * 60 * 60_000;
const CATALOG_CACHE_TTL_MS = 15 * 60_000;

/** Per-track catalog miss (upstream answered 200, but no track matched). Kept
 * separate from upstream errors so individual missing songs never trip the
 * source circuit breaker. */
export class MonochromeNotFoundError extends Error {
  constructor(message = "No track match from streamer") {
    super(message);
    this.name = "MonochromeNotFoundError";
  }
}

/** Base URL for the track streamer (or the local egress rotator in front of it).
 * Loaded strictly from MONOCHROME_TRACKS_URL; empty disables this tier. */
export function monochromeTracksBase(): string {
  return (process.env.MONOCHROME_TRACKS_URL ?? "").trim().replace(/\/+$/, "");
}

export function monochromeTracksEnabled(): boolean {
  return monochromeTracksBase().length > 0;
}

export interface MonochromeCandidate {
  id?: string | number;
  trackId?: string | number;
  recordingId?: string | number;
  releaseId?: string | number;
  title?: string;
  artistNames?: string[];
  artists?: Array<{ id?: string | number; artistId?: string | number; name?: string; displayName?: string }>;
  albumTitle?: string;
  releaseTitle?: string;
  artwork?: string;
  cover?: string;
  explicit?: boolean;
  duration?: number;
  isrc?: string;
  playable?: boolean;
}

export interface MonochromeRawRelease {
  id?: string | number;
  releaseId?: string | number;
  title?: string;
  artistNames?: string[];
  artists?: Array<{ id?: string | number; artistId?: string | number; name?: string; displayName?: string }>;
  releaseType?: string;
  releaseDate?: string;
  artwork?: string;
  cover?: string;
  explicit?: boolean;
  tracks?: MonochromeCandidate[];
}

export interface MonochromeRawArtist {
  id?: string | number;
  artistId?: string | number;
  name?: string;
  displayName?: string;
  avatar?: string;
  isVerified?: boolean;
  topTracks?: MonochromeCandidate[];
  releases?: MonochromeRawRelease[];
  albums?: MonochromeRawRelease[];
  singles?: MonochromeRawRelease[];
  compilations?: MonochromeRawRelease[];
}

export interface MonochromeReleaseSummary {
  releaseId: string;
  title: string;
  artistNames: string[];
  releaseType?: string;
  releaseDate?: string;
  artwork: string;
  explicit: boolean;
}

export interface MonochromeArtistCatalog {
  artistId: string | null;
  name: string;
  releases: MonochromeReleaseSummary[];
  topTracks: ClientTrack[];
}

export interface MonochromeReleaseDetail extends MonochromeReleaseSummary {
  tracks: ClientTrack[];
}

export type MonochromeLookupResult<T> =
  | { status: "found"; data: T }
  | { status: "not_found" }
  | { status: "error"; error: Error };

export interface MonochromeTarget {
  id?: string | number;
  isrc?: string;
  title?: string;
  artist?: string;
  /** Duration in seconds (or milliseconds when > 1000). */
  duration?: number;
}

export interface MonochromeResolvedTrack {
  trackId: string;
  /** Internal fetch URL (may point at a local egress proxy). */
  url: string;
  /** Direct public track URL for non-proxying JSON routes (/track, /manifest). */
  publicUrl: string;
  mimeType: string;
}

export function cleanString(str: string | null | undefined): string {
  return String(str ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(feat|featuring|ft)\.?\s+.*$/i, "")
    .replace(/[([{].*?[)\]}]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

/** Unicode-safe title/artist key for cross-catalog matching (keeps non-Latin
 * scripts like Hangul/Kana/Cyrillic instead of collapsing them to ""). */
export function normalizeCatalogText(str: string | null | undefined): string {
  const raw = String(str ?? "").trim();
  if (!raw) return "";
  const stripped = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/\b(feat|featuring|ft)\.?\s+.*$/i, "")
    .replace(/[([{].*?[)\]}]/g, "")
    .replace(
      /\s*[-–—:]\s*(ep|single|deluxe.*|expanded.*|bonus.*|complete.*|remaster.*|anniversary.*|from\s+["“'].*)$/i,
      "",
    )
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
  if (stripped) return stripped;
  const fallback = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
  return fallback || raw.toLowerCase();
}

function splitArtists(raw: string | null | undefined): string[] {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  const parts = s
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b)\s*/i)
    .map(cleanString)
    .filter(Boolean);
  const whole = cleanString(s);
  if (whole && !parts.includes(whole)) parts.unshift(whole);
  return parts;
}

function candidateArtists(c: MonochromeCandidate): string[] {
  const names: string[] = [];
  if (Array.isArray(c.artistNames)) {
    for (const n of c.artistNames) {
      const cleaned = cleanString(n);
      if (cleaned) names.push(cleaned);
    }
  }
  if (Array.isArray(c.artists)) {
    for (const a of c.artists) {
      const cleaned = cleanString(a?.name || a?.displayName);
      if (cleaned && !names.includes(cleaned)) names.push(cleaned);
    }
  }
  return names;
}

function toSeconds(d: number | undefined): number {
  if (!d || !Number.isFinite(d) || d <= 0) return 0;
  return d > 1000 ? Math.round(d / 1000) : Math.round(d);
}

/** Scores a monochrome search candidate against target metadata.
 * Exact ISRC match returns 200; otherwise requires matching title and artist
 * (when a target artist is supplied), with a duration bonus. */
export function scoreTrackCandidate(
  candidate: MonochromeCandidate | null | undefined,
  target: MonochromeTarget | null | undefined,
): number {
  if (!candidate || !target) return 0;
  if (candidate.playable === false) return 0;

  const targetIsrc = String(target.isrc ?? "").trim().toLowerCase();
  const candIsrc = String(candidate.isrc ?? "").trim().toLowerCase();
  if (targetIsrc && candIsrc && targetIsrc === candIsrc) {
    return 200;
  }

  let score = 0;
  const targetTitle = cleanString(target.title);
  const candTitle = cleanString(candidate.title);
  if (targetTitle && candTitle) {
    if (targetTitle === candTitle) {
      score += 100;
    } else if (targetTitle.includes(candTitle) || candTitle.includes(targetTitle)) {
      score += 65;
    }
  }
  if (score === 0) return 0;

  const targetArtists = splitArtists(target.artist);
  const candArtists = candidateArtists(candidate);
  if (targetArtists.length > 0 && candArtists.length > 0) {
    const hasArtistMatch = targetArtists.some((tName) =>
      candArtists.some((cName) => cName === tName || cName.includes(tName) || tName.includes(cName)),
    );
    if (!hasArtistMatch) return 0;
    score += 50;
  }

  const targetDur = toSeconds(target.duration);
  const candDur = toSeconds(candidate.duration);
  if (targetDur > 0 && candDur > 0) {
    const diff = Math.abs(targetDur - candDur);
    if (diff <= 3) score += 25;
    else if (diff <= 7) score += 10;
  }

  return score;
}

function buildResolved(trackId: string): MonochromeResolvedTrack {
  const base = monochromeTracksBase();
  if (!base) throw new Error("MONOCHROME_TRACKS_URL is not configured");
  return {
    trackId,
    url: `${base}/track/${trackId}`,
    publicUrl: `/api/music/stream?id=${trackId}&source=monochrome`,
    mimeType: "audio/flac",
  };
}

const resolvedIds = new LruCache<string>(
  "monochromeTracks",
  10_000,
  RESOLVE_CACHE_TTL_MS,
  Date.now,
  false,
);
const inFlight = new Map<string, Promise<string>>();

const artistCatalogCache = new LruCache<MonochromeLookupResult<MonochromeArtistCatalog>>(
  "monochromeArtists",
  2_000,
  CATALOG_CACHE_TTL_MS,
  Date.now,
  false,
);
const inFlightArtists = new Map<string, Promise<MonochromeLookupResult<MonochromeArtistCatalog>>>();

const releaseCatalogCache = new LruCache<MonochromeLookupResult<MonochromeReleaseDetail>>(
  "monochromeReleases",
  4_000,
  CATALOG_CACHE_TTL_MS,
  Date.now,
  false,
);
const inFlightReleases = new Map<string, Promise<MonochromeLookupResult<MonochromeReleaseDetail>>>();

export function clearMonochromeTracksCache(): void {
  resolvedIds.clear();
  inFlight.clear();
  artistCatalogCache.clear();
  inFlightArtists.clear();
  releaseCatalogCache.clear();
  inFlightReleases.clear();
}

function cacheKeyFor(target: MonochromeTarget): string {
  const isrc = String(target.isrc ?? "").trim().toUpperCase();
  if (isrc) return `isrc:${isrc}`;
  return `meta:${cleanString(target.artist)}|${cleanString(target.title)}|${toSeconds(target.duration)}`;
}

async function searchAndMatch(target: MonochromeTarget): Promise<string> {
  const base = monochromeTracksBase();
  if (!base) throw new Error("MONOCHROME_TRACKS_URL is not configured");
  const title = String(target.title ?? "").trim();
  const artist = String(target.artist ?? "").trim();
  const query = `${artist} ${title}`.trim();
  if (!query) throw new MonochromeNotFoundError("Missing track metadata to match");

  const url = new URL(`${base}/search/tracks`);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(SEARCH_LIMIT));

  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Monochrome search HTTP ${res.status}`);
  }

  const data = (await res.json()) as { tracks?: MonochromeCandidate[] };
  const candidates = Array.isArray(data?.tracks) ? data.tracks : [];

  let best: MonochromeCandidate | null = null;
  let bestScore = 0;
  for (const cand of candidates) {
    const score = scoreTrackCandidate(cand, target);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  const trackId = best ? String(best.trackId ?? best.id ?? "").trim() : "";
  if (!trackId || bestScore < MIN_MATCH_SCORE || !/^\d{1,24}$/.test(trackId)) {
    throw new MonochromeNotFoundError("No monochrome match for this track");
  }
  return trackId;
}

/** Resolves a track (by native snowflake id, ISRC, or artist + title + duration)
 * to a direct monochrome FLAC track URL. */
export async function resolveMonochromeTrack(
  target: MonochromeTarget,
): Promise<MonochromeResolvedTrack> {
  const rawId = String(target.id ?? "").trim();
  if (MONOCHROME_ID_RE.test(rawId)) {
    return buildResolved(rawId);
  }

  const key = cacheKeyFor(target);
  const hit = resolvedIds.get(key);
  if (hit) return buildResolved(hit);

  let job = inFlight.get(key);
  if (!job) {
    job = searchAndMatch(target)
      .then((trackId) => {
        resolvedIds.set(key, trackId);
        return trackId;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }

  return buildResolved(await job);
}

function formatArtistNames(
  c: { artistNames?: string[]; artists?: Array<{ name?: string; displayName?: string }> },
  fallback = "Unknown",
): string {
  if (Array.isArray(c.artistNames) && c.artistNames.length > 0) {
    const joined = c.artistNames.map((n) => String(n ?? "").trim()).filter(Boolean).join(", ");
    if (joined) return joined;
  }
  if (Array.isArray(c.artists) && c.artists.length > 0) {
    const joined = c.artists
      .map((a) => String(a?.name || a?.displayName || "").trim())
      .filter(Boolean)
      .join(", ");
    if (joined) return joined;
  }
  return fallback;
}

function extractArtistNames(r: {
  artistNames?: string[];
  artists?: Array<{ name?: string; displayName?: string }>;
}): string[] {
  const out: string[] = [];
  if (Array.isArray(r.artistNames)) {
    for (const n of r.artistNames) {
      const t = String(n ?? "").trim();
      if (t && !out.includes(t)) out.push(t);
    }
  }
  if (Array.isArray(r.artists)) {
    for (const a of r.artists) {
      const t = String(a?.name || a?.displayName || "").trim();
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

function toReleaseSummary(raw: MonochromeRawRelease | null | undefined): MonochromeReleaseSummary | null {
  if (!raw) return null;
  const releaseId = String(raw.releaseId ?? raw.id ?? "").trim();
  const title = String(raw.title ?? "").trim();
  if (!releaseId || !/^\d{1,24}$/.test(releaseId) || !title) return null;
  return {
    releaseId,
    title,
    artistNames: extractArtistNames(raw),
    releaseType: raw.releaseType ? String(raw.releaseType).toUpperCase() : undefined,
    releaseDate: raw.releaseDate ? String(raw.releaseDate) : undefined,
    artwork: toInternalCoverUrl(raw.artwork || raw.cover),
    explicit: Boolean(raw.explicit),
  };
}

function mapPlayableCandidates(
  rawTracks: MonochromeCandidate[],
  opts: {
    fallbackArtist?: string;
    fallbackAlbum?: string;
    fallbackArtwork?: string;
    releaseTitleById?: Map<string, string>;
  } = {},
): ClientTrack[] {
  const seenIds = new Set<string>();
  const seenIsrcs = new Set<string>();
  const out: ClientTrack[] = [];

  for (const raw of rawTracks) {
    if (!raw || raw.playable === false) continue;
    const trackId = String(raw.trackId ?? raw.id ?? "").trim();
    if (!trackId || !/^\d{1,24}$/.test(trackId) || seenIds.has(trackId)) continue;

    const isrc = String(raw.isrc ?? "").trim() || undefined;
    const isrcKey = isrc?.toLowerCase();
    if (isrcKey && seenIsrcs.has(isrcKey)) continue;

    const title = String(raw.title ?? "").trim();
    if (!title) continue;
    const artist = formatArtistNames(raw, opts.fallbackArtist || "Unknown");
    const duration = toSeconds(raw.duration);

    seenIds.add(trackId);
    if (isrcKey) {
      seenIsrcs.add(isrcKey);
      resolvedIds.set(`isrc:${isrc!.toUpperCase()}`, trackId);
    }

    const relId = raw.releaseId != null ? String(raw.releaseId).trim() : "";
    const album =
      String(raw.albumTitle || raw.releaseTitle || "").trim() ||
      (relId ? opts.releaseTitleById?.get(relId) : undefined) ||
      opts.fallbackAlbum ||
      undefined;

    out.push({
      id: trackId,
      title,
      artist,
      album,
      artwork: toInternalCoverUrl(raw.artwork || raw.cover) || opts.fallbackArtwork || "",
      duration,
      explicit: Boolean(raw.explicit),
      isrc,
      source: "monochrome",
    });
  }

  return out;
}

async function fetchStreamerJson<T>(url: URL): Promise<T> {
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Streamer HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** Searches the configured track streamer and returns only playable tracks,
 * carrying their native snowflake ids so playback needs no second lookup. */
export async function searchMonochromeTracks(
  query: string,
  limit = 25,
): Promise<ClientTrack[]> {
  const base = monochromeTracksBase();
  if (!base) throw new Error("MONOCHROME_TRACKS_URL is not configured");
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const capped = Math.max(1, Math.min(30, Math.floor(limit) || 25));
  const url = new URL(`${base}/search/tracks`);
  url.searchParams.set("q", cleanQuery);
  url.searchParams.set("limit", String(capped));

  const data = await fetchStreamerJson<{ tracks?: MonochromeCandidate[] }>(url);
  const rawTracks = Array.isArray(data?.tracks) ? data.tracks : [];
  return mapPlayableCandidates(rawTracks);
}

/** Searches the configured track streamer for releases (albums, EPs, singles). */
export async function searchMonochromeReleases(
  query: string,
  limit = 20,
): Promise<MonochromeReleaseSummary[]> {
  const base = monochromeTracksBase();
  if (!base) throw new Error("MONOCHROME_TRACKS_URL is not configured");
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];

  const capped = Math.max(1, Math.min(30, Math.floor(limit) || 20));
  const url = new URL(`${base}/search/releases`);
  url.searchParams.set("q", cleanQuery);
  url.searchParams.set("limit", String(capped));

  const data = await fetchStreamerJson<{ releases?: MonochromeRawRelease[] }>(url);
  const rawList = Array.isArray(data?.releases) ? data.releases : [];
  const seen = new Set<string>();
  const out: MonochromeReleaseSummary[] = [];
  for (const r of rawList) {
    const parsed = toReleaseSummary(r);
    if (!parsed || seen.has(parsed.releaseId)) continue;
    seen.add(parsed.releaseId);
    out.push(parsed);
  }
  return out;
}

function artistsOverlap(a: string | string[], b: string | string[]): boolean {
  const listA = (Array.isArray(a) ? a : [a])
    .flatMap((s) => [normalizeCatalogText(s), ...splitArtists(s)])
    .filter(Boolean);
  const listB = (Array.isArray(b) ? b : [b])
    .flatMap((s) => [normalizeCatalogText(s), ...splitArtists(s)])
    .filter(Boolean);
  if (!listA.length || !listB.length) return false;
  return listA.some((x) => listB.some((y) => x === y || x.includes(y) || y.includes(x)));
}

const isGenericArtist = (name: string | undefined) => {
  const t = String(name ?? "").trim();
  return !t || /^(various artists|unknown( artist)?)$/i.test(t);
};

/** Looks up an artist's available discography and playable top tracks on the
 * configured streamer (combining /artists/:id with /search/releases so collab
 * singles credited to multiple artists are also kept). Transient errors are not
 * cached so the next request recovers immediately. */
export async function findMonochromeArtist(
  artistName: string,
): Promise<MonochromeLookupResult<MonochromeArtistCatalog>> {
  const base = monochromeTracksBase();
  if (!base) return { status: "error", error: new Error("MONOCHROME_TRACKS_URL is not configured") };
  const cleanName = artistName.trim();
  const wantKey = normalizeCatalogText(cleanName);
  if (!wantKey) return { status: "not_found" };

  const cached = artistCatalogCache.get(wantKey);
  if (cached) return cached;

  let job = inFlightArtists.get(wantKey);
  if (!job) {
    job = (async (): Promise<MonochromeLookupResult<MonochromeArtistCatalog>> => {
      const artistSearchUrl = new URL(`${base}/search/artists`);
      artistSearchUrl.searchParams.set("q", cleanName);
      artistSearchUrl.searchParams.set("limit", "8");

      let artistErr: Error | null = null;
      let releaseErr: Error | null = null;

      const [artistSearch, searchedReleases] = await Promise.all([
        fetchStreamerJson<{ artists?: MonochromeRawArtist[] }>(artistSearchUrl).catch((e) => {
          artistErr = e instanceof Error ? e : new Error(String(e));
          return null;
        }),
        searchMonochromeReleases(cleanName, 30).catch((e) => {
          releaseErr = e instanceof Error ? e : new Error(String(e));
          return null;
        }),
      ]);

      if (!artistSearch && !searchedReleases) {
        return { status: "error", error: artistErr || releaseErr || new Error("Streamer artist lookup failed") };
      }

      const candidates = Array.isArray(artistSearch?.artists) ? artistSearch.artists : [];
      const exactMatches = candidates.filter((a) => {
        const n = normalizeCatalogText(a?.name || a?.displayName);
        return n && n === wantKey;
      });
      const picked =
        exactMatches.find((a) => a.isVerified && a.avatar) ??
        exactMatches.find((a) => Boolean(a.avatar)) ??
        exactMatches[0] ??
        null;

      let detail: MonochromeRawArtist | null = null;
      const pickedId = picked ? String(picked.artistId ?? picked.id ?? "").trim() : "";
      if (pickedId && /^\d{1,24}$/.test(pickedId)) {
        try {
          detail = await fetchStreamerJson<MonochromeRawArtist>(new URL(`${base}/artists/${pickedId}`));
        } catch (e) {
          // If the profile fetch itself failed and we have no fallback releases, surface as error.
          if (!searchedReleases) {
            return { status: "error", error: e instanceof Error ? e : new Error(String(e)) };
          }
        }
      }

      const releaseMap = new Map<string, MonochromeReleaseSummary>();
      const addRelease = (r: MonochromeReleaseSummary | null) => {
        if (!r) return;
        const existing = releaseMap.get(r.releaseId);
        if (!existing) {
          releaseMap.set(r.releaseId, r);
        } else if (!existing.artistNames.length && r.artistNames.length) {
          releaseMap.set(r.releaseId, { ...existing, artistNames: r.artistNames });
        }
      };

      if (detail) {
        for (const list of [detail.releases, detail.albums, detail.singles, detail.compilations]) {
          if (!Array.isArray(list)) continue;
          for (const raw of list) addRelease(toReleaseSummary(raw));
        }
      }
      if (Array.isArray(searchedReleases)) {
        for (const r of searchedReleases) {
          if (r.artistNames.length > 0 && artistsOverlap(r.artistNames, cleanName)) {
            addRelease(r);
          }
        }
      }

      const releases = [...releaseMap.values()];
      const releaseTitleById = new Map<string, string>();
      for (const r of releases) releaseTitleById.set(r.releaseId, r.title);

      const resolvedName = String(detail?.name || detail?.displayName || picked?.name || cleanName).trim();
      const topTracks = Array.isArray(detail?.topTracks)
        ? mapPlayableCandidates(detail.topTracks, {
            fallbackArtist: resolvedName,
            releaseTitleById,
          })
        : [];

      const outcome: MonochromeLookupResult<MonochromeArtistCatalog> =
        !detail && releases.length === 0
          ? { status: "not_found" }
          : {
              status: "found",
              data: {
                artistId: pickedId || null,
                name: resolvedName,
                releases,
                topTracks,
              },
            };

      artistCatalogCache.set(wantKey, outcome);
      return outcome;
    })().finally(() => inFlightArtists.delete(wantKey));
    inFlightArtists.set(wantKey, job);
  }

  return job;
}

/** Looks up a single release (album/EP/single) and its playable tracks on the
 * configured streamer. Transient errors are not cached. */
export async function findMonochromeRelease(
  artistName: string,
  albumTitle: string,
): Promise<MonochromeLookupResult<MonochromeReleaseDetail>> {
  const base = monochromeTracksBase();
  if (!base) return { status: "error", error: new Error("MONOCHROME_TRACKS_URL is not configured") };
  const cleanTitle = albumTitle.trim();
  const wantTitle = normalizeCatalogText(cleanTitle);
  if (!wantTitle) return { status: "not_found" };

  const cleanArtist = isGenericArtist(artistName) ? "" : artistName.trim();
  const cacheKey = `${normalizeCatalogText(cleanArtist)}|${wantTitle}`;
  const cached = releaseCatalogCache.get(cacheKey);
  if (cached) return cached;

  let job = inFlightReleases.get(cacheKey);
  if (!job) {
    job = (async (): Promise<MonochromeLookupResult<MonochromeReleaseDetail>> => {
      const query = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
      let candidates: MonochromeReleaseSummary[];
      try {
        candidates = await searchMonochromeReleases(query, 10);
      } catch (e) {
        return { status: "error", error: e instanceof Error ? e : new Error(String(e)) };
      }

      const matchesTitle = (r: MonochromeReleaseSummary) => normalizeCatalogText(r.title) === wantTitle;
      const matchesArtist = (r: MonochromeReleaseSummary) =>
        !cleanArtist || r.artistNames.length === 0 || artistsOverlap(r.artistNames, cleanArtist);

      const exact = candidates.filter((r) => matchesTitle(r) && matchesArtist(r));
      const picked =
        exact.find((r) => r.explicit) ??
        exact[0] ??
        candidates.find((r) => {
          if (!matchesArtist(r)) return false;
          const rt = normalizeCatalogText(r.title);
          return wantTitle.length >= 4 && rt.length >= 4 && (rt.startsWith(wantTitle) || wantTitle.startsWith(rt));
        });

      if (!picked) {
        const miss: MonochromeLookupResult<MonochromeReleaseDetail> = { status: "not_found" };
        releaseCatalogCache.set(cacheKey, miss);
        return miss;
      }

      let rawDetail: MonochromeRawRelease;
      try {
        rawDetail = await fetchStreamerJson<MonochromeRawRelease>(new URL(`${base}/releases/${picked.releaseId}`));
      } catch (e) {
        return { status: "error", error: e instanceof Error ? e : new Error(String(e)) };
      }

      const summary = toReleaseSummary(rawDetail) ?? picked;
      const tracks = mapPlayableCandidates(Array.isArray(rawDetail?.tracks) ? rawDetail.tracks : [], {
        fallbackArtist: summary.artistNames.join(", ") || cleanArtist || "Unknown",
        fallbackAlbum: summary.title,
        fallbackArtwork: summary.artwork,
      });

      const found: MonochromeLookupResult<MonochromeReleaseDetail> = {
        status: "found",
        data: { ...summary, tracks },
      };
      releaseCatalogCache.set(cacheKey, found);
      return found;
    })().finally(() => inFlightReleases.delete(cacheKey));
    inFlightReleases.set(cacheKey, job);
  }

  return job;
}

/** Filters Tidal releases to only those available on the configured streamer.
 * `checkArtist` defaults to true (for global search, so another artist's album
 * with the same title doesn't slip through) and is set to false on an artist's
 * own page where `available` is already scoped to that artist. */
export function filterReleasesByAvailable<
  T extends { id?: number | string; title: string; artist?: { name?: string } },
>(
  tidalReleases: T[],
  available: MonochromeReleaseSummary[],
  opts: { checkArtist?: boolean; matchedTracks?: ClientTrack[] } = {},
): T[] {
  if (!tidalReleases.length) return [];
  const checkArtist = opts.checkArtist !== false;
  const byTitle = new Map<string, MonochromeReleaseSummary[]>();
  for (const r of available) {
    const key = normalizeCatalogText(r.title);
    if (!key) continue;
    const list = byTitle.get(key);
    if (list) list.push(r);
    else byTitle.set(key, [r]);
  }

  const matchedAlbumIds = new Set<string>();
  const matchedAlbumTitles = new Set<string>();
  for (const t of opts.matchedTracks ?? []) {
    if (t.albumId != null) matchedAlbumIds.add(String(t.albumId));
    const ak = normalizeCatalogText(t.album);
    if (ak) matchedAlbumTitles.add(ak);
  }

  return tidalReleases.filter((album) => {
    if (album.id != null && matchedAlbumIds.has(String(album.id))) return true;
    const key = normalizeCatalogText(album.title);
    if (!key) return false;
    const hits = byTitle.get(key);
    if (hits && hits.length > 0) {
      if (!checkArtist || isGenericArtist(album.artist?.name)) return true;
      return hits.some(
        (h) => h.artistNames.length === 0 || artistsOverlap(h.artistNames, album.artist!.name!),
      );
    }
    if (!checkArtist && matchedAlbumTitles.has(key)) return true;
    return false;
  });
}

/** Matches Tidal album tracks to playable tracks on the corresponding streamer
 * release (ISRC first, normalized title second), keeping Tidal metadata while
 * upgrading ids to native streamer snowflakes and dropping unavailable tracks. */
export function matchAlbumTracksToStreamer(
  tidalTracks: ClientTrack[],
  streamerTracks: ClientTrack[],
  albumMeta: { title: string; id: number; artistId?: number; artwork?: string },
): ClientTrack[] {
  if (!streamerTracks.length) return [];

  const byIsrc = new Map<string, ClientTrack>();
  const byTitle = new Map<string, ClientTrack>();
  for (const st of streamerTracks) {
    const isrc = String(st.isrc ?? "").trim().toLowerCase();
    if (isrc && !byIsrc.has(isrc)) byIsrc.set(isrc, st);
    const tk = normalizeCatalogText(st.title);
    if (tk && !byTitle.has(tk)) byTitle.set(tk, st);
  }

  const matched: ClientTrack[] = [];
  for (const tt of tidalTracks) {
    const isrc = String(tt.isrc ?? "").trim().toLowerCase();
    let hit = isrc ? byIsrc.get(isrc) : undefined;
    if (!hit) {
      const tk = normalizeCatalogText(tt.title);
      if (tk) hit = byTitle.get(tk);
    }
    if (!hit) continue;
    matched.push({
      ...tt,
      id: hit.id,
      isrc: tt.isrc || hit.isrc,
      artwork: tt.artwork || hit.artwork || albumMeta.artwork || "",
      source: "monochrome",
    });
  }

  if (matched.length > 0) return matched;

  // Release matched, but track titles didn't line up (e.g. script differences):
  // still show the release's real playable tracks with Tidal's album metadata.
  return streamerTracks.map((st) => ({
    ...st,
    album: st.album || albumMeta.title,
    albumId: albumMeta.id,
    artistId: st.artistId ?? albumMeta.artistId,
    artwork: albumMeta.artwork || st.artwork,
  }));
}

/** Enriches playable streamer tracks with Tidal metadata (album, albumId,
 * artistId, high-res cover, explicit flag) while keeping the streamer's native
 * track id and source so playback stays direct and guaranteed playable. */
export function enrichWithTidalMetadata(
  tracks: ClientTrack[],
  tidalTracks: ClientTrack[],
): ClientTrack[] {
  if (!tracks.length || !tidalTracks.length) return tracks;

  const byIsrc = new Map<string, ClientTrack>();
  const byTitleArtist = new Map<string, ClientTrack>();

  for (const t of tidalTracks) {
    const isrc = String(t.isrc ?? "").trim().toLowerCase();
    if (isrc && !byIsrc.has(isrc)) byIsrc.set(isrc, t);

    const titleKey = normalizeCatalogText(t.title);
    const artistKey = splitArtists(t.artist)[0] ?? "";
    if (titleKey && artistKey) {
      const key = `${titleKey}|${artistKey}`;
      if (!byTitleArtist.has(key)) byTitleArtist.set(key, t);
    }
  }

  return tracks.map((track) => {
    const isrc = String(track.isrc ?? "").trim().toLowerCase();
    let match = isrc ? byIsrc.get(isrc) : undefined;
    if (!match) {
      const titleKey = normalizeCatalogText(track.title);
      const artists = splitArtists(track.artist);
      for (const a of artists) {
        match = byTitleArtist.get(`${titleKey}|${a}`);
        if (match) break;
      }
    }
    if (!match) return track;

    return {
      ...track,
      artistId: track.artistId ?? match.artistId,
      album: track.album || match.album,
      albumId: track.albumId ?? match.albumId,
      artwork: match.artwork || track.artwork,
      explicit: track.explicit || match.explicit,
      isrc: track.isrc || match.isrc,
    };
  });
}
