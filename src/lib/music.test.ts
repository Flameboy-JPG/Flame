import { afterAll, beforeAll, describe, expect, test } from "bun:test";

// api-origin.ts reads a build-time global when it is evaluated. With no baked
// API URL it reports "", and artworkUrl falls back to the page's own origin,
// which is what these tests move. (Bun shares one module registry across test
// files, so the API origin itself cannot be relied on to be re-evaluated.)
const g = globalThis as Record<string, unknown>;
const poolWasSet = "__API_POOL__" in g;
if (!poolWasSet) g.__API_POOL__ = [];
const page = { location: { origin: "https://app.one.test" } };

const {
  PREFERRED_STREAM_SOURCE_KEY,
  albumIdFor,
  artistIdFor,
  artworkUrl,
  createProgressStore,
  getPreferredStreamSource,
  onPreferredStreamSourceChange,
  playUrlFor,
  setPreferredStreamSource,
} = await import("./music");

beforeAll(() => {
  g.window = page;
});

afterAll(() => {
  delete g.window;
  if (!poolWasSet) delete g.__API_POOL__;
});

describe("artworkUrl", () => {
  test("passes through anything that is not an http(s) URL", () => {
    expect(artworkUrl("")).toBe("");
    expect(artworkUrl(null)).toBe("");
    expect(artworkUrl("/uploads/pfps/a.webp")).toBe("/uploads/pfps/a.webp");
    expect(artworkUrl("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
  });

  test("proxies remote art through the API origin, and repeats are identical", () => {
    const raw = "https://resources.tidal.com/images/a/640x640.jpg";
    const first = artworkUrl(raw);
    expect(first).toBe(`https://app.one.test/api/music/art?u=${encodeURIComponent(raw)}`);
    expect(artworkUrl(raw)).toBe(first);
  });

  test("still returns correct URLs once the oldest entries have been evicted", () => {
    const oldest = "https://img.test/oldest.jpg";
    const before = artworkUrl(oldest);
    for (let i = 0; i < 600; i++) artworkUrl(`https://img.test/${i}.jpg`);
    // Past the 500-entry cap the first entry is gone, so this is recomputed.
    expect(artworkUrl(oldest)).toBe(before);
    expect(artworkUrl("https://img.test/599.jpg")).toContain(encodeURIComponent("599.jpg"));
  });

  test("a change of origin is not served from the old entry", () => {
    const raw = "https://resources.tidal.com/images/b/640x640.jpg";
    expect(artworkUrl(raw).startsWith("https://app.one.test/")).toBe(true);

    page.location.origin = "https://app.two.test";
    expect(artworkUrl(raw).startsWith("https://app.two.test/")).toBe(true);
    page.location.origin = "https://app.one.test";
  });
});

describe("createProgressStore", () => {
  test("notifies subscribers only when the value changes", () => {
    const store = createProgressStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.set(1.5);
    store.set(1.5);
    store.set(2);
    expect(calls).toBe(2);
    expect(store.get()).toBe(2);
    off();
    store.set(3);
    expect(calls).toBe(2);
  });
});

describe("albumIdFor / artistIdFor", () => {
  test("use the Tidal id when the track has one and look the name up otherwise, once", async () => {
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      if (url.includes("nowhere")) return new Response("{}", { status: 404 });
      return Response.json({ id: url.includes("/album") ? 11 : 22 });
    }) as typeof fetch;
    try {
      expect(await albumIdFor({ albumId: 5, album: "LP", artist: "Band" })).toBe(5);
      expect(await albumIdFor({ album: "", artist: "Band" })).toBeNull();
      expect(asked).toEqual([]);

      expect(await albumIdFor({ album: "LP", artist: "Band & Friend" })).toBe(11);
      expect(await albumIdFor({ album: "LP", artist: "Band & Friend" })).toBe(11);
      expect(asked).toEqual(["/api/music/lookup/album?artist=Band+%26+Friend&title=LP"]);

      expect(await artistIdFor({ artist: "Band" })).toBe(22);
      expect(await artistIdFor({ artistId: 7, artist: "Band" })).toBe(7);
      const before = asked.length;
      expect(await artistIdFor({ artist: "Unknown" })).toBeNull();
      expect(asked).toHaveLength(before);
      expect(await albumIdFor({ album: "nowhere", artist: "Band" })).toBeNull();
      expect(await albumIdFor({ album: "nowhere", artist: "Band" })).toBeNull();
      expect(asked.filter((u) => u.includes("nowhere"))).toHaveLength(1);

      let down = true;
      globalThis.fetch = (async () => (down ? new Response("", { status: 502 }) : Response.json({ id: 33 }))) as unknown as typeof fetch;
      expect(await albumIdFor({ album: "Later", artist: "Band" })).toBeNull();
      down = false;
      expect(await albumIdFor({ album: "Later", artist: "Band" })).toBe(33);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("preferred stream source", () => {
  const win = Object.assign(new EventTarget(), page);
  const store = new Map<string, string>();
  beforeAll(() => {
    g.window = win;
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  afterAll(() => {
    g.window = page;
    delete g.localStorage;
  });

  test("a pick reaches listeners in this window, and stops after unsubscribe", () => {
    const seen: (string | null)[] = [];
    const off = onPreferredStreamSourceChange((s) => seen.push(s));
    setPreferredStreamSource("tidal");
    setPreferredStreamSource("");
    off();
    setPreferredStreamSource("ytm");
    expect(seen).toEqual(["tidal", null]);
  });

  test("a pick still reaches listeners when storage is unavailable", () => {
    const saved = g.localStorage;
    delete g.localStorage;
    const seen: (string | null)[] = [];
    const off = onPreferredStreamSourceChange((s) => seen.push(s));
    setPreferredStreamSource("scdlp");
    off();
    g.localStorage = saved;
    expect(seen).toEqual(["scdlp"]);
  });

  test("a pick from another window arrives through storage, other keys do not", () => {
    const seen: (string | null)[] = [];
    const off = onPreferredStreamSourceChange((s) => seen.push(s));
    store.set(PREFERRED_STREAM_SOURCE_KEY, "soundcloud");
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "something_else" }));
    win.dispatchEvent(Object.assign(new Event("storage"), { key: PREFERRED_STREAM_SOURCE_KEY }));
    off();
    expect(seen).toEqual(["soundcloud"]);
  });

  test("removed sources (qobuz, ytm) fall back to null so listeners use the default", () => {
    store.set(PREFERRED_STREAM_SOURCE_KEY, "qobuz");
    expect(getPreferredStreamSource()).toBeNull();
    store.set(PREFERRED_STREAM_SOURCE_KEY, "ytm");
    expect(getPreferredStreamSource()).toBeNull();
    store.set(PREFERRED_STREAM_SOURCE_KEY, "tidal");
    expect(getPreferredStreamSource()).toBe("tidal");
    store.delete(PREFERRED_STREAM_SOURCE_KEY);
  });
});

describe("playUrlFor", () => {
  const song = { id: 7, title: "Song", artist: "Band", artwork: "", duration: 200, source: "ytm" };
  const plain = "https://app.one.test/api/music/stream?id=7&source=ytm&title=Song&artist=Band&duration=200";
  const store = new Map<string, string>();
  const realFetch = globalThis.fetch;
  // What the server answers with, and the Authorization header of each ask.
  let answer: () => Response = () => new Response("", { status: 500 });
  let asked: (string | undefined)[] = [];
  const issue = (ticket: string, expiresIn = 6 * 3600) => () => Response.json({ ticket, expiresIn });

  beforeAll(() => {
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("/api/music/ticket");
      asked.push((init?.headers as Record<string, string> | undefined)?.Authorization);
      return answer();
    }) as typeof fetch;
  });
  afterAll(() => {
    delete g.localStorage;
    globalThis.fetch = realFetch;
  });

  test("signed out there is no URL, and nothing is asked", async () => {
    asked = [];
    expect(await playUrlFor(song)).toBeNull();
    expect(asked).toEqual([]);
  });

  test("the ticket is asked for once per session, kept off storage, and dropped with the session", async () => {
    asked = [];
    store.set("session_token", "session-a");
    answer = issue("ticket-a");
    expect(await Promise.all([playUrlFor(song), playUrlFor(song)])).toEqual([`${plain}&k=ticket-a`, `${plain}&k=ticket-a`]);
    expect(await playUrlFor(song)).toBe(`${plain}&k=ticket-a`);
    expect(asked).toEqual(["Bearer session-a"]);
    expect([...store.keys()]).toEqual(["session_token"]);

    // Another account in the same page never plays on the first one's ticket.
    store.set("session_token", "session-b");
    answer = issue("ticket-b");
    expect(await playUrlFor(song)).toBe(`${plain}&k=ticket-b`);
    expect(asked).toEqual(["Bearer session-a", "Bearer session-b"]);

    store.delete("session_token");
    expect(await playUrlFor(song)).toBeNull();
    expect(asked).toHaveLength(2);
  });

  test("a ticket near its end is replaced before a song is loaded with it", async () => {
    asked = [];
    store.set("session_token", "session-c");
    answer = issue("short", 3600);
    expect(await playUrlFor(song)).toBe(`${plain}&k=short`);
    answer = issue("fresh");
    expect(await playUrlFor(song)).toBe(`${plain}&k=fresh`);
    expect(asked).toHaveLength(2);
  });

  test("a session the server no longer takes reads as signed out; a server that cannot be asked does not", async () => {
    store.set("session_token", "session-d");
    answer = () => new Response("{}", { status: 401 });
    expect(await playUrlFor(song)).toBeNull();
    // The stream is loaded bare and fails like any other, rather than sending
    // someone who is signed in to the sign-in form.
    answer = () => new Response("", { status: 502 });
    expect(await playUrlFor(song)).toBe(plain);
    answer = () => {
      throw new TypeError("offline");
    };
    expect(await playUrlFor(song)).toBe(plain);
    store.delete("session_token");
  });
});

describe("shuffle", () => {
  const song = (id: number) => ({ id, title: `S${id}`, artist: "A", artwork: "", duration: 1 });
  const q = [1, 2, 3, 4, 5, 6, 7, 8].map(song);
  const ids = (list: { id: number }[]) => list.map((t) => t.id);

  test("only what is still to come is reordered, once, with nothing lost or repeated", async () => {
    const { shuffleAfter } = await import("./music");
    const out = shuffleAfter(q, 2, () => 0);
    expect(ids(out.slice(0, 3))).toEqual([1, 2, 3]);
    expect(ids(out).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ids(out.slice(3))).not.toEqual([4, 5, 6, 7, 8]);
  });

  test("turning it off carries on in the list's order from the song playing, added songs last", async () => {
    const { queueKey, unshuffleAfter } = await import("./music");
    const order = new Map(q.map((t, i) => [queueKey(t), i]));
    // Song 5 was picked and plays first; the rest were shuffled; song 9 was added since.
    const shuffled = [5, 2, 8, 1, 9, 7, 3, 6, 4].map(song);
    expect(ids(unshuffleAfter(shuffled, 0, order))).toEqual([5, 6, 7, 8, 1, 2, 3, 4, 9]);
  });
});
