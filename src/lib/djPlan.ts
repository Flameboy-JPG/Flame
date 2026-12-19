// What the DJ plays next, worked out from the listener's taste with no network
// and no randomness it is not handed, so it can be tested. The player (App.tsx)
// fetches a radio segment's songs and asks the model for the line.

import type { MusicTrack } from "./music";
import { shuffled, type RadioRequest } from "./radio";
import { artistKey, artistKeys, primaryArtist, trackKey, type TasteSummary } from "./taste";

export type DjKind = "rotation" | "discover" | "throwback" | "spotlight";

/** The order sets come round in. Discover twice, so every other set is
 * something new. */
export const DJ_CYCLE: readonly DjKind[] = ["rotation", "discover", "throwback", "spotlight", "discover"];

const MIN_SONGS = 3;
const MAX_SONGS = 5;
/** A list set (rotation, throwback) shorter than this is skipped rather than
 * played as one song between two intros. */
const MIN_LIST = 2;
/** Radio sets ask for more than they play, so songs already played this
 * session can be dropped and still leave enough. */
const RADIO_ASK = 12;

export interface DjSegment {
  kind: DjKind;
  /** The spotlit artist. */
  artist?: string;
  /** The set's name, for a caption while its line is written. */
  title: string;
  /** How many songs it plays. */
  count: number;
  /** Songs to play as they are, or a radio to fetch them from. */
  source: { tracks: MusicTrack[] } | { radio: RadioRequest };
  /** Its place in DJ_CYCLE; the next plan starts after it. */
  step: number;
}

export interface DjSession {
  /** Where in DJ_CYCLE the next plan starts. */
  step: number;
  last: DjKind | null;
  /** trackKeys played or queued this session: none comes round twice. */
  played: ReadonlySet<string>;
  /** artistKeys already spotlit. */
  spotlit: ReadonlySet<string>;
}

export interface DjLibrary {
  /** null for a listener the server knows nothing about (yet). */
  taste: TasteSummary | null;
  /** This browser's likes and recents, for the first sets of a new listener. */
  favs: MusicTrack[];
  recent: MusicTrack[];
}

interface Spotlight {
  key: string;
  name: string;
  artistId?: number;
  seeds: MusicTrack[];
}

function unique(tracks: MusicTrack[]): MusicTrack[] {
  const seen = new Set<string>();
  return tracks.filter((t) => {
    const k = trackKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Artists in the local library that have a catalog id, most played first. */
function localArtists(tracks: MusicTrack[]): Spotlight[] {
  const by = new Map<string, Spotlight & { n: number }>();
  for (const t of tracks) {
    if (!t.artistId) continue;
    const name = primaryArtist(t.artist);
    const key = artistKey(name);
    const hit = by.get(key) ?? { key, name, artistId: t.artistId, seeds: [], n: 0 };
    hit.n++;
    if (hit.seeds.length < 3) hit.seeds.push(t);
    by.set(key, hit);
  }
  return [...by.values()].sort((a, b) => b.n - a.n);
}

function build(
  kind: DjKind,
  lib: DjLibrary,
  session: DjSession,
  random: () => number,
): Omit<DjSegment, "step"> | null {
  const { taste } = lib;
  const count = MIN_SONGS + Math.floor(random() * (MAX_SONGS - MIN_SONGS + 1));
  const mix = (k: string) => taste?.mixes.find((m) => m.kind === k);
  const local = unique([...lib.recent, ...lib.favs]);
  const hiddenTracks = new Set(taste?.hidden.tracks.map((h) => h.key));
  const hiddenArtists = new Set(taste?.hidden.artists.map((a) => a.key));
  const allowed = (t: MusicTrack) =>
    !session.played.has(trackKey(t)) &&
    !hiddenTracks.has(trackKey(t)) &&
    !artistKeys(t.artist).some((k) => hiddenArtists.has(k));
  const list = (pool: MusicTrack[], title: string) => {
    const tracks = shuffled(unique(pool).filter(allowed), random).slice(0, count);
    return tracks.length >= MIN_LIST ? { kind, title, count: tracks.length, source: { tracks } } : null;
  };
  const radio = (req: RadioRequest): RadioRequest => ({
    ...req,
    limit: RADIO_ASK,
    exclude: [...hiddenTracks, ...session.played, ...(taste?.recent ?? [])],
    avoidArtists: [...hiddenArtists],
  });

  switch (kind) {
    case "rotation":
      return list(mix("repeat")?.tracks ?? local, "Your rotation");
    case "throwback":
      return list(mix("throwback")?.tracks ?? [], "Throwback");
    case "discover": {
      const pool = mix("discover")?.seeds ?? mix("repeat")?.tracks ?? local;
      const seeds = shuffled(pool, random).slice(0, 5);
      if (seeds.length === 0) return null;
      return { kind, title: "Something new", count, source: { radio: radio({ seeds, discover: true }) } };
    }
    case "spotlight": {
      const fromMixes: Spotlight[] = (taste?.mixes ?? [])
        .filter((m) => m.kind === "artist")
        .map((m) => {
          const key = m.key.replace(/^artist:/, "");
          const name =
            taste?.artists.find((a) => a.key === key)?.name ?? (m.seeds[0] ? primaryArtist(m.seeds[0].artist) : m.title);
          return { key, name, artistId: m.artistId, seeds: m.seeds };
        });
      const fromTaste: Spotlight[] = (taste?.artists ?? [])
        .filter((a) => a.artistId != null)
        .map((a) => ({ key: a.key, name: a.name, artistId: a.artistId ?? undefined, seeds: [] }));
      const pick = [...fromMixes, ...fromTaste, ...localArtists(local)].find(
        (c) => !session.spotlit.has(c.key) && !hiddenArtists.has(c.key) && (c.artistId || c.seeds.length > 0),
      );
      if (!pick) return null;
      return {
        kind,
        artist: pick.name,
        title: `Spotlight: ${pick.name}`,
        count,
        source: { radio: radio({ seeds: pick.seeds.slice(0, 5), artistId: pick.artistId }) },
      };
    }
  }
}

/** The next set, or null when there is nothing at all to build one from. The
 * cycle is followed from `session.step`, skipping kinds with no data, and the
 * kind just played comes again only when nothing else can. */
export function planSegment(lib: DjLibrary, session: DjSession, random = Math.random): DjSegment | null {
  for (const allowRepeat of [false, true]) {
    for (let i = 0; i < DJ_CYCLE.length; i++) {
      const step = (session.step + i) % DJ_CYCLE.length;
      const kind = DJ_CYCLE[step];
      if (!allowRepeat && kind === session.last) continue;
      const seg = build(kind, lib, session, random);
      if (seg) return { ...seg, step };
    }
  }
  return null;
}

/** A radio set's songs: nothing played this session, nothing twice, shuffled,
 * cut to the set's length. */
export function segmentTracks(
  fetched: MusicTrack[],
  count: number,
  played: ReadonlySet<string>,
  random = Math.random,
): MusicTrack[] {
  return shuffled(
    unique(fetched).filter((t) => !played.has(trackKey(t))),
    random,
  ).slice(0, count);
}

/** "Song (Remastered 2011)" is read out as "Song". */
function spoken(title: string): string {
  return (
    title
      .replace(/\s*[([][^)\]]*[)\]]/g, "")
      .replace(/\s+-\s+.*$/, "")
      .trim() || title
  );
}

function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  if (hour >= 18 && hour < 23) return "Good evening";
  return "Hey, night owl";
}

/** The line read when the model can't write one (rate limited, down, an
 * older server), so the DJ never goes quiet. */
export function templateLine(
  segment: Pick<DjSegment, "kind" | "artist">,
  tracks: Pick<MusicTrack, "title" | "artist">[],
  first: boolean,
  hour: number,
): string {
  const t = tracks[0];
  const song = t ? `${spoken(t.title)} by ${primaryArtist(t.artist)}` : "this one";
  const open = first ? `${greeting(hour)}, I'm your DJ. ` : "";
  switch (segment.kind) {
    case "rotation":
      return `${open}${first ? "Starting with" : "Back to"} your favourites: here's ${song}.`;
    case "discover":
      return `${open}Something new for you now, starting with ${song}.`;
    case "throwback":
      return `${open}Taking it back a little. Remember ${song}?`;
    case "spotlight": {
      const artist = segment.artist ?? (t ? primaryArtist(t.artist) : "an artist you love");
      return `${open}A spotlight on ${artist}${t ? `, starting with ${spoken(t.title)}` : ""}.`;
    }
  }
}
