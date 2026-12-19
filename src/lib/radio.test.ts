import { expect, test } from "bun:test";
import type { MusicTrack } from "./music";
import {
  RADIO_BATCH,
  fetchRadio,
  nextRadioBatch,
  pickRadioTracks,
  radioSeeds,
  shuffled,
  type RadioFetchers,
} from "./radio";
import { getTaste } from "./taste";

const track = (id: number, title: string, artist: string, artistId?: number): MusicTrack => ({
  id,
  title,
  artist,
  artistId,
  artwork: "",
  duration: 200,
});

// A fixed "random" keeps the picks the same on every run.
const still = () => 0;

const catalog: Record<number, MusicTrack[]> = {
  1: [track(10, "Seed Song", "Seed", 1), track(11, "Seed Two", "Seed", 1), track(12, "Seed Three", "Seed", 1)],
  2: [track(20, "A1", "Alpha", 2), track(21, "A2", "Alpha", 2), track(22, "A3", "Alpha", 2)],
  3: [track(30, "B1", "Beta", 3), track(31, "B2", "Beta", 3)],
  4: [track(40, "C1", "Gamma", 4)],
};

const fetchers = (over: Partial<RadioFetchers> = {}): RadioFetchers => ({
  similarArtists: async (id) => (id === 1 ? [2, 3, 4] : []),
  topTracks: async (id) => catalog[id] ?? [],
  artistIdByName: async (name) => (name === "Seed" ? 1 : null),
  ...over,
});

test("picks unseen songs from similar artists, capped per artist and per batch", async () => {
  const queue = [track(10, "Seed Song", "Seed", 1)];
  const picked = await pickRadioTracks(queue, fetchers(), still);
  expect(picked.length).toBeGreaterThan(0);
  expect(picked.length).toBeLessThanOrEqual(RADIO_BATCH);
  expect(picked.some((t) => t.id === 10)).toBe(false);
  const perArtist = new Map<string, number>();
  for (const t of picked) perArtist.set(t.artist, (perArtist.get(t.artist) ?? 0) + 1);
  for (const n of perArtist.values()) expect(n).toBeLessThanOrEqual(2);
  expect([...perArtist.keys()].some((a) => a !== "Seed")).toBe(true);
});

test("the same song under another id is not picked again", async () => {
  const queue = [track(10, "Seed Song", "Seed", 1), track(999, "A1 (Remastered)", "Alpha")];
  const picked = await pickRadioTracks(queue, fetchers(), still);
  expect(picked.some((t) => t.title === "A1")).toBe(false);
});

test("a track with no artist id is looked up by name", async () => {
  const picked = await pickRadioTracks([track(5, "From YouTube", "Seed")], fetchers(), still);
  expect(picked.length).toBeGreaterThan(0);
});

test("nothing found, or failing fetches, gives an empty batch", async () => {
  expect(await pickRadioTracks([], fetchers(), still)).toEqual([]);
  expect(await pickRadioTracks([track(5, "x", "Nobody")], fetchers(), still)).toEqual([]);
  const broken = fetchers({
    similarArtists: () => Promise.reject(new Error("down")),
    topTracks: () => Promise.reject(new Error("down")),
  });
  expect(await pickRadioTracks([track(10, "Seed Song", "Seed", 1)], broken, still)).toEqual([]);
});

test("shuffle keeps every item", () => {
  expect(shuffled([1, 2, 3, 4], () => 0.5).sort()).toEqual([1, 2, 3, 4]);
});

// The server's radio and the request it is sent, with fetch and storage
// stubbed the way me.test.ts does it.
const g = globalThis as Record<string, unknown>;
const saved = ["fetch", "localStorage"].map((k) => [k, k in g, g[k]] as const);
const restore = () => {
  for (const [k, had, v] of saved) {
    if (had) g[k] = v;
    else delete g[k];
  }
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let store = new Map<string, string>();
const useStorage = () => {
  store = new Map();
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
};

test("fetchRadio sends the request cut to the route's caps and keeps only real tracks", async () => {
  useStorage();
  const sent: { url: string; body: Record<string, unknown[] | number> }[] = [];
  g.fetch = async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return json({ tracks: [track(1, "A", "B"), { bogus: true }] });
  };
  try {
    const out = await fetchRadio({
      seeds: Array.from({ length: 8 }, (_, i) => ({ ...track(i, `S${i}`, "X"), album: "not sent" })),
      exclude: Array.from({ length: 700 }, (_, i) => `k${i % 600}`),
      avoidArtists: Array.from({ length: 150 }, (_, i) => `a${i}`),
      favorArtists: Array.from({ length: 40 }, (_, i) => ({ key: `f${i}`, weight: 1 })),
      limit: 99,
    });
    expect(out).toEqual([track(1, "A", "B")]);
    expect(sent[0].url).toBe("/api/music/radio");
    const body = sent[0].body;
    expect(body.seeds).toHaveLength(5);
    expect((body.seeds as Record<string, unknown>[])[0].album).toBeUndefined();
    expect(body.exclude).toHaveLength(500);
    expect(body.avoidArtists).toHaveLength(100);
    expect(body.favorArtists).toHaveLength(30);
    expect(body.limit).toBe(25);
  } finally {
    restore();
  }
});

test("an older server (404), an error or a body that is not tracks is null", async () => {
  useStorage();
  const req = { seeds: [track(1, "A", "B")] };
  try {
    g.fetch = async () => json({ error: "Not found" }, 404);
    expect(await fetchRadio(req)).toBeNull();
    g.fetch = async () => json({ error: "Upstream" }, 502);
    expect(await fetchRadio(req)).toBeNull();
    g.fetch = async () => new Response("<html>", { status: 200 });
    expect(await fetchRadio(req)).toBeNull();
    g.fetch = async () => json({ nope: true });
    expect(await fetchRadio(req)).toBeNull();
    g.fetch = () => Promise.reject(new TypeError("offline"));
    expect(await fetchRadio(req)).toBeNull();
  } finally {
    restore();
  }
});

test("without the server's radio autoplay falls back, leaving out what the listener hid", async () => {
  useStorage();
  store.set("session_token", "tok");
  g.fetch = async (url: string) => {
    if (url === "/api/taste")
      return json({
        artists: [],
        hidden: { artists: [{ key: "beta", name: "Beta" }], tracks: [{ key: "a1|alpha", track: track(20, "A1", "Alpha") }] },
        recent: [],
        mixes: [],
        stats: { plays: 1, tracks: 1, liked: 0 },
      });
    return json({ error: "Not found" }, 404);
  };
  try {
    await getTaste(true);
    const queue = [track(10, "Seed Song", "Seed", 1)];
    const picked = await nextRadioBatch(queue, queue, 8, fetchers());
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.some((t) => t.artist === "Beta")).toBe(false);
    expect(picked.some((t) => t.title === "A1")).toBe(false);
  } finally {
    restore();
  }
});

test("the server's YouTube Music songs, whose ids are strings, are kept", async () => {
  useStorage();
  const ytm = { ...track(0, "OBSESS!ONS", "mangodxwns"), id: "Wt8Irgyasfc" as unknown as number, source: "ytm" };
  g.fetch = async () => json({ tracks: [ytm, { ...ytm, id: "" }] });
  try {
    const queue = [track(10, "Seed Song", "Seed", 1)];
    expect(await nextRadioBatch(queue, queue, 8, fetchers())).toEqual([ytm]);
  } finally {
    restore();
  }
});

test("the server's radio is used when it answers", async () => {
  useStorage();
  g.fetch = async () => json({ tracks: [track(77, "From Server", "Someone")] });
  try {
    const queue = [track(10, "Seed Song", "Seed", 1)];
    expect(await nextRadioBatch(queue, queue, 8, fetchers())).toEqual([track(77, "From Server", "Someone")]);
  } finally {
    restore();
  }
});

test("seeds are the song the batch follows, the song playing, then earlier ones not skipped", () => {
  const q = [track(1, "One", "A"), track(2, "Two", "B"), track(3, "Three", "C"), track(4, "Four", "D"), track(5, "Five", "E")];
  expect(radioSeeds(q, 3, new Set(["three|c"])).map((t) => t.id)).toEqual([5, 4, 2]);
  expect(radioSeeds(q, 0, new Set()).map((t) => t.id)).toEqual([5, 1]);
  // Playing the last song: it is the one seed for both places, not two.
  expect(radioSeeds(q, 4, new Set(["three|c"])).map((t) => t.id)).toEqual([5, 4, 2]);
  expect(radioSeeds([], 0, new Set())).toEqual([]);
});

test("once autoplay tracks fill the tail, seeds anchor on the listener's chosen song instead of drifting", () => {
  const auto = (id: number, title: string, artist: string): MusicTrack => ({ ...track(id, title, artist), auto: true });
  const q = [
    track(1, "Chosen", "ericdoa"),
    auto(2, "Good Auto", "glaive"),
    auto(3, "Skipped Auto", "Wrong"),
    auto(4, "Tail Auto", "Drift"),
  ];
  expect(radioSeeds(q, 2, new Set(["skipped auto|wrong"])).map((t) => t.id)).toEqual([1, 2]);
  expect(radioSeeds(q, 1, new Set()).map((t) => t.id)).toEqual([1, 2]);
});
