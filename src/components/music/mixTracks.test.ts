import { expect, test } from "bun:test";
import type { Track } from "../../lib/music";
import type { TasteMix } from "../../lib/taste";
import { trackKey } from "../../lib/taste";
import { artistMix, loadMixTracks as load, peekMixTracks } from "./mixTracks";

let draws = 0;
let empty = false;
let lastExclude: string[] = [];
const draw = async (_mix: TasteMix, exclude: string[]): Promise<Track[]> => {
  lastExclude = exclude;
  return empty ? [] : [{ id: ++draws, title: `Song ${draws}`, artist: "Artist", artwork: "", duration: 0 }];
};
const loadMixTracks = (mix: TasteMix, fresh = false) => load(mix, fresh, draw);

const mix = { key: "artist:x", kind: "artist", title: "X", subtitle: "", covers: [], seeds: [] } as TasteMix;

test("a radio mix is drawn once per visit, shared while in flight, and replaced only by a fresh non-empty draw", async () => {
  const [a, b] = await Promise.all([loadMixTracks(mix), loadMixTracks(mix)]);
  expect(a).toBe(b);
  expect(draws).toBe(1);
  expect(await loadMixTracks(mix)).toBe(a);

  const c = await loadMixTracks(mix, true);
  expect(c).not.toBe(a);
  expect(peekMixTracks(mix)).toBe(c);

  empty = true;
  expect(await loadMixTracks(mix, true)).toEqual([]);
  expect(peekMixTracks(mix)).toBe(c);
});

test("a mix with its own songs is never fetched", async () => {
  const own = { ...mix, key: "repeat", tracks: [{ id: 9, title: "Mine", artist: "Me" }] } as TasteMix;
  const before = draws;
  expect(await loadMixTracks(own)).toBe(own.tracks!);
  expect(draws).toBe(before);
});

test("a mix leaves out the songs another mix already drew this visit", async () => {
  empty = false;
  const a = { key: "artist:a", kind: "artist", title: "A", subtitle: "", covers: [], seeds: [] } as TasteMix;
  const b = { ...a, key: "discover", kind: "discover" } as TasteMix;
  const drawnA = await loadMixTracks(a);
  await loadMixTracks(b);
  expect(lastExclude).toEqual(expect.arrayContaining(drawnA.map(trackKey)));
});

test("an artist mix shares the key of the Made for you one and keeps covers and seeds to their limits", () => {
  const song = (n: number): Track => ({ id: n, title: `S${n}`, artist: "Clairo", artwork: n === 2 ? "" : `a${n % 3}`, duration: 0 });
  const seeds = [1, 2, 3, 4, 5, 6].map(song);
  const m = artistMix({ name: "Clairo", artistId: 7, seeds, cover: "pic" });
  expect(m).toMatchObject({ key: "artist:clairo", kind: "artist", title: "Clairo Mix", artistId: 7 });
  expect(m.covers).toEqual(["pic", "a1", "a0", "a2"]);
  expect(m.seeds).toHaveLength(5);
  expect(artistMix({ name: "Clairo", seeds: [song(2)] }).covers).toEqual([]);
});
