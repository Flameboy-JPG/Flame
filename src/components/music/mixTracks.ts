import type { Track } from "../../lib/music";
import { fetchMixTracks } from "../../lib/radio";
import { artistKey, trackKey, type TasteMix } from "../../lib/taste";

// A radio mix is a new draw on every request, so the list is kept for the
// visit by mix key: the mix page shows the songs its Play plays, and the
// card's play button plays that same list afterwards. Module maps and no
// React state, as nothing redraws from them. In-flight requests are shared,
// so StrictMode's second effect run does not draw a second list.
const lists = new Map<string, Track[]>();
const pending = new Map<string, Promise<Track[]>>();

/** The list a mix already has this visit: its own (On Repeat, Throwback) or
 * the radio draw kept from an earlier load. */
export const peekMixTracks = (mix: TasteMix): Track[] | undefined => mix.tracks ?? lists.get(mix.key);

/** A mix's songs, fetched once per visit. `fresh` asks the radio for a new
 * list; an empty or failed one never replaces the kept list. `draw` is the
 * test seam: a mock.module of lib/radio would leak into every later test file
 * in the same bun process. */
export function loadMixTracks(
  mix: TasteMix,
  fresh = false,
  draw: (mix: TasteMix, exclude: string[]) => Promise<Track[]> = fetchMixTracks,
): Promise<Track[]> {
  const have = fresh ? undefined : peekMixTracks(mix);
  if (have) return Promise.resolve(have);
  const running = pending.get(mix.key);
  if (running) return running;
  // What the other mixes already hold this visit stays out of this one.
  const others = [...lists].flatMap(([key, tracks]) => (key === mix.key ? [] : tracks.map(trackKey)));
  const p = draw(mix, others)
    .then((tracks) => {
      if (tracks.length > 0) lists.set(mix.key, tracks);
      return tracks;
    })
    .finally(() => pending.delete(mix.key));
  pending.set(mix.key, p);
  return p;
}

/** A mix for one artist the listener picked, in the shape of the Made for you
 * artist mixes. The key is theirs too (`artist:<artistKey>`), so a list drawn
 * for either is the one the other shows this visit, and the radio centres on
 * that artist through the key. */
export function artistMix({
  name,
  artistId,
  seeds,
  cover,
}: {
  name: string;
  artistId?: number;
  seeds: Track[];
  cover?: string;
}): TasteMix {
  const covers = [...new Set([cover, ...seeds.map((t) => t.artwork)].filter((c): c is string => !!c))].slice(0, 4);
  return {
    key: `artist:${artistKey(name)}`,
    kind: "artist",
    title: `${name} Mix`,
    subtitle: `${name} and artists like them`,
    covers,
    seeds: seeds.slice(0, 5),
    artistId,
  };
}
