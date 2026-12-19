// Songs like the ones given: Tidal's per-track radio (100 ranked songs per
// seed) and YouTube Music's (about 50) fused across seeds, anchored on the
// first seed, filtered against what the listener already has or hid, and
// spaced so no artist plays twice in a row. Stateless and DB-free, so it runs
// in the media process behind POST /api/music/radio.

import { artistKey, artistKeys, primaryArtist, trackKey } from "./taste";
import {
  tidalApi,
  tidalRecommendations,
  tidalSearchTracks,
  toClientTrack,
  type ClientTrack,
  type TidalArtist,
  type TidalTrack,
} from "./tidal";
import { LruCache } from "./userCache";
import { invidiousEnabled, ytmClientTrack, ytmRadio, ytmResolveVideoId, ytmSearch } from "./ytm";

export interface RadioSeed {
  id: number | string;
  source?: string;
  title: string;
  artist: string;
  artistId?: number;
  duration?: number;
}

export interface RadioRequest {
  seeds: RadioSeed[];
  artistId?: number;
  /** trackKey values to leave out (the queue, recent plays, disliked songs). */
  exclude: string[];
  /** artistKey values never to play. */
  avoidArtists: string[];
  favorArtists: { key: string; weight: number }[];
  limit: number;
  discover?: boolean;
  /** An artist mix's artist (artistKey): it gets a third of the batch rather
   * than the two songs any other artist is held to. */
  focusArtist?: string;
}

type Candidate = ClientTrack & {
  popularity?: number;
  bpm?: number;
  coArtistIds?: number[];
};

function toCandidate(t: TidalTrack): Candidate {
  const coArtistIds = (t.artists ?? [])
    .map((a) => a?.id)
    .filter((id): id is number => typeof id === "number" && id > 0);
  return {
    ...toClientTrack(t),
    popularity: typeof t.popularity === "number" ? t.popularity : undefined,
    bpm: typeof t.bpm === "number" && t.bpm > 40 ? t.bpm : undefined,
    coArtistIds: coArtistIds.length > 1 ? coArtistIds : undefined,
  };
}

const HOUR_MS = 60 * 60_000;

// Concurrent asks for the same radio or the same name share one Tidal request:
// a listening party's members and a double-fired prefetch ask at once.
const inFlight = new Map<string, Promise<unknown>>();
function shared<T>(key: string, load: () => Promise<T>): Promise<T> {
  let job = inFlight.get(key) as Promise<T> | undefined;
  if (!job) {
    job = load().finally(() => inFlight.delete(key));
    inFlight.set(key, job);
  }
  return job;
}

// A miss is kept for less time than a hit: catalogues add songs, and a miss is
// sometimes a transient empty search rather than a song the catalogue lacks.
function lookup<T>(hits: LruCache<T>, misses: LruCache<true>, key: string, load: () => Promise<T | null>) {
  const hit = hits.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  if (misses.get(key)) return Promise.resolve(null);
  return shared(key, async () => {
    const found = await load();
    if (found !== null) hits.set(key, found);
    else misses.set(key, true);
    return found;
  });
}

const nameKey = (artist: string, title: string, duration?: number) =>
  `${artist.toLowerCase()}|${title.toLowerCase()}|${duration ? Math.round(duration) : ""}`;

const resolved = new LruCache<ClientTrack>("tidalResolve", 5000, 6 * HOUR_MS, Date.now, false);
const unresolved = new LruCache<true>("tidalResolveMiss", 5000, 30 * 60_000, Date.now, false);

type SearchTracks = (query: string, limit: number) => Promise<{ items?: unknown[] }>;

const titleOf = (t: Pick<ClientTrack, "title" | "artist">) => trackKey(t).split("|")[0];

/** The Tidal track for a song known only by name (YouTube Music,
 * SoundCloud), or null when nothing by that artist matches closely. */
export function resolveTidalTrack(artist: string, title: string, duration?: number): Promise<ClientTrack | null> {
  return lookup(resolved, unresolved, `resolve:${nameKey(artist, title, duration)}`, () =>
    findTidalTrack(artist, title, duration),
  );
}

// The match search behind a YouTube Music id is cached for half an hour; a
// seed outlives that, and a miss there costs several Invidious searches.
const ytmIds = new LruCache<string>("radioYtmId", 5000, 6 * HOUR_MS, Date.now, false);
const noYtmId = new LruCache<true>("radioYtmIdMiss", 5000, 30 * 60_000, Date.now, false);

/** YouTube Music's radio for a seed, as player tracks. */
async function seedYtmRadio(seed: RadioSeed): Promise<Candidate[]> {
  const id =
    seed.source === "ytm"
      ? String(seed.id)
      : await lookup(ytmIds, noYtmId, `ytm:${nameKey(seed.artist, seed.title, seed.duration)}`, () =>
          ytmResolveVideoId(seed.artist, seed.title, seed.duration),
        );
  return id ? (await ytmRadio(id)).map(ytmClientTrack) : [];
}

/** resolveTidalTrack without the cache; `search` is the test seam. */
export async function findTidalTrack(
  artist: string,
  title: string,
  duration?: number,
  search: SearchTracks = tidalSearchTracks,
): Promise<ClientTrack | null> {
  const wanted = new Set(artistKeys(artist));
  if (!wanted.size) return null;
  const wantTitle = titleOf({ title, artist });
  const wantTags = alteredTags(title);
  const lead = primaryArtist(artist);
  const bare = title.replace(/\s*[([][^)\]]*[)\]]/g, "").trim() || title;
  const queries = [`${artist} ${title}`, `${lead} ${bare}`];
  for (const query of new Set(queries)) {
    const { items = [] } = await search(query, 10);
    const ranked = (items as TidalTrack[])
      .map((t) => {
        const track = toClientTrack(t);
        const got = titleOf(track);
        const titleOk = got === wantTitle || got.startsWith(`${wantTitle} `) || wantTitle.startsWith(`${got} `);
        const names = [t.artist, ...(t.artists ?? [])].flatMap((a) => (a?.name ? artistKeys(a.name) : []));
        const off = duration ? Math.abs(t.duration - duration) : 0;
        if (!titleOk || !names.some((k) => wanted.has(k)) || off > 20) return null;
        // Within 8 s every hit counts as the same length and Tidal's own order
        // decides, since it puts the original release (the one with the
        // fullest radio) above a compilation copy a second closer.
        const score = (got === wantTitle ? 0 : 100) + (sameTags(alteredTags(track.title), wantTags) ? 0 : 50) + (off > 8 ? off : 0);
        return { track, score };
      })
      .filter((x) => x !== null)
      .sort((a, b) => a.score - b.score);
    if (ranked[0]) return ranked[0].track;
  }
  return null;
}

const radioCache = new LruCache<Candidate[]>("tidalRadio", 1500, 6 * HOUR_MS, Date.now, false);
const similarArtistsCache = new LruCache<number[]>("tidalSimilarArtists", 1500, 6 * HOUR_MS, Date.now, false);

function radio(key: string, path: string, limit = 100): Promise<Candidate[]> {
  const hit = radioCache.get(key);
  if (hit) return Promise.resolve(hit);
  return shared(key, async () => {
    const { items = [] } = await tidalApi<{ items?: TidalTrack[] }>(path, { limit });
    const list = items.map(toCandidate);
    radioCache.set(key, list);
    return list;
  });
}

function similarArtistIds(id: number): Promise<number[]> {
  const key = `sim:${id}`;
  const hit = similarArtistsCache.get(key);
  if (hit) return Promise.resolve(hit);
  return shared(key, async () => {
    try {
      const { items = [] } = await tidalApi<{ items?: TidalArtist[] }>(`/v1/artists/${id}/similar`, { limit: 12 });
      const ids = items.map((a) => a.id).filter((x): x is number => typeof x === "number" && x > 0 && x !== id);
      similarArtistsCache.set(key, ids);
      return ids;
    } catch {
      similarArtistsCache.set(key, []);
      return [];
    }
  });
}

function trackRadio(id: number): Promise<Candidate[]> {
  const key = `track:${id}`;
  const hit = radioCache.get(key);
  if (hit) return Promise.resolve(hit);
  return shared(key, async () => {
    let items: TidalTrack[] = [];
    let primaryErr: unknown = null;
    try {
      items = (await tidalApi<{ items?: TidalTrack[] }>(`/v1/tracks/${id}/radio`, { limit: 100 })).items ?? [];
    } catch (err) {
      primaryErr = err;
    }
    if (!items.length) {
      try {
        items = await tidalRecommendations(id);
      } catch {
        if (primaryErr) throw primaryErr;
      }
    }
    const list = items.map(toCandidate);
    radioCache.set(key, list);
    return list;
  });
}
const artistRadio = (id: number) => radio(`artist:${id}`, `/v1/artists/${id}/radio`, 60);

/** How many of an artist's own songs an artist mix draws on. */
const OWN_SONGS = 20;

/** An artist's most played songs on Tidal, kept as long as a radio. */
export const artistTopTracks = (id: number) => radio(`top:${id}`, `/v1/artists/${id}/toptracks`, OWN_SONGS);

/** An artist's songs from YouTube Music's search, for one Tidal has little or
 * nothing of: only hits credited to them first, since a search for a name also
 * returns songs that only feature them and acts whose names contain theirs
 * ("Jiinzo's Graveyard" for Jiinzo). Kept by ytmSearch's own cache. */
export async function ytmArtistSongs(name: string, key = artistKey(name)): Promise<ClientTrack[]> {
  return (await ytmSearch(name, OWN_SONGS)).filter((t) => artistKey(primaryArtist(t.artist)) === key).map(ytmClientTrack);
}

// A radio list leads with the studio song; a live cut or a fan edit of it
// sounds wrong next to it unless that is what the listener was playing.
const ALTERED_RE = /\b(live|remix(?:ed)?|sped[\s-]?up|slowed|reverb|8d|nightcore|karaoke|instrumental|acoustic)\b/gi;

function alteredTags(title: string): Set<string> {
  const parts = [...title.matchAll(/[([]([^)\]]*)[)\]]/g)].map((m) => m[1]);
  const dash = /\s+-\s+(.*)$/.exec(title);
  if (dash) parts.push(dash[1]);
  const tags = parts.join(" ").match(ALTERED_RE) ?? [];
  return new Set(tags.map((t) => t.toLowerCase().replace(/[\s-]/g, "").replace(/^remixed$/, "remix")));
}

const sameTags = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((t) => b.has(t));

export interface RankList {
  tracks: Candidate[];
  weight: number;
}

// Reciprocal-rank fusion constant: rank 0 scores 1/10 and rank 99 about 1/109.
const RRF_K = 10;
// Personal taste affinity (-5..5) shifts scores up to ±0.08 so liked artists
// meaningfully bubble up and frequently skipped artists sink, without swamping
// strong multi-list consensus.
const FAVOR_MAX = 0.08;
// Popularity-tier matching keeps underground/niche radios inside their tier
// instead of blindly boosting mainstream pop over scene tracks.
const POPULARITY_MATCH_MAX = 0.025;
const POPULARITY_MISMATCH_MAX = 0.02;
const POPULARITY_FALLBACK_MAX = 0.015;
// Subtle tempo continuity bonus (handles half-time and double-time matches).
const BPM_MATCH_MAX = 0.015;
// Above any list position but the very top: an artist mix leads with its artist.
const FOCUS_BOOST = 0.05;

/** How much each score is shaken per draw (±amount/2): the same seeds gave the
 * same batch every time, so every mix drawn from one listener's taste came out
 * alike and autoplay replayed itself. Tests set it to 0. */
export const rankVariety = { amount: 0.2 };

function median(nums: number[]): number | undefined {
  if (!nums.length) return undefined;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Tempo distance accounting for half-time (0.5x) and double-time (2x). */
function bpmDistance(a: number, b: number): number {
  const ratio = a / b;
  return Math.min(Math.abs(ratio - 1), Math.abs(ratio * 2 - 1), Math.abs(ratio / 2 - 1));
}

/** Fuses radio lists into one batch of at most `opts.limit` songs. Pure. */
export function rankCandidates(lists: RankList[], opts: Omit<RadioRequest, "artistId">): ClientTrack[] {
  const exclude = new Set(opts.exclude);
  for (const s of opts.seeds) exclude.add(trackKey(s));
  // Tidal's radio often puts a cover of the seed second ("Dreams" by someone
  // else right after Fleetwood Mac's), so a seed's title is left out whoever
  // sings it.
  const seedTitles = new Set(opts.seeds.map(titleOf));
  const avoid = new Set(opts.avoidArtists.map(artistKey));
  const favor = new Map<string, number>();
  for (const f of opts.favorArtists) favor.set(artistKey(f.key), Math.max(-5, Math.min(5, f.weight)));
  const seedArtists = new Set(opts.seeds.flatMap((s) => artistKeys(s.artist)));
  const seedLeads = new Set(opts.seeds.map((s) => artistKey(primaryArtist(s.artist))));
  const seedTags = new Set(opts.seeds.flatMap((s) => [...alteredTags(s.title)]));
  const focus = opts.focusArtist ? artistKey(opts.focusArtist) : null;

  // Estimate the anchor seed's popularity tier and BPM from the seed row in the
  // primary list, falling back to the median of its top 10 tracks.
  const primaryTracks = lists[0]?.tracks ?? [];
  const primarySeed = opts.seeds[0];
  const anchorRow = primarySeed
    ? primaryTracks.find((t) => titleOf(t) === titleOf(primarySeed) && artistKeys(t.artist).some((k) => seedLeads.has(k)))
    : undefined;
  const topSample = primaryTracks.slice(0, 10);
  const targetPop =
    anchorRow?.popularity && anchorRow.popularity > 0
      ? anchorRow.popularity
      : median(topSample.map((t) => t.popularity).filter((p): p is number => typeof p === "number" && p > 0));
  const targetBpm =
    anchorRow?.bpm && anchorRow.bpm > 40
      ? anchorRow.bpm
      : median(topSample.map((t) => t.bpm).filter((b): b is number => typeof b === "number" && b > 40));

  const scored = new Map<string, { track: Candidate; score: number; lead: string }>();
  for (const { tracks, weight } of lists) {
    const seen = new Set<string>();
    tracks.forEach((t, rank) => {
      const key = trackKey(t);
      if (seen.has(key)) return;
      seen.add(key);
      const e = scored.get(key);
      if (e) {
        e.score += weight / (RRF_K + rank);
        // The same song from both sources: Tidal's copy has the album, ids and ISRC.
        if (t.source === "tidal" && e.track.source !== "tidal") e.track = t;
      } else scored.set(key, { track: t, score: weight / (RRF_K + rank), lead: artistKey(primaryArtist(t.artist)) });
    });
  }

  const ranked: { track: Candidate; score: number; lead: string }[] = [];
  // Discover's songs by artists the listener already plays: used only when
  // new artists can't fill the batch.
  const familiar: typeof ranked = [];
  for (const [key, e] of scored) {
    if (exclude.has(key) || seedTitles.has(key.split("|")[0])) continue;
    const keys = artistKeys(e.track.artist);
    if (keys.some((k) => avoid.has(k))) continue;
    if (opts.discover && keys.some((k) => seedArtists.has(k))) continue;
    if ([...alteredTags(e.track.title)].some((t) => !seedTags.has(t))) continue;
    const favorWeight = keys.map((k) => favor.get(k)).find((w) => w !== undefined) ?? 0;
    const bonus = (FAVOR_MAX * favorWeight) / 5;
    e.score += opts.discover ? -Math.abs(bonus) : bonus;
    if (typeof e.track.popularity === "number" && e.track.popularity > 0) {
      if (targetPop !== undefined) {
        const diff = Math.abs(e.track.popularity - targetPop);
        if (diff <= 25) e.score += POPULARITY_MATCH_MAX * (1 - diff / 25);
        else if (diff > 40) e.score -= POPULARITY_MISMATCH_MAX * Math.min(1, (diff - 40) / 40);
      } else {
        e.score += (e.track.popularity / 100) * POPULARITY_FALLBACK_MAX;
      }
    }
    if (targetBpm !== undefined && typeof e.track.bpm === "number" && e.track.bpm > 40) {
      const dist = bpmDistance(e.track.bpm, targetBpm);
      if (dist <= 0.18) e.score += BPM_MATCH_MAX * (1 - dist / 0.18);
    }
    if (focus && keys.includes(focus)) e.score += FOCUS_BOOST;
    e.score *= 1 - rankVariety.amount / 2 + rankVariety.amount * Math.random();
    const isFamiliarArtist = opts.discover && favorWeight > 0;
    (isFamiliarArtist ? familiar : ranked).push(e);
  }
  ranked.sort((a, b) => b.score - a.score);
  familiar.sort((a, b) => b.score - a.score);

  // Strict first; when that runs dry the spacing loosens, and only then the
  // per-artist caps, so a radio short on artists still fills the batch.
  const levels: { gap: number; capped: boolean }[] = [
    { gap: 3, capped: true },
    { gap: 1, capped: true },
    { gap: 1, capped: false },
    { gap: 0, capped: false },
  ];
  const picked: typeof ranked = [];
  const used = new Set<(typeof ranked)[number]>();
  const perArtist = new Map<string, number>();
  const focusCap = Math.ceil(opts.limit / 3);
  const cap = (lead: string) => (lead === focus ? focusCap : seedLeads.has(lead) ? 1 : 2);
  for (const pool of [ranked, familiar]) {
    for (let level = 0; picked.length < opts.limit && level < levels.length; ) {
      const { gap, capped } = levels[level];
      const recent = gap ? picked.slice(-gap).map((p) => p.lead) : [];
      const last = picked.at(-1)?.lead;
      const next = pool.find(
        (e) =>
          !used.has(e) &&
          // The mix's own artist may come every other song.
          !(e.lead === focus ? e.lead === last : recent.includes(e.lead)) &&
          (!capped || (perArtist.get(e.lead) ?? 0) < cap(e.lead)),
      );
      if (!next) {
        level++;
        continue;
      }
      used.add(next);
      picked.push(next);
      perArtist.set(next.lead, (perArtist.get(next.lead) ?? 0) + 1);
    }
  }
  return picked.map(({ track }) => {
    const t = { ...track };
    delete t.popularity;
    delete t.bpm;
    delete t.coArtistIds;
    return t;
  });
}

const isTidalId = (s: RadioSeed) => (!s.source || s.source === "tidal") && /^\d{1,12}$/.test(String(s.id));

// Every radio gets `allMs`. A YouTube Music radio is an Invidious mix, 5 to 7 s
// cold (2026-10-31), so the seed that decides the anchor gets until `anchorMs`
// for its own lists: without them a later seed's radio took the lead, which is
// how a digicore song's autoplay came back grunge. Autoplay asks ahead in the
// background, so the wait is not heard; `anchorMs` is the cap that keeps a hung
// instance from holding the request. An object so tests can shorten it.
export const recommendBudget = { allMs: 6000, anchorMs: 12_000 };

// The song autoplay continues from has three times the say of any other seed.
const ANCHOR_WEIGHT = 3;
// An artist mix's own-songs list, between a seed's radio and the anchor's.
// Measured 2026-10-31 on a 25-song Jiinzo mix seeded with one YouTube song,
// six draws each: at 1 its songs started at the 11th to 16th and reached 5 to
// 7, under the anchor radio's top ten; at 3 they took every other song from
// the first; at 2 they reached the third (9) starting around the 4th.
const OWN_WEIGHT = 2;
// Every other radio counts only when it shares this many lead artists with the
// anchor radio, among the top COHERENCE_DEPTH of each. Measured on YouTube
// Music's radios 2026-10-31: a digicore song and a grunge one share 0, two
// mangodxwns songs 9, Blinding Lights and Levitating 13, Blinding Lights and
// Anti-Hero 5; a song's own Tidal and YouTube Music radios 5 to 16 for six
// hits. Come As You Are was the exception: its YouTube Music radio came back
// as Dominic Fike, Nickelback and CoComelon, sharing 0 with its Tidal radio and
// 2 with Blinding Lights'. So three keeps out a seed from another scene (what
// queued Nirvana after mangodxwns) and a radio YouTube got wrong, and the
// anchor is a seed's Tidal radio when it has one.
const COHERENT_SHARED_ARTISTS = 3;
const COHERENCE_DEPTH = 50;
// Below this Tidal popularity (0-100) the anchor seed is a smaller artist's
// song, and where its YouTube Music mix and its Tidal radio disagree, the
// YouTube one leads: the owner's pick after hearing both for Jiinzo's Pretty
// Scars (29), whose YouTube mix runs to Deftones, Amira Elfeky and Pierce The
// Veil. Above it Tidal's radio stays the anchor, which is what keeps out a
// YouTube radio gone wrong (Come As You Are, 91). Measured 2026-11-01: smaller
// artists' songs 20 to 56, well-known ones 73 to 95.
const NICHE_POPULARITY = 60;

const leadOf = (t: Candidate) => artistKey(primaryArtist(t.artist));
const leadArtists = (tracks: Candidate[]) => new Set(tracks.slice(0, COHERENCE_DEPTH).map(leadOf));

// YouTube's mix of a small artist's song is nearly all that artist: 44 of 49
// for mangodxwns' SHOT//GUN! (2026-10-31), and the per-artist caps then have
// nothing else to pick, so autoplay played mangodxwns ten times running. When
// the anchor seed's YouTube list has fewer than MONO_MIX_ARTISTS lead artists in
// its top MONO_MIX_DEPTH, the mixes of up to HOPS of its songs by other artists
// join at HOP_WEIGHT. One hop only: a hop's own mix never starts another.
const MONO_MIX_DEPTH = 30;
const MONO_MIX_ARTISTS = 6;
const HOPS = 3;
const HOP_WEIGHT = 1;
const ARTIST_RADIO_WEIGHT = 1.2;
const PEER_ARTISTS = 4;
const PEER_WEIGHT = 0.75;
// Some songs' mixes fail every time (Young Light's PARASITE//DECAY: 6 asks of
// 6, 2026-10-31), and each request would spend its retries on them again, so
// one that failed is passed over for half an hour for the artist's next song.
const failedHops = new LruCache<true>("radioHopMiss", 2000, 30 * 60_000, Date.now, false);

/** The first song by each artist other than the one a radio is mostly made
 * of and the seed's, at most HOPS of them; none when the radio is varied. */
function hopSeeds(tracks: Candidate[], seedArtist: string, source: "ytm" | "tidal" = "ytm"): Candidate[] {
  const count = new Map<string, number>();
  for (const t of tracks.slice(0, MONO_MIX_DEPTH)) count.set(leadOf(t), (count.get(leadOf(t)) ?? 0) + 1);
  if (!count.size || count.size >= MONO_MIX_ARTISTS) return [];
  const most = [...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const skip = new Set([most, ...artistKeys(seedArtist)]);
  const picked: Candidate[] = [];
  for (const t of tracks) {
    if (picked.length === HOPS) break;
    if (t.source !== source || skip.has(leadOf(t)) || failedHops.get(String(t.id))) continue;
    skip.add(leadOf(t));
    picked.push(t);
  }
  return picked;
}

/** Collaborators credited alongside `anchorArtistId` in the anchor's tracks. */
function collaboratorIds(tracks: Candidate[], anchorArtistId: number): number[] {
  const counts = new Map<number, number>();
  for (const t of tracks) {
    const ids = t.coArtistIds;
    if (!ids || !ids.includes(anchorArtistId)) continue;
    for (const id of ids) {
      if (id !== anchorArtistId) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
}

/** Waits for the jobs, but never past the deadline. */
async function settleBy(jobs: Promise<unknown>[], deadline: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(jobs),
    new Promise((r) => (timer = setTimeout(r, Math.max(0, deadline - Date.now())))),
  ]);
  clearTimeout(timer);
}

/** Throws only when nothing came back and some call failed or ran out of
 * time; an honest "nothing matches" is an empty list. */
export async function recommend(req: RadioRequest): Promise<ClientTrack[]> {
  const start = Date.now();
  const deadline = start + recommendBudget.allMs;
  const anchorDeadline = start + recommendBudget.anchorMs;
  const found: (Candidate[] | undefined)[] = [];
  const running = new Map<number, Promise<void>>();
  let started = 0;
  let finished = 0;
  const run = (jobs: { slot: number; load: () => Promise<Candidate[] | null> }[], by: number) => {
    started += jobs.length;
    return settleBy(
      jobs.map(({ slot, load }) => {
        const job = load()
          .then((tracks) => {
            finished++;
            if (tracks?.length) found[slot] = tracks;
          })
          .finally(() => running.delete(slot));
        running.set(slot, job);
        return job;
      }),
      by,
    );
  };

  // Slot 2i is seed i's Tidal radio, 2i + 1 its YouTube Music radio, 2n the
  // artist's radio, 2n + 1 an artist mix's artist's own songs.
  const n = req.seeds.length;
  // The radios hold only the songs of the mix's artist they happen to carry,
  // so the artist could fall well short of the third they are allowed. Their
  // own songs come from Tidal by id (the request's, else a seed's by them), or
  // from YouTube Music for an artist Tidal lacks.
  const focus = req.focusArtist ? artistKey(req.focusArtist) : null;
  const focusSeed = focus ? req.seeds.find((s) => artistKey(primaryArtist(s.artist)) === focus) : undefined;
  const ownId = req.artistId ?? focusSeed?.artistId;
  // Seed artist radio runs in parallel with the track radios whenever we know
  // the anchor artist id: for smaller/niche artists, artist radio often carries
  // better scene depth than a single track's radio.
  const initialArtistId = req.artistId ?? (!req.discover ? req.seeds[0]?.artistId : undefined);
  const resolvedTidalSeeds: (ClientTrack | null)[] = [];
  await run(
    [
      ...req.seeds.flatMap((seed, i) => [
        {
          slot: 2 * i,
          load: async () => {
            let id: number | undefined;
            if (isTidalId(seed)) {
              id = Number(seed.id);
            } else {
              const foundTrack = await resolveTidalTrack(seed.artist, seed.title, seed.duration);
              resolvedTidalSeeds[i] = foundTrack;
              id = typeof foundTrack?.id === "number" ? foundTrack.id : undefined;
            }
            return typeof id === "number" ? trackRadio(id) : null;
          },
        },
        // Skip doomed Invidious calls when Invidious is disabled (default).
        ...(invidiousEnabled.value
          ? [{ slot: 2 * i + 1, load: () => seedYtmRadio(seed).catch(() => null) }]
          : []),
      ]),
      ...(initialArtistId ? [{ slot: 2 * n, load: () => artistRadio(initialArtistId).catch(() => null) }] : []),
      ...(focus
        ? [
            {
              slot: 2 * n + 1,
              load: () =>
                ownId
                  ? artistTopTracks(ownId)
                  : invidiousEnabled.value
                    ? ytmArtistSongs(focusSeed ? primaryArtist(focusSeed.artist) : req.focusArtist!, focus).catch(() => null)
                    : Promise.resolve(null),
            },
          ]
        : []),
    ],
    deadline,
  );
  // The seed that will anchor: the first whose lists are not all back empty.
  for (let i = 0; i < n && !req.discover && Date.now() < anchorDeadline; i++) {
    const slots = [2 * i, 2 * i + 1];
    if (!slots.some((s) => found[s])) await settleBy(slots.flatMap((s) => running.get(s) ?? []), anchorDeadline);
    if (slots.some((s) => found[s])) break;
  }

  const seedSlots = found.slice(0, 2 * n);
  const seedOf = (slot: number) => Math.floor(slot / 2);
  const lists: RankList[] = [];
  let anchor = -1;
  if (req.discover) {
    // A discover mix's seeds are the listener's favourite artists, picked to
    // differ, so every one keeps its say.
    seedSlots.forEach((tracks, slot) => {
      if (tracks) lists.push({ tracks, weight: seedOf(slot) === 0 ? 1.5 : 1 });
    });
  } else {
    // The first radio found leads: the first seed's Tidal radio, else its
    // YouTube Music one, else the next seed's.
    anchor = seedSlots.findIndex((l) => l?.length);
    if (anchor >= 0 && anchor % 2 === 0) {
      const tidalList = seedSlots[anchor]!;
      const ytmList = seedSlots[anchor + 1];
      const seedRow = tidalList.find((t) => titleOf(t) === titleOf(req.seeds[seedOf(anchor)]));
      const shared = ytmList?.length
        ? [...leadArtists(ytmList)].filter((k) => leadArtists(tidalList).has(k)).length
        : COHERENT_SHARED_ARTISTS;
      if (seedRow?.popularity !== undefined && seedRow.popularity < NICHE_POPULARITY && shared < COHERENT_SHARED_ARTISTS)
        anchor += 1;
    }
    const near = anchor < 0 ? new Set<string>() : leadArtists(seedSlots[anchor]!);
    seedSlots.forEach((tracks, slot) => {
      if (!tracks) return;
      if (slot !== anchor && [...leadArtists(tracks)].filter((k) => near.has(k)).length < COHERENT_SHARED_ARTISTS) return;
      lists.push({ tracks, weight: seedOf(slot) === seedOf(anchor) ? ANCHOR_WEIGHT : 1 });
    });

    // A hop comes out of the anchor seed's own YouTube list, so it skips the
    // coherence gate, but its mix still has to share an artist with that list.
    // One not back by the anchor's cap is left out.
    const ownYtm = anchor < 0 ? undefined : seedSlots[2 * seedOf(anchor) + 1];
    if (ownYtm && lists.some((l) => l.tracks === ownYtm)) {
      const ownArtists = leadArtists(ownYtm);
      const hops: Candidate[][] = [];
      await settleBy(
        hopSeeds(ownYtm, req.seeds[seedOf(anchor)].artist, "ytm").map((t) =>
          ytmRadio(String(t.id))
            .then((radio) => {
              const tracks = radio.map(ytmClientTrack);
              if (tracks.some((h) => ownArtists.has(leadOf(h)))) hops.push(tracks);
            })
            .catch(() => failedHops.set(String(t.id), true)),
        ),
        anchorDeadline,
      );
      for (const tracks of hops) lists.push({ tracks, weight: HOP_WEIGHT });
    }

    // Tidal 1-hop expansion when the anchor Tidal radio is dominated by one artist.
    const ownTidal = anchor >= 0 && anchor % 2 === 0 ? seedSlots[anchor] : undefined;
    if (ownTidal && Date.now() < anchorDeadline) {
      const tidalHops = hopSeeds(ownTidal, req.seeds[seedOf(anchor)].artist, "tidal");
      if (tidalHops.length) {
        const ownArtists = leadArtists(ownTidal);
        const hops: Candidate[][] = [];
        await settleBy(
          tidalHops.map((t) =>
            trackRadio(Number(t.id))
              .then((tracks) => {
                if (tracks.some((h) => ownArtists.has(leadOf(h)))) hops.push(tracks);
              })
              .catch(() => failedHops.set(String(t.id), true)),
          ),
          anchorDeadline,
        );
        for (const tracks of hops) lists.push({ tracks, weight: HOP_WEIGHT });
      }
    }
  }

  // Resolve the anchor's Tidal artist id (from request, seed, resolved seed, or
  // the anchor track's own row in its Tidal radio) for scene expansion.
  const anchorSeedIdx = anchor >= 0 ? seedOf(anchor) : 0;
  const anchorSeed = req.seeds[anchorSeedIdx];
  const anchorTidalList = anchor >= 0 && anchor % 2 === 0 ? seedSlots[anchor] : undefined;
  const anchorTrackRow =
    anchorTidalList && anchorSeed
      ? anchorTidalList.find((t) => titleOf(t) === titleOf(anchorSeed) && typeof t.artistId === "number")
      : undefined;
  const sceneArtistId =
    initialArtistId ??
    anchorSeed?.artistId ??
    resolvedTidalSeeds[anchorSeedIdx]?.artistId ??
    anchorTrackRow?.artistId ??
    req.seeds.find((s) => s.artistId)?.artistId;

  // Fallback artist radio if we didn't have the id before the first wave.
  if (!found[2 * n] && sceneArtistId && !initialArtistId && (!seedSlots.some(Boolean) || !req.discover)) {
    await run([{ slot: 2 * n, load: () => artistRadio(sceneArtistId).catch(() => null) }], anchorDeadline);
  }
  if (found[2 * n]?.length) {
    lists.push({ tracks: found[2 * n]!, weight: lists.length ? ARTIST_RADIO_WEIGHT : 1.5 });
  }

  // Tidal scene expansion: pull top tracks from the anchor artist's Tidal
  // similar artists and frequent collaborators. Gives niche scenes tight peers
  // even when single-track radio is thin or Invidious is disabled.
  if (sceneArtistId && !req.discover && Date.now() < anchorDeadline) {
    const collabIds = collaboratorIds(
      [...(anchorTidalList ?? []), ...(found[2 * n] ?? [])],
      sceneArtistId,
    );
    const simIds = await Promise.race([
      similarArtistIds(sceneArtistId),
      new Promise<number[]>((r) => setTimeout(() => r([]), Math.max(0, Math.min(1800, anchorDeadline - Date.now())))),
    ]);
    const peerIds = [...new Set([...collabIds.slice(0, 2), ...simIds])].filter((id) => id !== sceneArtistId).slice(0, PEER_ARTISTS);
    if (peerIds.length) {
      const peerLists: Candidate[][] = [];
      await settleBy(
        peerIds.map((id) =>
          artistTopTracks(id)
            .then((tracks) => {
              if (tracks.length) peerLists.push(tracks.slice(0, 10));
            })
            .catch(() => {}),
        ),
        anchorDeadline,
      );
      for (const tracks of peerLists) lists.push({ tracks, weight: PEER_WEIGHT });
    }
  }

  // Only beside a radio: alone they would be the whole batch, and the route's
  // fallback to the artist's radio would never run.
  if (found[2 * n + 1] && lists.length) lists.push({ tracks: found[2 * n + 1]!, weight: OWN_WEIGHT });

  if (!lists.length && finished < started) throw new Error("Radio unavailable");
  return rankCandidates(lists, req);
}

export const RADIO_MAX_SEEDS = 5;
export const RADIO_MAX_TEXT = 200;
// A SoundCloud song's id is its whole URL.
export const RADIO_MAX_ID = 512;
export const RADIO_MAX_EXCLUDE = 500;
export const RADIO_MAX_KEY = 300;
export const RADIO_MAX_AVOID = 100;
export const RADIO_MAX_FAVOR = 30;
export const RADIO_MAX_LIMIT = 25;

const isPositiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

function stringList(v: unknown, maxItems: number, maxLen: number): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > maxItems || !v.every((s) => isText(s, maxLen))) return null;
  return v;
}

/** The POST /api/music/radio body, or the 400 message for it. */
export function parseRadioRequest(body: unknown): RadioRequest | string {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const rawSeeds = b.seeds ?? [];
  if (!Array.isArray(rawSeeds) || rawSeeds.length > RADIO_MAX_SEEDS) return `At most ${RADIO_MAX_SEEDS} seeds`;
  const seeds: RadioSeed[] = [];
  for (const s of rawSeeds as Record<string, unknown>[]) {
    if (!s || typeof s !== "object") return "Invalid seed";
    const idOk =
      (typeof s.id === "number" && Number.isFinite(s.id)) ||
      (typeof s.id === "string" && s.id.length > 0 && s.id.length <= RADIO_MAX_ID);
    if (!idOk || !isText(s.title, RADIO_MAX_TEXT) || !isText(s.artist, RADIO_MAX_TEXT)) return "Invalid seed";
    if (s.artistId !== undefined && !isPositiveInt(s.artistId)) return "Invalid seed artistId";
    seeds.push({
      id: s.id as number | string,
      source: typeof s.source === "string" ? s.source.slice(0, 16) : undefined,
      title: s.title.trim(),
      artist: s.artist.trim(),
      artistId: s.artistId as number | undefined,
      duration: typeof s.duration === "number" && Number.isFinite(s.duration) && s.duration > 0 ? s.duration : undefined,
    });
  }
  if (b.artistId !== undefined && !isPositiveInt(b.artistId)) return "Invalid artistId";
  if (!seeds.length && b.artistId === undefined) return "A seed or an artistId is required";
  const exclude = stringList(b.exclude, RADIO_MAX_EXCLUDE, RADIO_MAX_KEY);
  if (!exclude) return `exclude: at most ${RADIO_MAX_EXCLUDE} keys of ${RADIO_MAX_KEY} chars`;
  const avoidArtists = stringList(b.avoidArtists, RADIO_MAX_AVOID, RADIO_MAX_TEXT);
  if (!avoidArtists) return `avoidArtists: at most ${RADIO_MAX_AVOID} names`;
  const rawFavor = b.favorArtists ?? [];
  if (!Array.isArray(rawFavor) || rawFavor.length > RADIO_MAX_FAVOR) return `favorArtists: at most ${RADIO_MAX_FAVOR}`;
  const favorArtists: RadioRequest["favorArtists"] = [];
  for (const f of rawFavor as Record<string, unknown>[]) {
    if (!f || !isText(f.key, RADIO_MAX_TEXT) || typeof f.weight !== "number" || !Number.isFinite(f.weight))
      return "Invalid favorArtists entry";
    favorArtists.push({ key: f.key, weight: Math.max(-5, Math.min(5, f.weight)) });
  }
  const limit = Math.floor(Number(b.limit ?? 10));
  return {
    seeds,
    artistId: b.artistId as number | undefined,
    exclude,
    avoidArtists,
    favorArtists,
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(RADIO_MAX_LIMIT, limit)) : 10,
    discover: b.discover === true,
    focusArtist: isText(b.focusArtist, RADIO_MAX_TEXT) ? b.focusArtist.trim() : undefined,
  };
}
