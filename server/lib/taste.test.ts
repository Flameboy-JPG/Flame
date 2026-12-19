import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { musicTasteArtists, musicTasteTracks, users } from "../data/schema";
import { runMigrations } from "../db/migrate";
import { tasteRoutes } from "../routes/taste";
import { createAccessToken } from "./auth";
import {
  affinityWeight,
  applyArtistListen,
  applyListen,
  artistKey,
  artistKeys,
  buildMixes,
  cleanEvent,
  cleanTrack,
  clearTaste,
  KEEP_ARTISTS,
  KEEP_TRACKS,
  pruneUser,
  summarize,
  trackKey,
  type ArtistRow,
  type ListenEvent,
  type TasteSummary,
  type TrackRow,
} from "./taste";
import type { ClientTrack } from "./tidal";
import { invalidateUser } from "./userCache";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const song = (title: string, artist: string, extra: Partial<ClientTrack> = {}): ClientTrack => ({
  id: `${title}-${artist}`,
  title,
  artist,
  artwork: `art/${title}`,
  duration: 200,
  ...extra,
});
const row = (t: ClientTrack, o: Partial<TrackRow> = {}): TrackRow => ({
  userId: "u",
  trackKey: trackKey(t),
  trackJson: JSON.stringify(t),
  plays: 3,
  skips: 0,
  completions: 3,
  listenS: 600,
  completionEma: 1,
  feedback: 0,
  lastPlayedAt: ago(1),
  updatedAt: ago(1),
  ...o,
});
const fan = (name: string, o: Partial<ArtistRow> = {}): ArtistRow => ({
  userId: "u",
  artistKey: artistKey(name),
  name,
  artistId: null,
  affinity: 2,
  plays: 5,
  skips: 0,
  feedback: 0,
  updatedAt: ago(1),
  ...o,
});
const listen = (listenedS: number, durationS: number, ended = false, at = NOW): ListenEvent => ({
  track: song("A", "B"),
  listenedS,
  durationS,
  ended,
  auto: false,
  at,
});
const zero = { plays: 0, skips: 0, completions: 0, listenS: 0, completionEma: 0, lastPlayedAt: null as string | null };

// The client copy in src/lib/taste.ts asserts the same outputs.
test("song and artist keys", () => {
  expect(trackKey({ title: "Blinding Lights", artist: "The Weeknd" })).toBe("blinding lights|the weeknd");
  expect(trackKey({ title: "Blinding Lights (Remastered 2020)", artist: "The Weeknd, Rosalía" })).toBe(
    "blinding lights|the weeknd",
  );
  expect(trackKey({ title: "Song - Remastered 2011", artist: "Artist" })).toBe("song|artist");
  expect(trackKey({ title: "Sóng [Live]", artist: "Beyoncé" })).toBe("song|beyonce");
  expect(trackKey({ title: "EARFQUAKE", artist: "Tyler, The Creator" })).toBe("earfquake|tyler the creator");
  expect(trackKey({ title: "Rich Flex", artist: "Drake & 21 Savage" })).toBe("rich flex|drake");
  expect(artistKeys("Drake, 21 Savage")).toEqual(["drake 21 savage", "drake", "21 savage"]);
  expect(artistKeys("Tyler, The Creator")).toEqual(["tyler the creator"]);
});

test("a listen: first completion is the average, then it moves 20% at a time", () => {
  const first = applyListen(zero, listen(100, 200));
  expect(first).toMatchObject({ plays: 1, skips: 0, completions: 0, listenS: 100, completionEma: 0.5 });
  expect(first.lastPlayedAt).toBe(new Date(NOW).toISOString());
  const second = applyListen(first, listen(200, 200, true));
  expect(second).toMatchObject({ plays: 2, completions: 1, listenS: 300 });
  expect(second.completionEma).toBeCloseTo(0.5 * 0.8 + 1 * 0.2);
  // An older event flushed late does not move recency backwards.
  expect(applyListen(second, listen(200, 200, true, NOW - 60_000)).lastPlayedAt).toBe(second.lastPlayedAt);
});

test("a skip is under 30 s, or under half a short song, and not ended", () => {
  expect(applyListen(zero, listen(29, 200))).toMatchObject({ plays: 0, skips: 1 });
  expect(applyListen(zero, listen(30, 200))).toMatchObject({ plays: 1, skips: 0 });
  expect(applyListen(zero, listen(7, 15))).toMatchObject({ skips: 1 });
  expect(applyListen(zero, listen(8, 15))).toMatchObject({ plays: 1, skips: 0 });
  expect(applyListen(zero, listen(5, 200, true))).toMatchObject({ plays: 1, skips: 0 });
  expect(applyListen(zero, listen(180, 200)).completions).toBe(1);
  expect(applyListen(zero, listen(170, 200)).completions).toBe(0);
});

test("artist affinity decays by 10% and adds the listen's weight", () => {
  expect(affinityWeight({ completion: 1, skip: true })).toBe(-0.5);
  expect(affinityWeight({ completion: 0.81, skip: false })).toBe(1);
  expect(affinityWeight({ completion: 0.6, skip: false })).toBe(0.5);
  expect(affinityWeight({ completion: 0.4, skip: false })).toBe(0.2);
  expect(affinityWeight({ completion: 0.3, skip: false })).toBe(-0.2);
  const a = applyArtistListen({ affinity: 2, plays: 1, skips: 0 }, listen(200, 200, true));
  expect(a.affinity).toBeCloseTo(2.8);
  expect(a.plays).toBe(2);
  expect(applyArtistListen({ affinity: 2, plays: 1, skips: 0 }, listen(5, 200))).toMatchObject({ plays: 1, skips: 1 });
});

test("input is cut down to the stored fields and clamped", () => {
  expect(cleanTrack({ id: 1, title: " T ", artist: "A", artwork: "x", duration: 99999, auto: true, isDash: true })).toEqual({
    id: 1,
    source: undefined,
    title: "T",
    artist: "A",
    artistId: undefined,
    album: undefined,
    albumId: undefined,
    artwork: "x",
    duration: 7200,
    isrc: undefined,
  });
  expect(cleanTrack({ id: 1, title: "", artist: "A" })).toBeNull();
  expect(cleanTrack({ id: "x".repeat(513), title: "T", artist: "A" })).toBeNull();
  // A SoundCloud song's id is its whole URL.
  const sc = "https://soundcloud.com/some-artist-name/a-fairly-long-track-title-for-a-remix-2026";
  expect(cleanTrack({ id: sc, title: "T", artist: "A" })?.id).toBe(sc);
  expect(cleanTrack({ id: 1, title: "T".repeat(201), artist: "A" })).toBeNull();
  const e = cleanEvent({ track: song("A", "B"), listenedS: -5, durationS: 200, ended: "yes", at: NOW + 1e9 }, NOW);
  expect(e).toMatchObject({ listenedS: 0, ended: false, at: NOW });
  expect(cleanEvent({ track: song("A", "B"), listenedS: 1, durationS: 2, at: 0 }, NOW)?.at).toBe(NOW - 7 * 86_400_000);
  expect(cleanEvent({ track: song("A", "B"), listenedS: "1", durationS: 2 }, NOW)).toBeNull();
});

test("mixes show only once there is enough to go on", () => {
  const four = ["a", "b", "c", "d"].map((t) => row(song(t, "Solo")));
  expect(buildMixes(four, [fan("Solo")], NOW).map((m) => m.key)).toEqual(["artist:solo"]);
  const five = [...four, row(song("e", "Solo"))];
  const mixes = buildMixes(five, [fan("Solo")], NOW);
  expect(mixes.map((m) => m.key)).toEqual(["repeat", "artist:solo"]);
  expect(mixes[0].tracks).toHaveLength(5);
  expect(mixes[0].covers).toHaveLength(4);
  // A month-old play is not On Repeat.
  expect(buildMixes(five.map((r) => ({ ...r, lastPlayedAt: ago(31) })), [], NOW)).toEqual([]);
});

test("discover needs three liked artists; artist mixes need two plays (or high affinity) and stop at six", () => {
  const names = ["P", "Q", "R", "S", "T", "U", "V", "W"];
  const tracks = names.map((n, i) => row(song(`s${n}`, n), { plays: 10 - i }));
  const artists = names.map((n, i) =>
    fan(n, { affinity: n === "Q" ? 1 : 10 - i, plays: n === "Q" ? 1 : 5, artistId: i + 1 }),
  );
  const mixes = buildMixes(tracks, artists, NOW);
  const discover = mixes.find((m) => m.key === "discover");
  expect(discover?.discover).toBe(true);
  expect(discover?.seeds.map((s) => s.artist)).toEqual(["P", "R", "S", "T", "U"]);
  expect(mixes.filter((m) => m.kind === "artist").map((m) => [m.key, m.title, m.artistId])).toEqual([
    ["artist:p", "P Mix", 1],
    ["artist:r", "R Mix", 3],
    ["artist:s", "S Mix", 4],
    ["artist:t", "T Mix", 5],
    ["artist:u", "U Mix", 6],
    ["artist:v", "V Mix", 7],
  ]);
  expect(buildMixes(tracks, artists.slice(0, 2), NOW).some((m) => m.key === "discover")).toBe(false);
});

test("throwback is liked songs not heard for a month", () => {
  const old = ["a", "b", "c", "d"].map((t) => row(song(t, "X"), { feedback: 1, lastPlayedAt: ago(40) }));
  const never = row(song("e", "X"), { feedback: 1, plays: 0, lastPlayedAt: null });
  const recent = row(song("f", "X"), { feedback: 1 });
  expect(buildMixes([...old, recent], [], NOW).some((m) => m.key === "throwback")).toBe(false);
  const tb = buildMixes([...old, never, recent], [], NOW).find((m) => m.key === "throwback");
  expect(tb?.tracks?.map((t) => t.title).sort()).toEqual(["a", "b", "c", "d", "e"]);
});

test("hidden artists and disliked songs never reach a mix", () => {
  const tracks = [
    ...["a", "b", "c", "d", "e"].map((t) => row(song(t, "Keep"))),
    row(song("feat", "Keep & Gone")),
    row(song("solo", "Gone")),
    row(song("nope", "Keep"), { feedback: -1 }),
  ];
  const s = summarize(tracks, [fan("Keep"), fan("Gone", { feedback: -1 })], NOW);
  const titles = s.mixes.flatMap((m) => [...m.seeds, ...(m.tracks ?? [])].map((t) => t.title));
  expect(titles).not.toContain("feat");
  expect(titles).not.toContain("solo");
  expect(titles).not.toContain("nope");
  expect(s.artists.map((a) => a.key)).toEqual(["keep"]);
  expect(s.hidden.artists).toEqual([{ key: "gone", name: "Gone" }]);
  expect(s.hidden.tracks.map((h) => h.key)).toEqual(["nope|keep"]);
  expect(s.stats).toEqual({ plays: 24, tracks: 8, liked: 0 });
});

// Through the routes and a real database, as the client calls them.
const app = Fastify();
const tag = randomBytes(6).toString("hex");
const me = { id: `taste-test-${tag}`, username: `taste_${tag}` };
const auth = { authorization: `Bearer ${createAccessToken(me.id, me.username)}` };
const iso = new Date().toISOString();

beforeAll(async () => {
  await runMigrations();
  await app.register(tasteRoutes);
  await app.ready();
  await db.insert(users).values({
    id: me.id,
    username: me.username,
    passwordHash: "x",
    display: me.username,
    pfp: "",
    badges: "[]",
    createdAt: iso,
    updatedAt: iso,
  });
});

afterAll(async () => {
  await app.inject({ method: "DELETE", url: "/api/taste", headers: auth });
  await db.delete(users).where(eq(users.id, me.id));
  invalidateUser(me.id);
  await app.close();
});

const summary = async () =>
  JSON.parse((await app.inject({ method: "GET", url: "/api/taste", headers: auth })).body) as TasteSummary;

test("listens, likes and hides add up to a summary, and clearing empties it", async () => {
  expect((await app.inject({ method: "GET", url: "/api/taste" })).statusCode).toBe(401);
  expect((await app.inject({ method: "POST", url: "/api/taste/events", headers: auth, payload: { events: 1 } })).statusCode).toBe(400);

  const t = (n: number) => song(`Song ${n}`, "Clairo, beabadoobee", { source: "tidal", artistId: 42 });
  const events = [1, 2, 3, 4, 5].map((n) => ({ track: t(n), listenedS: 200, durationS: 200, ended: true, auto: false, at: Date.now() }));
  const res = await app.inject({
    method: "POST",
    url: "/api/taste/events",
    headers: auth,
    payload: { events: [...events, { track: { title: "no id" } }] },
  });
  expect(res.statusCode).toBe(204);

  let s = await summary();
  expect(s.stats).toEqual({ plays: 5, tracks: 5, liked: 0 });
  expect(s.artists).toMatchObject([
    { key: "clairo", name: "Clairo", artistId: 42, plays: 5 },
    { key: "beabadoobee", name: "beabadoobee", artistId: null, plays: 5 },
  ]);
  expect(s.artists[0].affinity).toBeGreaterThan(s.artists[1].affinity);
  expect(s.recent).toHaveLength(5);
  expect(s.mixes.map((m) => m.key)).toEqual(["repeat", "artist:clairo"]);
  expect(s.mixes[1].subtitle).toBe("Clairo, beabadoobee and more");

  const fb = (payload: object) => app.inject({ method: "POST", url: "/api/taste/feedback", headers: auth, payload });
  expect(JSON.parse((await fb({ track: t(6), value: 1 })).body)).toEqual({ ok: true });
  expect((await fb({ track: t(1), value: -1 })).statusCode).toBe(200);
  expect((await fb({ artist: { name: "Clairo" }, value: 1 })).statusCode).toBe(400);
  s = await summary();
  expect(s.stats.liked).toBe(1);
  expect(s.hidden.tracks.map((h) => h.key)).toEqual([trackKey(t(1))]);

  expect((await fb({ artist: { name: "Clairo" }, value: -1 })).statusCode).toBe(200);
  s = await summary();
  expect(s.mixes).toEqual([]);
  expect(s.hidden.artists).toEqual([{ key: "clairo", name: "Clairo" }]);

  // The store is not empty, so the one-time import does nothing.
  const imp = await app.inject({ method: "POST", url: "/api/taste/import", headers: auth, payload: { favs: [t(9)], recent: [] } });
  expect(JSON.parse(imp.body)).toEqual({ imported: 0 });

  expect(JSON.parse((await app.inject({ method: "DELETE", url: "/api/taste", headers: auth })).body)).toEqual({ ok: true });
  s = await summary();
  expect(s.stats).toEqual({ plays: 0, tracks: 0, liked: 0 });

  const fresh = await app.inject({
    method: "POST",
    url: "/api/taste/import",
    headers: auth,
    payload: { favs: [t(1), t(2), "junk"], recent: [t(2), t(3)] },
  });
  expect(JSON.parse(fresh.body)).toEqual({ imported: 3 });
  s = await summary();
  expect(s.stats).toEqual({ plays: 2, tracks: 3, liked: 2 });
  expect(s.recent).toEqual([trackKey(t(2)), trackKey(t(3))]);
});

test("pruning drops the oldest songs and weakest artists, never a like or a hide", async () => {
  clearTaste(me.id);
  const old = (n: number) => row(song(`p${n}`, `pa${n}`), { userId: me.id, lastPlayedAt: ago(1000 - n) });
  const tracks = Array.from({ length: KEEP_TRACKS + 3 }, (_, n) => old(n));
  tracks[0] = { ...tracks[0], feedback: 1 };
  const artists = Array.from({ length: KEEP_ARTISTS + 2 }, (_, n) => fan(`pa${n}`, { userId: me.id, affinity: n - 1 }));
  artists[1] = { ...artists[1], feedback: -1 };
  db.transaction((tx) => {
    for (const r of tracks) tx.insert(musicTasteTracks).values(r).run();
    for (const a of artists) tx.insert(musicTasteArtists).values(a).run();
  });
  pruneUser(me.id);
  const keys = (await db.select({ k: musicTasteTracks.trackKey }).from(musicTasteTracks).where(eq(musicTasteTracks.userId, me.id))).map((r) => r.k);
  expect(keys).toHaveLength(KEEP_TRACKS);
  expect(keys).toContain(tracks[0].trackKey);
  for (const n of [1, 2, 3]) expect(keys).not.toContain(tracks[n].trackKey);
  const names = (await db.select({ k: musicTasteArtists.artistKey }).from(musicTasteArtists).where(eq(musicTasteArtists.userId, me.id))).map((r) => r.k);
  expect(names).toHaveLength(KEEP_ARTISTS);
  // affinity -1, hidden, 1: the hidden one stays, the two closest to zero go.
  expect(names).toContain("pa1");
  expect(names).not.toContain("pa0");
  expect(names).not.toContain("pa2");
});
