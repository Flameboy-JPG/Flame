// Endless radio: before the queue runs out, more songs like the ones just
// played. fetchRadio asks the server's ranked radio (POST /api/music/radio).
// pickRadioTracks is the older path, built only on endpoints Music already has
// (an artist's similar artists, an artist's top tracks, a name-to-artist
// lookup), kept for servers and CDN builds that predate the route.

import type { MusicTrack } from "./music";
import { authHeaders } from "./session";
import { artistKeys, getTaste, peekTaste, trackKey, type TasteMix } from "./taste";

export const RADIO_BATCH = 6;
/** How far back the seeds are taken from: the last few songs, not the album
 * the queue started with an hour ago. */
const SEED_WINDOW = 4;
const ARTISTS_PER_BATCH = 3;
const TRACKS_PER_ARTIST = 2;

export interface RadioFetchers {
  similarArtists: (artistId: number) => Promise<number[]>;
  topTracks: (artistId: number) => Promise<MusicTrack[]>;
  /** For a track from a source with no artist ids (YouTube Music, SoundCloud). */
  artistIdByName: (name: string) => Promise<number | null>;
}

const key = (t: Pick<MusicTrack, "title" | "artist">) =>
  `${t.title.toLowerCase().replace(/\s*\(.*?\)\s*/g, "").trim()}|${t.artist.toLowerCase()}`;

/** Fisher–Yates with an injectable random, for the tests. */
export function shuffled<T>(list: T[], random = Math.random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Up to RADIO_BATCH songs to append after `queue`. None of them is already in
 * the queue (by id, or by title and artist, since the same song comes back
 * from another source under another id), and no artist gets more than
 * TRACKS_PER_ARTIST, so the radio wanders instead of playing one discography.
 * An empty result means nothing was found; the caller stops as it would have.
 */
export async function pickRadioTracks(
  queue: MusicTrack[],
  f: RadioFetchers,
  random = Math.random,
): Promise<MusicTrack[]> {
  const recent = queue.slice(-SEED_WINDOW).reverse();
  const seedIds: number[] = [];
  for (const t of recent) {
    const id = t.artistId ?? (await f.artistIdByName(t.artist.split(",")[0].trim()).catch(() => null));
    if (id != null && !seedIds.includes(id)) seedIds.push(id);
    if (seedIds.length >= 2) break;
  }
  if (seedIds.length === 0) return [];

  const similar = new Set<number>();
  for (const id of seedIds) {
    for (const s of await f.similarArtists(id).catch(() => [])) if (!seedIds.includes(s)) similar.add(s);
  }
  // Mostly new artists, with one of the seeds kept in the mix so the radio
  // does not drift away from what was playing in a single step.
  const artists = [...shuffled([...similar], random).slice(0, ARTISTS_PER_BATCH), seedIds[0]];

  const seen = new Set(queue.map((t) => t.id));
  const seenKeys = new Set(queue.map(key));
  const picked: MusicTrack[] = [];
  for (const artistId of artists) {
    const tracks = shuffled(await f.topTracks(artistId).catch(() => []), random);
    let taken = 0;
    for (const t of tracks) {
      if (taken >= TRACKS_PER_ARTIST || picked.length >= RADIO_BATCH) break;
      if (seen.has(t.id) || seenKeys.has(key(t))) continue;
      seen.add(t.id);
      seenKeys.add(key(t));
      picked.push(t);
      taken++;
    }
  }
  return shuffled(picked, random);
}

/** The fetchers against this app's own /api/music routes. */
export const apiRadioFetchers: RadioFetchers = {
  similarArtists: async (id) => {
    const res = await fetch(`/api/music/artist/${id}/similar`);
    if (!res.ok) return [];
    const data = (await res.json()) as { artists?: { id?: number }[] };
    return (data.artists ?? []).map((a) => a.id).filter((x): x is number => typeof x === "number");
  },
  topTracks: async (id) => {
    const res = await fetch(`/api/music/artist/${id}`);
    if (!res.ok) return [];
    const data = (await res.json()) as { tracks?: MusicTrack[] };
    return data.tracks ?? [];
  },
  artistIdByName: async (name) => {
    if (!name) return null;
    const res = await fetch(`/api/music/lookup/artist?name=${encodeURIComponent(name)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: number };
    return typeof data.id === "number" ? data.id : null;
  },
};

/** What POST /api/music/radio takes. Keys are trackKey / artistKey values
 * (taste.ts). */
export interface RadioRequest {
  seeds: Pick<MusicTrack, "id" | "source" | "title" | "artist" | "artistId" | "duration">[];
  /** An artist's radio instead of (or when no seed resolves) songs like the seeds. */
  artistId?: number;
  exclude?: string[];
  avoidArtists?: string[];
  favorArtists?: { key: string; weight: number }[];
  limit?: number;
  /** Leave out what the listener already plays a lot (the Discover mix). */
  discover?: boolean;
  /** An artist mix's artist (artistKey), who gets a third of the songs. */
  focusArtist?: string;
}

/** How many autoplay asks for at a time: enough that the next song is
 * always queued, few enough that a skip-happy listener steers it quickly. */
export const RADIO_PREFETCH = 8;

const MAX_SEEDS = 5;
const MAX_EXCLUDE = 500;
const MAX_AVOID = 100;
const MAX_FAVOR = 30;
const MAX_LIMIT = 25;

/** The request cut to what the route accepts (it 400s past a cap), each seed
 * reduced to the fields it reads. */
function trimRadioRequest(req: RadioRequest): RadioRequest {
  return {
    seeds: req.seeds
      .slice(0, MAX_SEEDS)
      .map(({ id, source, title, artist, artistId, duration }) => ({ id, source, title, artist, artistId, duration })),
    artistId: req.artistId,
    exclude: req.exclude && [...new Set(req.exclude)].slice(0, MAX_EXCLUDE),
    avoidArtists: req.avoidArtists && [...new Set(req.avoidArtists)].slice(0, MAX_AVOID),
    favorArtists: req.favorArtists?.slice(0, MAX_FAVOR),
    limit: req.limit === undefined ? undefined : Math.min(MAX_LIMIT, Math.max(1, Math.round(req.limit))),
    discover: req.discover || undefined,
    focusArtist: req.focusArtist || undefined,
  };
}

/** What the listener's taste adds to a radio request: songs already queued,
 * just played or hidden stay out, hidden artists are avoided, and the ones
 * they play most lean the ranking. From the cached copy only, so autoplay
 * never waits on /api/taste; a stale copy is refreshed in the background. */
export function tasteFilters(queue: MusicTrack[] = []): Pick<RadioRequest, "exclude" | "avoidArtists" | "favorArtists"> {
  const taste = peekTaste();
  void getTaste();
  // Hidden first and the queue from its end, so the cap cuts the oldest history.
  const exclude = [
    ...(taste?.hidden.tracks.map((h) => h.key) ?? []),
    ...queue.map(trackKey).reverse(),
    ...(taste?.recent ?? []),
  ];
  return {
    exclude: [...new Set(exclude)].slice(0, MAX_EXCLUDE),
    avoidArtists: taste?.hidden.artists.map((a) => a.key).slice(0, MAX_AVOID),
    favorArtists: taste?.artists.slice(0, MAX_FAVOR).map((a) => ({ key: a.key, weight: a.affinity })),
  };
}

// A YouTube Music song's id is its video id, a string: a number-only check
// threw away every one the radio sent, so a small artist's batch came back
// empty (or only its Tidal songs, from an earlier seed's genre).
const isTrack = (t: unknown): t is MusicTrack =>
  !!t &&
  (typeof (t as MusicTrack).id === "number" ||
    (typeof (t as { id: unknown }).id === "string" && (t as { id: string }).id.length > 0)) &&
  typeof (t as MusicTrack).title === "string" &&
  typeof (t as MusicTrack).artist === "string";

/** Songs from the server's radio, or null where it has none (an older server
 * without the route, or an error), so the caller can fall back. */
export async function fetchRadio(req: RadioRequest): Promise<MusicTrack[] | null> {
  try {
    const res = await fetch("/api/music/radio", {
      method: "POST",
      // Signed in, the rate limit counts the account; without the header a
      // whole school's listeners share one address's.
      headers: authHeaders(true),
      body: JSON.stringify(trimRadioRequest(req)),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { tracks?: unknown };
    return Array.isArray(data?.tracks) ? data.tracks.filter(isTrack) : null;
  } catch {
    return null;
  }
}

/** Played songs further back than this are dropped as autoplay adds more, so
 * the queue, and the whole state posted to the Music page on every change,
 * stays bounded however long it runs. */
export const QUEUE_HISTORY_KEEP = 50;

/** What autoplay builds on, at most three:
 * - On a manual queue, the queue's last song leads (what the batch follows),
 *   then the playing song, then earlier non-skipped songs.
 * - Once autoplay is running (`auto: true` songs at the tail), anchor on the
 *   listener's own chosen song (or the playing non-skipped song) instead of an
 *   unplayed auto-queued tail track, so one off-vibe pick cannot drift the
 *   whole session away from what the listener actually wanted. */
export function radioSeeds(queue: MusicTrack[], index: number, skipped: ReadonlySet<string>): MusicTrack[] {
  const out: MusicTrack[] = [];
  const seen = new Set<string>();
  const last = queue.length - 1;
  const tailIsManual = last >= 0 && !queue[last]?.auto;

  const tryAdd = (i: number) => {
    const t = queue[i];
    if (!t) return;
    const k = trackKey(t);
    if (seen.has(k) || (i <= index && i !== last && skipped.has(k))) return;
    if (i > index && skipped.has(k)) return;
    seen.add(k);
    out.push(t);
  };

  if (tailIsManual) {
    tryAdd(last);
    tryAdd(index);
    for (let i = index - 1; i >= 0 && out.length < 3; i--) tryAdd(i);
  } else {
    // Anchor on the most recent non-skipped listener-chosen song first.
    for (let i = index; i >= 0 && out.length < 1; i--) {
      if (!queue[i]?.auto) tryAdd(i);
    }
    // Then the currently playing song (if not skipped), then earlier non-skipped tracks.
    if (out.length < 3 && index >= 0 && index < queue.length && !skipped.has(trackKey(queue[index]))) {
      tryAdd(index);
    }
    for (let i = index - 1; i >= 0 && out.length < 3; i--) {
      if (!queue[i]?.auto) tryAdd(i);
    }
    for (let i = index - 1; i >= 0 && out.length < 3; i--) {
      tryAdd(i);
    }
    // Last resort (e.g. only skipped current song in queue): keep the playing song.
    if (out.length === 0 && queue[index]) out.push(queue[index]);
  }
  return out.slice(0, 3);
}

/** Autoplay's next songs: the server's radio, or where it has none the
 * similar-artists path, with what the listener hid left out of that too. */
export async function nextRadioBatch(
  queue: MusicTrack[],
  seeds: MusicTrack[],
  limit = RADIO_PREFETCH,
  fetchers = apiRadioFetchers,
): Promise<MusicTrack[]> {
  const filters = tasteFilters(queue);
  const served = await fetchRadio({ seeds, limit, ...filters });
  if (served && served.length > 0) return served;
  const exclude = new Set(filters.exclude);
  const avoid = new Set(filters.avoidArtists);
  return (await pickRadioTracks(queue, fetchers)).filter(
    (t) => !exclude.has(trackKey(t)) && !artistKeys(t.artist).some((k) => avoid.has(k)),
  );
}

/** The songs a mix plays: its own list (On Repeat, Throwback) or a radio from
 * its seeds. */
export async function fetchMixTracks(mix: TasteMix, alsoExclude: string[] = []): Promise<MusicTrack[]> {
  if (mix.tracks) return mix.tracks;
  const filters = tasteFilters();
  const tracks = await fetchRadio({
    seeds: mix.seeds,
    artistId: mix.artistId,
    discover: mix.discover,
    focusArtist: mix.kind === "artist" ? mix.key.slice("artist:".length) : undefined,
    limit: MAX_LIMIT,
    ...filters,
    // The other mixes' songs too: drawn from one listener's taste, the mixes
    // otherwise came out nearly the same.
    exclude: [...(filters.exclude ?? []), ...alsoExclude],
  });
  return tracks ?? [];
}
