import { afterAll, beforeEach, expect, test } from "bun:test";
import type { MusicTrack } from "./music";
import {
  artistKeys,
  flushListens,
  getTaste,
  listenOf,
  peekTaste,
  recordListen,
  sendFeedback,
  trackKey,
  wasSkipped,
  type ListenEvent,
} from "./taste";

const g = globalThis as Record<string, unknown>;
const saved = ["fetch", "localStorage"].map((k) => [k, k in g, g[k]] as const);

let store: Map<string, string>;
let calls: { url: string; init: RequestInit }[];
let respond: (url: string) => Response;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const track = (id: number, title = `Song ${id}`, artist = "Artist"): MusicTrack => ({
  id,
  title,
  artist,
  artwork: "",
  duration: 200,
});
const listen = (id: number, over: Partial<ListenEvent> = {}): ListenEvent => ({
  track: track(id),
  listenedS: 180,
  durationS: 200,
  ended: true,
  auto: false,
  at: 1,
  ...over,
});
const posted = () =>
  calls
    .filter((c) => c.url === "/api/taste/events")
    .map((c) => (JSON.parse(String(c.init.body)) as { events: ListenEvent[] }).events);

beforeEach(async () => {
  store = new Map([["session_token", "tok-a"]]);
  calls = [];
  respond = () => new Response(null, { status: 204 });
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  g.fetch = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return respond(url);
  };
  // Whatever an earlier test left buffered.
  await flushListens();
  calls = [];
});

afterAll(() => {
  for (const [k, had, v] of saved) {
    if (had) g[k] = v;
    else delete g[k];
  }
});

// Both copies (this and server/lib/taste.ts) must give these.
test("songs and artists are matched on the same keys as the server", () => {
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

test("a listen is what the element played, seeks left out, and a quick leave is a skip", () => {
  const ranges = [
    [0, 20],
    [100, 130],
  ];
  const played = {
    length: ranges.length,
    start: (i: number) => ranges[i][0],
    end: (i: number) => ranges[i][1],
  } as TimeRanges;
  const e = listenOf({ played, duration: NaN }, { ...track(1), auto: true }, false);
  expect(e.listenedS).toBe(50);
  expect(e.durationS).toBe(200);
  expect(e.auto).toBe(true);
  expect(wasSkipped(e)).toBe(false);
  expect(wasSkipped({ ...e, listenedS: 12 })).toBe(true);
  expect(wasSkipped({ ...e, listenedS: 12, ended: true })).toBe(false);
  // A 40 s song: half of it is the bar, not 30 s.
  expect(wasSkipped({ ...e, durationS: 40, listenedS: 25 })).toBe(false);
});

test("listens are held until a flush, then posted in one keepalive request as the account", async () => {
  recordListen(listen(1));
  recordListen(listen(2, { ended: false, listenedS: 3, auto: true }));
  expect(calls).toHaveLength(0);
  await flushListens();
  expect(posted()).toHaveLength(1);
  expect(posted()[0].map((e) => e.track.id)).toEqual([1, 2]);
  const init = calls[0].init;
  expect(init.keepalive).toBe(true);
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-a");
  // The flag rides on the event, not on the stored track.
  expect(posted()[0][1].track.auto).toBeUndefined();
  await flushListens();
  expect(calls).toHaveLength(1);
});

test("a guest's listens are never kept or sent", async () => {
  store.delete("session_token");
  recordListen(listen(1));
  await flushListens();
  store.set("session_token", "tok-a");
  await flushListens();
  expect(calls).toHaveLength(0);
});

test("more than a request's worth goes in several", async () => {
  for (let i = 0; i < 120; i++) recordListen(listen(i));
  await flushListens();
  expect(posted().map((b) => b.length)).toEqual([50, 50, 20]);
});

test("a failed flush is retried once, then dropped", async () => {
  respond = () => json({ error: "down" }, 503);
  recordListen(listen(1));
  await flushListens();
  await flushListens();
  await flushListens();
  expect(posted().map((b) => b.map((e) => e.track.id))).toEqual([[1], [1]]);
});

test("a refused batch (an older server's 404) is not retried", async () => {
  respond = () => json({ error: "Not found" }, 404);
  recordListen(listen(1));
  await flushListens();
  await flushListens();
  expect(posted()).toHaveLength(1);
});

test("the taste summary is fetched once, and Not interested hides at once", async () => {
  let seen = 0;
  respond = (url) => {
    if (url !== "/api/taste") return new Response(null, { status: 204 });
    seen++;
    return json({
      artists: [{ key: "artist", name: "Artist", artistId: 1, affinity: 2, plays: 3 }],
      hidden: { artists: [], tracks: [] },
      recent: [],
      mixes: [],
      stats: { plays: 3, tracks: 1, liked: 0 },
    });
  };
  const [a, b] = await Promise.all([getTaste(true), getTaste()]);
  expect(a).toBe(b);
  expect(await getTaste()).toBe(a);
  expect(seen).toBe(1);
  expect(peekTaste()?.artists).toHaveLength(1);

  const done = sendFeedback({ artist: { name: "Artist" } }, -1);
  expect(peekTaste()?.hidden.artists).toEqual([{ key: "artist", name: "Artist" }]);
  expect(peekTaste()?.artists).toHaveLength(0);
  expect(await done).toBe(true);

  // Another account never reads this one's copy.
  store.set("session_token", "tok-b");
  expect(peekTaste()).toBeNull();
});
