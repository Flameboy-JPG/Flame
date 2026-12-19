import { describe, expect, test } from "bun:test";
import {
  findTidalTrack,
  parseRadioRequest,
  rankCandidates,
  rankVariety,
  recommend,
  recommendBudget,
  type RadioRequest,
} from "./recs";
import { trackKey } from "./taste";
import type { ClientTrack, TidalTrack } from "./tidal";
import { invidiousEnabled } from "./ytm";

// Orders below are exact; the per-draw shake has a test of its own.
rankVariety.amount = 0;

let nextId = 1;
const track = (title: string, artist: string, popularity = 0) => ({
  id: nextId++,
  title,
  artist,
  artwork: "",
  duration: 200,
  source: "tidal" as const,
  popularity,
});

const seed = { id: "seed", source: "ytm", title: "Seed Song", artist: "Seed Artist" };

const opts = (o: Partial<RadioRequest> = {}): Omit<RadioRequest, "artistId"> => ({
  seeds: [seed],
  exclude: [],
  avoidArtists: [],
  favorArtists: [],
  limit: 10,
  ...o,
});

const titles = (out: ClientTrack[]) => out.map((t) => t.title);
const artists = (out: ClientTrack[]) => out.map((t) => t.artist);

describe("rankCandidates", () => {
  test("a song on two lists beats the top of one", () => {
    const shared = track("Shared", "S");
    const out = rankCandidates(
      [
        { tracks: [track("A1", "A"), shared, track("A2", "B")], weight: 1.5 },
        { tracks: [{ ...shared, id: 999 }, track("B1", "C")], weight: 1 },
      ],
      opts(),
    );
    expect(titles(out)).toEqual(["Shared", "A1", "A2", "B1"]);
  });

  test("the same song under two names merges into one", () => {
    const out = rankCandidates(
      [
        { tracks: [track("Song (Remastered 2011)", "X")], weight: 1.5 },
        { tracks: [track("Song", "X")], weight: 1 },
      ],
      opts(),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).not.toHaveProperty("popularity");
  });

  test("drops excluded keys, avoided artists in any credit, and the seeds and covers of them", () => {
    const out = rankCandidates(
      [
        {
          tracks: [
            track("Seed Song", "Seed Artist"),
            track("Seed Song", "Cover Band"),
            track("Queued", "Q"),
            track("Rich Flex", "Drake, 21 Savage"),
            track("Wait For U", "Future, Drake"),
            track("Kept", "K"),
          ],
          weight: 1.5,
        },
      ],
      opts({ exclude: [trackKey({ title: "Queued", artist: "Q" })], avoidArtists: ["drake"] }),
    );
    expect(titles(out)).toEqual(["Kept"]);
  });

  test("drops live, remixed and edited cuts unless a seed is one", () => {
    const list = [
      track("Studio", "A"),
      track("Gig (Live at Wembley)", "B"),
      track("Club (Remix)", "C"),
      track("Fast - Sped Up", "D"),
      track("Faster (sped-up)", "E"),
      track("Live Forever", "F"),
    ];
    expect(titles(rankCandidates([{ tracks: list, weight: 1 }], opts()))).toEqual(["Studio", "Live Forever"]);
    const sped = { ...seed, title: "Seed Song (Sped Up)" };
    expect(titles(rankCandidates([{ tracks: list, weight: 1 }], opts({ seeds: [sped] })))).toEqual([
      "Studio",
      "Fast - Sped Up",
      "Faster (sped-up)",
      "Live Forever",
    ]);
  });

  test("favoured artists move up, and down in discover mode, where the seed's artist is dropped", () => {
    const list = [track("One", "A"), track("Two", "B"), track("Mine", "Seed Artist"), track("Three", "Fav")];
    const favorArtists = [{ key: "fav", weight: 5 }];
    expect(titles(rankCandidates([{ tracks: list, weight: 1 }], opts({ favorArtists })))[0]).toBe("Three");
    const discover = rankCandidates([{ tracks: list, weight: 1 }], opts({ favorArtists, discover: true }));
    expect(titles(discover)).toEqual(["One", "Two", "Three"]);
  });

  test("no artist inside three picks, two at most, the seed's artist once", () => {
    const list = ["A", "A", "A", "B", "B", "Seed Artist", "Seed Artist", "C", "D", "E", "F"].map((a, i) =>
      track(`T${i}`, a),
    );
    const out = artists(rankCandidates([{ tracks: list, weight: 1 }], opts({ limit: 8 })));
    expect(out).toEqual(["A", "B", "Seed Artist", "C", "A", "B", "D", "E"]);
  });

  test("the same song from YouTube Music and Tidal plays as Tidal's copy, whichever list had it first", () => {
    const fromYtm = { ...track("Shared", "S"), id: "vidShared01", source: "ytm" as const };
    const fromTidal = { ...track("Shared (Remastered)", "S"), album: "The Album", isrc: "USX" };
    const out = rankCandidates(
      [
        { tracks: [fromYtm], weight: 3 },
        { tracks: [fromTidal], weight: 3 },
      ],
      opts(),
    );
    expect(out).toEqual([expect.objectContaining({ id: fromTidal.id, source: "tidal", album: "The Album", isrc: "USX" })]);
  });

  test("an artist mix gives its artist a third of the batch, every other song", () => {
    const list = [
      ...["F1", "F2", "F3", "F4", "F5", "F6"].map((t) => track(t, "Focus")),
      ...["A", "B", "C", "D", "E", "G", "H", "I"].map((a) => track(`${a}1`, a)),
    ];
    const out = artists(
      rankCandidates([{ tracks: list, weight: 1 }], opts({ seeds: [{ ...seed, artist: "Focus" }], focusArtist: "Focus", limit: 9 })),
    );
    expect(out.filter((a) => a === "Focus")).toHaveLength(3);
    out.forEach((a, i) => {
      if (a === "Focus") expect(out[i + 1]).not.toBe("Focus");
    });
    expect(out[0]).toBe("Focus");
  });

  test("discover leaves out artists the listener already plays, unless that leaves too few", () => {
    const list = [track("Known Hit", "Known"), track("New One", "Fresh"), track("New Two", "Newer")];
    const favorArtists = [{ key: "known", weight: 3 }];
    expect(titles(rankCandidates([{ tracks: list, weight: 1 }], opts({ favorArtists, discover: true, limit: 2 })))).toEqual([
      "New One",
      "New Two",
    ]);
    expect(titles(rankCandidates([{ tracks: list, weight: 1 }], opts({ favorArtists, discover: true, limit: 3 })))).toEqual([
      "New One",
      "New Two",
      "Known Hit",
    ]);
  });

  test("each draw is shaken, so the same seeds don't give the same batch every time", () => {
    const list = Array.from({ length: 40 }, (_, i) => track(`S${i}`, `Artist ${i}`));
    rankVariety.amount = 0.3;
    try {
      const draws = new Set(
        Array.from({ length: 6 }, () => titles(rankCandidates([{ tracks: list, weight: 1 }], opts({ limit: 10 }))).join()),
      );
      expect(draws.size).toBeGreaterThan(1);
    } finally {
      rankVariety.amount = 0;
    }
  });

  test("popularity-tier matching favors peers near the seed's popularity over mainstream outliers", () => {
    const anchor = { ...track("Seed Song", "Seed Artist", 32), bpm: 120 };
    const mainstream = { ...track("Pop Hit", "BigStar", 95), bpm: 120 };
    const scenePeer = { ...track("Scene Track", "Peer", 34), bpm: 120 };
    const out = rankCandidates(
      [{ tracks: [anchor, mainstream, scenePeer], weight: 1 }],
      opts({ limit: 5 }),
    );
    expect(titles(out)).toEqual(["Scene Track", "Pop Hit"]);
    expect(out[0]).not.toHaveProperty("bpm");
    expect(out[0]).not.toHaveProperty("coArtistIds");
  });

  test("negative favorArtists pushes frequently skipped artists down", () => {
    const list = [track("Skipped Artist Song", "Skipped"), track("Fresh Song", "Fresh")];
    const out = rankCandidates(
      [{ tracks: list, weight: 1 }],
      opts({ favorArtists: [{ key: "skipped", weight: -3 }] }),
    );
    expect(titles(out)).toEqual(["Fresh Song", "Skipped Artist Song"]);
  });

  test("loosens spacing, then the caps, rather than return too few", () => {
    const two = ["A", "A", "A", "B", "B", "B"].map((a, i) => track(`T${i}`, a));
    const out = artists(rankCandidates([{ tracks: two, weight: 1 }], opts({ limit: 6 })));
    expect(out).toHaveLength(6);
    for (let i = 1; i < out.length; i++) expect(out[i]).not.toBe(out[i - 1]);
    const one = ["A", "A", "A"].map((a, i) => track(`U${i}`, a));
    expect(rankCandidates([{ tracks: one, weight: 1 }], opts({ limit: 5 }))).toHaveLength(3);
  });
});

const tidal = (id: number, title: string, artists: string[], duration = 200, version?: string): TidalTrack => ({
  id,
  title,
  duration,
  version,
  artists: artists.map((name, i) => ({ id: i + 1, name })),
});

const searchOf = (pages: Record<string, TidalTrack[]>) => {
  const asked: string[] = [];
  const fn = async (q: string) => {
    asked.push(q);
    return { items: pages[q] ?? [] };
  };
  return { fn, asked };
};

describe("findTidalTrack", () => {
  test("needs the artist, takes Tidal's order within 8 s, refuses over 20 s", async () => {
    const { fn } = searchOf({
      "The Weeknd Blinding Lights": [
        tidal(1, "Blinding Lights", ["Some Cover Band"]),
        tidal(2, "Blinding Lights", ["The Weeknd"], 205),
        tidal(3, "Blinding Lights", ["The Weeknd"], 200),
        tidal(4, "Blinding Lights", ["The Weeknd", "ROSALÍA"], 200, "Remix"),
      ],
    });
    expect((await findTidalTrack("The Weeknd", "Blinding Lights", 200, fn))?.id).toBe(2);
    expect((await findTidalTrack("The Weeknd", "Blinding Lights", undefined, fn))?.id).toBe(2);
    expect(await findTidalTrack("The Weeknd", "Blinding Lights", 240, fn)).toBeNull();
    expect((await findTidalTrack("The Weeknd", "Blinding Lights (Remix)", 200, fn))?.id).toBe(4);
  });

  test("an edition suffix still matches; a different song does not", async () => {
    const { fn } = searchOf({
      "Queen Bohemian Rhapsody": [tidal(5, "Bohemian Rhapsody Remastered 2011", ["Queen"])],
      "Queen Love": [tidal(6, "Lovely", ["Queen"])],
    });
    expect((await findTidalTrack("Queen", "Bohemian Rhapsody", 200, fn))?.id).toBe(5);
    expect(await findTidalTrack("Queen", "Love", 200, fn)).toBeNull();
  });

  test("retries once with the lead artist and the bare title", async () => {
    const { fn, asked } = searchOf({ "Drake Rich Flex": [tidal(7, "Rich Flex", ["Drake", "21 Savage"])] });
    expect((await findTidalTrack("Drake, 21 Savage", "Rich Flex (Official Audio)", 200, fn))?.id).toBe(7);
    expect(asked).toEqual(["Drake, 21 Savage Rich Flex (Official Audio)", "Drake Rich Flex"]);
  });
});

describe("parseRadioRequest", () => {
  test("needs a seed or an artist and caps the lists", () => {
    expect(typeof parseRadioRequest({})).toBe("string");
    expect(typeof parseRadioRequest({ seeds: Array(6).fill(seed) })).toBe("string");
    expect(typeof parseRadioRequest({ artistId: 1, exclude: [1] })).toBe("string");
    const ok = parseRadioRequest({ artistId: 7, limit: 99, favorArtists: [{ key: "a", weight: 40 }] });
    expect(ok).toMatchObject({ artistId: 7, limit: 25, favorArtists: [{ key: "a", weight: 5 }], discover: false });
  });
});

// A fake Tidal and YouTube Music behind fetch. `tidal` is each seed's Tidal
// radio by "artist title" (a seed missing there is not on Tidal); `ytm` is each
// seed's YouTube Music radio (the Invidious mix) by video id, answered after
// `slowMs[id]` when given, or failed when null. `top` is an artist's Tidal top
// tracks by artist id, `search` YouTube's search results by query, as Topic
// uploads.
interface Song {
  title: string;
  artist: string;
  /** Tidal's 0-100, on a seed's own row in its Tidal radio. */
  popularity?: number;
}
let tidalId = 900_000;
// Every mix the fake YouTube Music was asked for, by video id, and every search.
const mixAsks: string[] = [];
const searchAsks: string[] = [];
function world(
  onTidal: Record<string, Song[]>,
  onYtm: Record<string, Song[] | null>,
  slowMs: Record<string, number> = {},
  {
    top = {},
    search = {},
    artistRadios = {},
    similar = {},
  }: {
    top?: Record<number, Song[]>;
    search?: Record<string, Song[]>;
    artistRadios?: Record<number, Song[]>;
    similar?: Record<number, number[]>;
  } = {},
): () => void {
  const ids = new Map(Object.keys(onTidal).map((k) => [k, tidalId++]));
  const tidalTrack = (s: Song, id = tidalId++) => ({
    ...tidal(id, s.title, [s.artist]),
    album: { id: 1, title: "On Tidal" },
    popularity: s.popularity,
  });
  const row = (videoId: string, s: Song) => ({ videoId, title: s.title, author: s.artist, lengthSeconds: 120 });
  const real = globalThis.fetch;
  const prevInvidious = invidiousEnabled.value;
  invidiousEnabled.value = true;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/oauth2/token") return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.pathname === "/v1/search/tracks") {
      const q = url.searchParams.get("query") ?? "";
      const id = ids.get(q);
      const [artist, title] = [q.split(" ")[0], q.split(" ").slice(1).join(" ")];
      return Response.json({ items: id ? [tidalTrack({ artist, title }, id)] : [] });
    }
    const radio = /^\/v1\/tracks\/(\d+)\/radio$/.exec(url.pathname);
    if (radio) {
      const key = [...ids].find(([, id]) => id === Number(radio[1]))?.[0];
      return Response.json({ items: (key ? onTidal[key] : []).map((s) => tidalTrack(s)) });
    }
    const sim = /^\/v1\/artists\/(\d+)\/similar$/.exec(url.pathname);
    if (sim) {
      const list = similar[Number(sim[1])];
      if (!list) return new Response("not here", { status: 404 });
      return Response.json({ items: list.map((id) => ({ id, name: `Sim${id}` })) });
    }
    const artist = /^\/v1\/artists\/(\d+)\/(toptracks|radio)$/.exec(url.pathname);
    if (artist) {
      const aid = Number(artist[1]);
      const items = artist[2] === "radio" ? (artistRadios[aid] ?? []) : (top[aid] ?? []);
      return Response.json({ items: items.map((s) => tidalTrack(s)) });
    }
    if (url.pathname === "/api/v1/search") {
      const q = (url.searchParams.get("q") ?? "").replace(' "auto-generated by youtube"', "");
      searchAsks.push(q);
      const published = Math.floor(Date.now() / 1000);
      return Response.json(
        (search[q] ?? []).map((s, i) => ({
          type: "video",
          videoId: `${q.slice(0, 7).padEnd(7, "_")}s${String(i).padStart(3, "0")}`,
          title: s.title,
          author: `${s.artist} - Topic`,
          lengthSeconds: 200,
          published,
        })),
      );
    }
    const mix = /^\/api\/v1\/mixes\/RDAMVM(.{11})$/.exec(url.pathname);
    if (mix) {
      const videoId = mix[1];
      mixAsks.push(videoId);
      if (slowMs[videoId]) await Bun.sleep(slowMs[videoId]);
      // null: the instance's 500 for a mix it cannot parse.
      if (onYtm[videoId] === null) return new Response('{"error":"Missing hash key"}', { status: 500 });
      const songs = onYtm[videoId] ?? [];
      return Response.json({ videos: [row(videoId, { title: "seed", artist: "seed" }), ...songs.map((s, i) => row(`${videoId.slice(0, 7)}x${String(i).padStart(3, "0")}`, s))] });
    }
    return new Response("not here", { status: 404 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = real;
    invidiousEnabled.value = prevInvidious;
  };
}

const scene = (prefix: string, n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ title: `${prefix} Song ${from + i}`, artist: `${prefix}${from + i}` }));
const req = (seeds: RadioRequest["seeds"], o: Partial<RadioRequest> = {}): RadioRequest => ({ ...opts({ seeds, limit: 12 }), ...o });

describe("recommend", () => {
  test("the first seed leads, and a seed from the same scene blends in behind it", async () => {
    // The two radios share digi10 to digi12, nothing else.
    const restore = world({}, {
      firstSeed01: [...scene("digi", 8), ...scene("digi", 3, 10)],
      secondSeed1: [{ title: "Second Top", artist: "other0" }, ...scene("digi", 3, 10), ...scene("other", 5, 1)],
    });
    try {
      const out = await recommend(
        req([
          { id: "firstSeed01", source: "ytm", title: "First", artist: "digiA" },
          { id: "secondSeed1", source: "ytm", title: "Second", artist: "digiB" },
        ]),
      );
      expect(titles(out).slice(0, 2)).toEqual(["digi Song 0", "digi Song 1"]);
      // The second seed's top song comes in, but after the whole first radio.
      expect(titles(out).indexOf("Second Top")).toBeGreaterThan(titles(out).indexOf("digi Song 7"));
    } finally {
      restore();
    }
  });

  test("a YouTube Music radio that disagrees with the same seed's Tidal radio is left out", async () => {
    const restore = world(
      { "grungeBand Black Days": scene("grunge", 8) },
      { blackDays01: [...scene("noise", 6), ...scene("grunge", 2)] },
    );
    try {
      const out = await recommend(req([{ id: "blackDays01", source: "ytm", title: "Black Days", artist: "grungeBand" }]));
      expect(artists(out)).toEqual(scene("grunge", 8).map((s) => s.artist));
      // Tidal's copies, not YouTube Music's, for the songs both radios had.
      expect(out.every((t) => t.source === "tidal")).toBe(true);
    } finally {
      restore();
    }
  });

  test("a smaller artist's song lets its YouTube Music mix lead where its Tidal radio disagrees", async () => {
    const restore = world(
      { "nicheBand Pretty Song": [{ title: "Pretty Song", artist: "nicheBand", popularity: 29 }, ...scene("tidalSide", 8)] },
      { prettySong1: scene("ytSide", 8) },
    );
    try {
      const out = await recommend(req([{ id: "prettySong1", source: "ytm", title: "Pretty Song", artist: "nicheBand" }]));
      expect(artists(out)).toEqual(scene("ytSide", 8).map((s) => s.artist));
    } finally {
      restore();
    }
  });

  test("a well-known song keeps its Tidal radio in the lead where YouTube Music's disagrees", async () => {
    const restore = world(
      { "bigBand Famous Song": [{ title: "Famous Song", artist: "bigBand", popularity: 91 }, ...scene("tidalSide", 8)] },
      { famousSong1: scene("ytSide", 8) },
    );
    try {
      const out = await recommend(req([{ id: "famousSong1", source: "ytm", title: "Famous Song", artist: "bigBand" }]));
      expect(artists(out)).toEqual(scene("tidalSide", 8).map((s) => s.artist));
    } finally {
      restore();
    }
  });

  test("a seed from another scene adds nothing, and a seed with no radio hands the lead to the next", async () => {
    const restore = world(
      { "grungeArtist Grunge Seed": scene("grunge", 20) },
      { quietSeed01: [], digiSeed001: scene("dc", 8), grungeSeed1: scene("grunge", 10, 20) },
    );
    try {
      const out = await recommend(
        req([
          { id: "quietSeed01", source: "ytm", title: "Quiet", artist: "nobody" },
          { id: "digiSeed001", source: "ytm", title: "Digi Seed", artist: "dcArtist" },
          { id: "grungeSeed1", source: "ytm", title: "Grunge Seed", artist: "grungeArtist" },
        ]),
      );
      // Fewer songs than asked for rather than grunge after digicore.
      expect(artists(out)).toEqual(scene("dc", 8).map((s) => s.artist));
      // Not on Tidal: YouTube Music's songs come back as playable ytm tracks.
      expect(out[0]).toMatchObject({
        id: "digiSeex000",
        source: "ytm",
        title: "dc Song 0",
        artist: "dc0",
        duration: 120,
        permalinkUrl: "https://music.youtube.com/watch?v=digiSeex000",
      });
    } finally {
      restore();
    }
  });

  test("the first seed leads even when its YouTube Music radio comes after the shared budget", async () => {
    const budget = { ...recommendBudget };
    Object.assign(recommendBudget, { allMs: 30, anchorMs: 2000 });
    // Neither seed is on Tidal, so the first one's radio is its slow Invidious mix.
    const restore = world({}, { slowAnchor1: scene("digi", 8), fastSecond1: scene("grunge", 8) }, { slowAnchor1: 150 });
    try {
      const out = await recommend(
        req([
          { id: "slowAnchor1", source: "ytm", title: "SHOT//GUN!", artist: "mangodxwns" },
          { id: "fastSecond1", source: "ytm", title: "Fell On Black Days", artist: "Soundgarden" },
        ]),
      );
      expect(artists(out)).toEqual(scene("digi", 8).map((s) => s.artist));
    } finally {
      Object.assign(recommendBudget, budget);
      restore();
    }
  });

  test("a radio that never comes back holds the request no longer than the anchor's cap", async () => {
    const budget = { ...recommendBudget };
    Object.assign(recommendBudget, { allMs: 30, anchorMs: 200 });
    const restore = world({}, { hungAnchor1: scene("digi", 8), fastSecond2: scene("grunge", 8) }, { hungAnchor1: 1500 });
    try {
      const started = Date.now();
      const out = await recommend(
        req([
          { id: "hungAnchor1", source: "ytm", title: "Hung", artist: "digiA" },
          { id: "fastSecond2", source: "ytm", title: "Fast", artist: "grungeA" },
        ]),
      );
      expect(Date.now() - started).toBeLessThan(1000);
      // With the first seed's radio given up on, the next seed's leads.
      expect(artists(out)).toEqual(scene("grunge", 8).map((s) => s.artist));
    } finally {
      Object.assign(recommendBudget, budget);
      restore();
    }
  });

  // A small artist's YouTube mix: ten of their own songs, then one each by four
  // others. Row i of a mix gets the id `${first 7 of the seed id}x${i}`, so the
  // songs by pal0 to pal2 are `...x010` to `...x012`.
  const own = (artist: string, n: number) => Array.from({ length: n }, (_, i) => ({ title: `${artist} Song ${i}`, artist }));
  const monoMix = [...own("monoArtist", 10), ...["pal0", "pal1", "pal2", "pal3"].map((a) => ({ title: `${a} Song`, artist: a }))];
  // What the mix of pal<i>'s song holds: pal<i> again, then a scene of its own.
  const hopMix = (i: number) => [...own(`pal${i}`, 2), ...scene(`far${i}x`, 4)];
  const distinct = (out: ClientTrack[]) => new Set(artists(out)).size;
  const monoSeed = (id: string) => req([{ id, source: "ytm", title: "SHOT//GUN!", artist: "monoArtist" }], { limit: 10 });

  test("a mix that is nearly all one artist adds the mixes of its first three songs by others", async () => {
    mixAsks.length = 0;
    const restore = world({}, {
      monoCtl0001: monoMix,
      monoHop0001: monoMix,
      monoHopx010: hopMix(0),
      monoHopx011: hopMix(1),
      monoHopx012: hopMix(2),
      monoHopx013: scene("never", 4),
    });
    try {
      // No other artist's mix answers: the batch is mostly the one artist.
      const alone = await recommend(monoSeed("monoCtl0001"));
      const hopped = await recommend(monoSeed("monoHop0001"));
      expect(distinct(alone)).toBe(5);
      // Each other artist twice at most, and the new scenes after them.
      expect(artists(hopped)).toEqual(["monoArtist", "pal0", "pal1", "pal2", "pal3", "pal0", "pal1", "pal2", "far0x0", "far1x0"]);
      expect(distinct(hopped)).toBeGreaterThan(distinct(alone));
      // One song per other artist, the first three, and no hop from a hop.
      expect(mixAsks.filter((id) => id.startsWith("monoHop"))).toEqual(["monoHop0001", "monoHopx010", "monoHopx011", "monoHopx012"]);
      expect(artists(hopped).some((a) => a.startsWith("never"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("a varied mix is not widened", async () => {
    mixAsks.length = 0;
    const restore = world({}, { variedMix01: scene("grunge", 10), variedx000: scene("never", 4) });
    try {
      const out = await recommend(req([{ id: "variedMix01", source: "ytm", title: "Black Days", artist: "grunge0" }]));
      expect(mixAsks).toEqual(["variedMix01"]);
      expect(artists(out).some((a) => a.startsWith("never"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("mixes of the other artists that miss the anchor's cap are left out without holding the batch", async () => {
    const budget = { ...recommendBudget };
    Object.assign(recommendBudget, { allMs: 30, anchorMs: 200 });
    const restore = world(
      {},
      { monoSlw0001: monoMix, monoSlwx010: hopMix(0), monoSlwx011: hopMix(1), monoSlwx012: hopMix(2) },
      { monoSlwx010: 1500, monoSlwx011: 1500, monoSlwx012: 1500 },
    );
    try {
      const started = Date.now();
      const out = await recommend(monoSeed("monoSlw0001"));
      expect(Date.now() - started).toBeLessThan(1000);
      expect(distinct(out)).toBe(5);
    } finally {
      Object.assign(recommendBudget, budget);
      restore();
    }
  });

  test("a song whose mix failed is passed over next time for the same artist's next song", async () => {
    mixAsks.length = 0;
    // pal0 has two songs in the mix; the first one's mix always fails.
    const twoByPal0 = [...own("monoArtist", 10), { title: "pal0 First", artist: "pal0" }, { title: "pal0 Second", artist: "pal0" }];
    const restore = world({}, { monoBad0001: twoByPal0, monoBadx010: null, monoBadx011: hopMix(0) });
    try {
      const first = await recommend(monoSeed("monoBad0001"));
      expect(artists(first).some((a) => a.startsWith("far0x"))).toBe(false);
      const next = await recommend(monoSeed("monoBad0001"));
      expect(artists(next).some((a) => a.startsWith("far0x"))).toBe(true);
      // Asked three times the first time, then not again.
      expect(mixAsks).toEqual(["monoBad0001", "monoBadx010", "monoBadx010", "monoBadx010", "monoBadx011"]);
    } finally {
      restore();
    }
  });

  // An artist mix seeded with one song whose radio holds none of the artist's.
  const darkMix = scene("dark", 14);
  const focusCount = (out: ClientTrack[], name: string) => out.filter((t) => t.artist === name).length;
  const neverTwiceInARow = (out: ClientTrack[], name: string) =>
    artists(out).forEach((a, i) => a === name && expect(artists(out)[i + 1]).not.toBe(name));

  test("an artist mix carries the artist's own songs from YouTube Music when Tidal has no id for them", async () => {
    searchAsks.length = 0;
    const restore = world({}, { ownYtmSeed1: darkMix }, {}, {
      search: {
        ownYtm: [
          ...own("ownYtm", 6),
          // An act whose name contains theirs, and a feature: neither is theirs.
          { title: "pathetic", artist: "ownYtm's Graveyard" },
          { title: "RUN & HIDE (feat. ownYtm)", artist: "Someone Else" },
        ],
      },
    });
    try {
      const out = await recommend(
        req([{ id: "ownYtmSeed1", source: "ytm", title: "Pretty Scars", artist: "ownYtm" }], { focusArtist: "ownytm" }),
      );
      expect(searchAsks).toContain("ownYtm");
      // A third of 12, as YouTube Music tracks, never two in a row.
      expect(focusCount(out, "ownYtm")).toBe(4);
      expect(out.filter((t) => t.artist === "ownYtm").every((t) => t.source === "ytm")).toBe(true);
      neverTwiceInARow(out, "ownYtm");
      expect(artists(out).some((a) => a.includes("Graveyard") || a === "Someone Else")).toBe(false);
    } finally {
      restore();
    }
  });

  test("an artist mix with a Tidal artist id takes the artist's top tracks, the request's id or a seed's", async () => {
    const restore = world({ "tidalOwn Seed Song": darkMix }, {}, {}, { top: { 4242: own("tidalOwn", 8) } });
    try {
      for (const ids of [{ artistId: 4242 }, { seedArtistId: 4242 }]) {
        searchAsks.length = 0;
        const out = await recommend(
          req([{ id: "tidalOwnSd1", source: "ytm", title: "Seed Song", artist: "tidalOwn", artistId: ids.seedArtistId }], {
            artistId: ids.artistId,
            focusArtist: "tidalown",
          }),
        );
        expect(focusCount(out, "tidalOwn")).toBe(4);
        expect(out.every((t) => t.source === "tidal")).toBe(true);
        neverTwiceInARow(out, "tidalOwn");
        // Tidal's list, so YouTube Music's search is never asked.
        expect(searchAsks).toEqual([]);
      }
    } finally {
      restore();
    }
  });

  test("Tidal scene expansion blends artist radio and similar artists' top tracks even when Invidious is off", async () => {
    const restore = world(
      { "ericdoa Cold Water": [{ title: "Cold Water", artist: "ericdoa", popularity: 31 }, ...scene("tr", 3)] },
      {},
      {},
      {
        artistRadios: { 7701: [{ title: "Peer Hit", artist: "glaive" }, { title: "Radio Cut", artist: "aldn" }] },
        similar: { 7701: [7702, 7703] },
        top: {
          7702: [{ title: "Peer Hit", artist: "glaive" }, { title: "Glaive Cut", artist: "glaive" }],
          7703: [{ title: "Midwxst Cut", artist: "midwxst" }],
        },
      },
    );
    invidiousEnabled.value = false;
    try {
      const out = await recommend(
        req([{ id: "coldWater01", source: "ytm", title: "Cold Water", artist: "ericdoa", artistId: 7701 }], { limit: 10 }),
      );
      expect(artists(out)).toContain("glaive");
      expect(artists(out)).toContain("aldn");
      expect(artists(out)).toContain("midwxst");
      // Consensus track in both artist radio and similar-artist top tracks rises above single-list peer cuts.
      expect(titles(out).indexOf("Peer Hit")).toBeLessThan(titles(out).indexOf("Midwxst Cut"));
    } finally {
      restore();
    }
  });

  test("the artist's own songs alone are no batch: with no radio back the route's fallback still runs", async () => {
    const restore = world({}, { ownAloneSd1: [] }, {}, { search: { ownAlone: own("ownAlone", 6) } });
    try {
      const out = await recommend(
        req([{ id: "ownAloneSd1", source: "ytm", title: "Quiet", artist: "ownAlone" }], { focusArtist: "ownalone" }),
      );
      expect(out).toEqual([]);
    } finally {
      restore();
    }
  });
});
