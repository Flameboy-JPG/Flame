import { expect, test } from "bun:test";
import type { MusicTrack } from "./music";
import { planSegment, segmentTracks, templateLine, type DjLibrary, type DjSegment, type DjSession } from "./djPlan";
import { trackKey, type TasteMix, type TasteSummary } from "./taste";

const track = (id: number, artist = `Artist ${id % 4}`, artistId?: number): MusicTrack => ({
  id,
  title: `Song ${id}`,
  artist,
  artistId,
  artwork: "",
  duration: 200,
});
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => track(from + i));

// A fixed "random" keeps the picks the same on every run.
const still = () => 0;

const mix = (kind: TasteMix["kind"], over: Partial<TasteMix> = {}): TasteMix => ({
  key: kind,
  kind,
  title: kind,
  subtitle: "",
  covers: [],
  seeds: [],
  ...over,
});

const taste = (mixes: TasteMix[], over: Partial<TasteSummary> = {}): TasteSummary => ({
  artists: [{ key: "star", name: "Star", artistId: 9, affinity: 5, plays: 40 }],
  hidden: { artists: [], tracks: [] },
  recent: [],
  mixes,
  stats: { plays: 40, tracks: 20, liked: 5 },
  ...over,
});

const full = taste([
  mix("repeat", { tracks: range(100, 12) }),
  mix("discover", { seeds: range(200, 5), discover: true }),
  mix("throwback", { tracks: range(300, 12) }),
  mix("artist", { key: "artist:star", seeds: [track(400, "Star", 9)], artistId: 9 }),
]);

const lib = (t: TasteSummary | null, favs: MusicTrack[] = [], recent: MusicTrack[] = []): DjLibrary => ({
  taste: t,
  favs,
  recent,
});

/** Plays `n` sets the way the player does: each one moves the session on. */
function run(l: DjLibrary, n: number) {
  const played = new Set<string>();
  const spotlit = new Set<string>();
  const session: DjSession = { step: 0, last: null, played, spotlit };
  const out: DjSegment[] = [];
  for (let i = 0; i < n; i++) {
    const seg = planSegment(l, session, still);
    if (!seg) break;
    out.push(seg);
    session.step = seg.step + 1;
    session.last = seg.kind;
    if ("tracks" in seg.source) for (const t of seg.source.tracks) played.add(trackKey(t));
    if (seg.artist) spotlit.add(seg.artist.toLowerCase());
  }
  return out;
}

test("sets come round as rotation, discover, throwback, spotlight, discover", () => {
  expect(run(lib(full), 6).map((s) => s.kind)).toEqual([
    "rotation",
    "discover",
    "throwback",
    "spotlight",
    "discover",
    "rotation",
  ]);
});

test("a set is three to five songs, and a list set plays them as they are", () => {
  const [rotation, discover] = run(lib(full), 2);
  expect(rotation.count).toBeGreaterThanOrEqual(3);
  expect(rotation.count).toBeLessThanOrEqual(5);
  expect("tracks" in rotation.source && rotation.source.tracks.length).toBe(rotation.count);
  expect("radio" in discover.source && discover.source.radio.discover).toBe(true);
});

test("kinds with nothing to play are skipped", () => {
  const thin = taste([mix("repeat", { tracks: range(100, 12) }), mix("discover", { seeds: range(200, 3) })], {
    artists: [],
  });
  expect(run(lib(thin), 4).map((s) => s.kind)).toEqual(["rotation", "discover", "rotation", "discover"]);
});

test("no song comes round twice in a session, and a used-up rotation drops out", () => {
  const sets = run(lib(taste([mix("repeat", { tracks: range(100, 7) }), mix("throwback", { tracks: range(300, 7) })])), 12);
  const songs = sets.flatMap((s) => ("tracks" in s.source ? s.source.tracks.map(trackKey) : []));
  expect(new Set(songs).size).toBe(songs.length);
  expect(sets.length).toBeGreaterThan(2);
});

test("the spotlight moves on to an artist not spotlit yet", () => {
  const two = taste(
    [
      mix("artist", { key: "artist:star", seeds: [track(400, "Star", 9)], artistId: 9 }),
      mix("artist", { key: "artist:moon", seeds: [track(500, "Moon", 8)], artistId: 8 }),
    ],
    {
      artists: [
        { key: "star", name: "Star", artistId: 9, affinity: 5, plays: 40 },
        { key: "moon", name: "Moon", artistId: 8, affinity: 3, plays: 20 },
      ],
    },
  );
  const spots = run(lib(two), 2);
  expect(spots.map((s) => s.artist)).toEqual(["Star", "Moon"]);
  expect("radio" in spots[0].source && spots[0].source.radio.artistId).toBe(9);
});

test("a listener the server knows nothing about gets sets from this browser's likes", () => {
  const favs = range(1, 6).map((t) => ({ ...t, artistId: 7 }));
  const sets = run(lib(null, favs), 3);
  expect(sets[0].kind).toBe("rotation");
  expect(sets.map((s) => s.kind)).toContain("discover");
  expect(sets.map((s) => s.kind)).toContain("spotlight");
});

test("nothing at all to go on is no set", () => {
  expect(planSegment(lib(null), { step: 0, last: null, played: new Set(), spotlit: new Set() }, still)).toBeNull();
  expect(planSegment(lib(taste([], { artists: [] })), { step: 0, last: null, played: new Set(), spotlit: new Set() })).toBeNull();
});

test("hidden songs and artists never make a set", () => {
  const t = taste([mix("repeat", { tracks: [track(1, "Gone"), track(2, "Kept"), track(3, "Kept"), track(4, "Kept")] })], {
    artists: [],
    hidden: { artists: [{ key: "gone", name: "Gone" }], tracks: [{ key: trackKey(track(2, "Kept")), track: track(2, "Kept") }] },
  });
  const [seg] = run(lib(t), 1);
  expect("tracks" in seg.source && seg.source.tracks.map((x) => x.id).sort()).toEqual([3, 4]);
});

test("a radio set's songs skip what was played, repeat nothing and stop at the count", () => {
  const played = new Set([trackKey(track(1))]);
  const fetched = [track(1), track(2), track(2), track(3), track(4), track(5)];
  const picked = segmentTracks(fetched, 3, played, still);
  expect(picked).toHaveLength(3);
  expect(picked.some((t) => t.id === 1)).toBe(false);
  expect(new Set(picked.map((t) => t.id)).size).toBe(3);
});

test("template lines greet once, by the hour, and read the song's plain name", () => {
  const songs = [{ title: "Blinding Lights (Remastered 2020)", artist: "The Weeknd, Rosalía" }];
  const first = templateLine({ kind: "rotation" }, songs, true, 8);
  expect(first).toStartWith("Good morning, I'm your DJ.");
  expect(first).toContain("Blinding Lights by The Weeknd");
  expect(first).not.toContain("Remastered");
  expect(templateLine({ kind: "discover" }, songs, false, 20)).not.toContain("Good");
  expect(templateLine({ kind: "rotation" }, songs, true, 2)).toStartWith("Hey, night owl");
  expect(templateLine({ kind: "spotlight", artist: "Star" }, songs, false, 15)).toContain("Star");
  for (const kind of ["rotation", "discover", "throwback", "spotlight"] as const)
    expect(templateLine({ kind }, songs, true, 23).length).toBeLessThanOrEqual(220);
});
