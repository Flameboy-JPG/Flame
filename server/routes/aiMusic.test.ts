import { describe, expect, test } from "bun:test";
import type { RadioRequest } from "../lib/recs";
import type { ClientTrack } from "../lib/tidal";
import {
  AI_DJ_LINE_MAX,
  AI_PLAYLIST_EXTRAS_MAX,
  AI_PLAYLIST_NAME_MAX,
  AI_PLAYLIST_POOL_OWN_MAX,
  buildPool,
  cleanDjLine,
  djMessages,
  djTimeOfDay,
  ensureArtistShare,
  extractJsonObject,
  findNamedArtist,
  makePlaylist,
  parseDjRequest,
  parsePicks,
  parsePlaylistAsk,
  parsePlaylistPlan,
  pickPlaylistTracks,
  type PlaylistDeps,
} from "./aiMusic";

const song = (id: number | string): ClientTrack => ({
  id,
  title: `t${id}`,
  artist: "a",
  artwork: "",
  duration: 200,
});

describe("extractJsonObject", () => {
  test("reads fenced JSON and JSON after a sentence", () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Sure! Here you go:\n{"a":1}\nEnjoy.')).toEqual({ a: 1 });
  });

  test("returns null when there is no object", () => {
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject("{broken")).toBeNull();
  });
});

describe("parsePlaylistPlan", () => {
  const reply = (tracks: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: "Night drive", description: "Neon.", tracks, ...extra });

  test("keeps valid songs, drops repeats and blanks, strips credits", () => {
    const plan = parsePlaylistPlan(
      reply([
        { artist: "The Weeknd", title: "Blinding Lights" },
        { artist: "the weeknd", title: "blinding lights" },
        { artist: "Drake", title: "One Dance (feat. Wizkid & Kyla)" },
        { artist: "", title: "x" },
        { artist: "Lorde" },
        "junk",
        null,
      ]),
      "fallback",
    );
    expect(plan?.tracks).toEqual([
      { artist: "The Weeknd", title: "Blinding Lights" },
      { artist: "Drake", title: "One Dance" },
    ]);
    expect(plan?.name).toBe("Night drive");
  });

  test("caps strings and falls back to the request for a missing name", () => {
    const long = "x".repeat(500);
    const plan = parsePlaylistPlan(reply([{ artist: long, title: long }], { name: "", description: long }), long);
    expect(plan?.name.length).toBe(AI_PLAYLIST_NAME_MAX);
    expect(plan?.description.length).toBe(140);
    expect(plan?.tracks[0].artist.length).toBe(120);
  });

  test("is null without a usable track list", () => {
    expect(parsePlaylistPlan("nope", "p")).toBeNull();
    expect(parsePlaylistPlan(JSON.stringify({ name: "x" }), "p")).toBeNull();
    expect(parsePlaylistPlan(reply([{ title: "only title" }]), "p")).toBeNull();
  });
});

describe("pickPlaylistTracks", () => {
  test("keeps model order, skips misses and repeated Tidal ids", () => {
    const picked = pickPlaylistTracks([song(1), null, song(2), song(1), song("2"), song(3)], 3);
    expect(picked.map((t) => t.id)).toEqual([1, 2, 3]);
  });

  test("stops at the cap", () => {
    expect(pickPlaylistTracks([song(1), song(2), song(3)], 2)).toHaveLength(2);
  });
});

// Songs by one artist: "<artist> Song <i>", ids "<artist>-<i>".
const by = (artist: string, n: number, from = 0): ClientTrack[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${artist}-${from + i}`,
    title: `${artist} Song ${from + i}`,
    artist,
    artwork: "",
    duration: 200,
  }));
const names = (tracks: ClientTrack[]) => tracks.map((t) => t.artist);

describe("parsePlaylistAsk", () => {
  test("reads the artists, songs and vibe a request names", () => {
    const ask = parsePlaylistAsk(
      'Sure:\n{"artists": ["Jiinzo", " JIINZO ", "", 4, "Deftones", "Amira Elfeky", "Torturedskin", "Julia Wolf"], "songs": [{"artist": "Jiinzo", "title": "Pretty Scars"}, {"title": "no artist"}], "vibe": "dark, late night"}',
    );
    expect(ask).toEqual({
      artists: ["Jiinzo", "Deftones", "Amira Elfeky", "Torturedskin"],
      songs: [{ artist: "Jiinzo", title: "Pretty Scars" }],
      vibe: "dark, late night",
    });
  });

  test("empty lists for a request that names nothing, null for a reply with no object", () => {
    expect(parsePlaylistAsk('{"vibe": "rainy"}')).toEqual({ artists: [], songs: [], vibe: "rainy" });
    expect(parsePlaylistAsk("I can't help with that.")).toBeNull();
  });
});

describe("findNamedArtist", () => {
  const deps = (o: Partial<PlaylistDeps>) => ({ ...fakeDeps().deps, ...o });

  test("an exact name on Tidal, whatever its case, and not a near miss ahead of it", async () => {
    const found = await findNamedArtist(
      "jiinzo",
      deps({ searchArtists: async () => [{ id: 7, name: "Jiinzo's Graveyard" }, { id: 8, name: "JIINZO" }] }),
    );
    expect(found).toMatchObject({ name: "JIINZO", key: "jiinzo", tidalId: 8 });
  });

  test("near misses only, on Tidal and nowhere else, are nobody", async () => {
    const near = async () => [
      { id: 7, name: "Jiinzo's Graveyard" },
      { id: 9, name: "Jiinz" },
      { id: 10, name: "Jiinzo Bros" },
    ];
    expect(await findNamedArtist("Jiinzo", deps({ searchArtists: near }))).toBeNull();
  });

  test("an artist only YouTube Music has, even when Tidal's search fails", async () => {
    const found = await findNamedArtist(
      "Jiinzo",
      deps({
        searchArtists: async () => Promise.reject(new Error("Tidal down")),
        artistYtmSongs: async () => by("Jiinzo", 3),
      }),
    );
    expect(found).toMatchObject({ name: "Jiinzo", key: "jiinzo", tidalId: undefined });
    expect(found?.songs).toHaveLength(3);
  });
});

describe("parsePicks", () => {
  const pool = by("p", 5);

  test("numbers are pool songs in the model's order; off-list numbers and repeats are dropped", () => {
    const picks = parsePicks(
      JSON.stringify({
        name: "Dark",
        tracks: [3, 1, 99, 0, -1, 3, "2", 2.5, { artist: "New", title: "Song" }, { artist: "p", title: "p Song 4" }, null, "junk", 1],
      }),
      pool,
      "fallback",
    );
    expect(picks?.name).toBe("Dark");
    expect(picks?.entries).toEqual([pool[2], pool[0], pool[1], { artist: "New", title: "Song" }, pool[4]]);
  });

  test("songs added beside the picks are capped", () => {
    const extras = Array.from({ length: 12 }, (_, i) => ({ artist: "x", title: `Extra ${i}` }));
    const picks = parsePicks(JSON.stringify({ tracks: [...extras, 1] }), pool, "fallback");
    expect(picks?.entries).toHaveLength(AI_PLAYLIST_EXTRAS_MAX + 1);
    expect(picks?.name).toBe("fallback");
  });

  test("null without a usable track list", () => {
    expect(parsePicks("nope", pool, "p")).toBeNull();
    expect(parsePicks(JSON.stringify({ tracks: [42, "x"] }), pool, "p")).toBeNull();
  });
});

describe("ensureArtistShare", () => {
  const keys = new Set(["jiinzo"]);

  test("tops the named artist up to a third from the pool, same length, spread out", () => {
    const tracks = by("other", 9);
    const out = ensureArtistShare(tracks, [...by("x", 2), ...by("Jiinzo", 5)], keys);
    expect(out).toHaveLength(9);
    expect(names(out).filter((a) => a === "Jiinzo")).toHaveLength(3);
    // The last songs by others made way, and the added ones are not bunched.
    expect(out.some((t) => t.id === "other-8" || t.id === "other-7" || t.id === "other-6")).toBe(false);
    expect(names(out).slice(0, 4)).toContain("Jiinzo");
    expect(names(out).at(-1)).not.toBe("Jiinzo");
  });

  test("a third already, a feature counting, leaves the list alone", () => {
    const tracks = [...by("other", 6), { ...by("Someone", 1)[0], artist: "Someone, Jiinzo" }, ...by("Jiinzo", 2)];
    expect(ensureArtistShare(tracks, by("Jiinzo", 5, 10), keys)).toBe(tracks);
  });

  test("short of their songs in the pool, it adds what there is", () => {
    const out = ensureArtistShare(by("other", 9), by("Jiinzo", 1), keys);
    expect(names(out).filter((a) => a === "Jiinzo")).toHaveLength(1);
  });
});

describe("buildPool", () => {
  test("named songs, then the artists' own in turns, then the related, once each and capped", () => {
    const pool = buildPool(by("Named", 1), [by("A", 40), by("B", 2)], [[...by("A", 1), ...by("R", 50)]]);
    expect(names(pool).slice(0, 5)).toEqual(["Named", "A", "B", "A", "B"]);
    expect(names(pool.slice(0, AI_PLAYLIST_POOL_OWN_MAX)).every((a) => a !== "R")).toBe(true);
    expect(pool.slice(AI_PLAYLIST_POOL_OWN_MAX).every((t) => t.artist === "R")).toBe(true);
    expect(new Set(pool.map((t) => t.id)).size).toBe(pool.length);
    expect(pool).toHaveLength(60);
  });
});

// A model and catalogue that answer from the test. The model's reading of the
// request is `extract` (thrown when an Error); its playlist is `answer(user)`.
function fakeDeps(o: { extract?: string | Error; answer?: (user: string, system: string) => string } = {}) {
  const calls: { system: string; user: string }[] = [];
  const radios: RadioRequest[] = [];
  const deps: PlaylistDeps = {
    chat: async (messages, opt) => {
      const system = String(messages[0].content);
      const user = String(messages[1].content);
      calls.push({ system, user });
      if (opt.temperature === 0) {
        if (o.extract instanceof Error) throw o.extract;
        return o.extract ?? '{"artists": [], "songs": [], "vibe": ""}';
      }
      if (!o.answer) throw new Error("no answer");
      return o.answer(user, system);
    },
    searchArtists: async () => [],
    topTracks: async () => [],
    artistYtmSongs: async () => [],
    searchYtm: async () => [],
    resolveTidal: async () => null,
    radio: async (req) => {
      radios.push(req);
      return [];
    },
  };
  return { deps, calls, radios };
}

/** The numbers of the pool's songs, from the list the model is shown. */
const listed = (user: string) => [...user.matchAll(/^(\d+)\. (.*) — (.*)$/gm)].map((m) => ({ n: Number(m[1]), artist: m[3] }));
const related = ["Torturedskin", "Deftones", "Amira Elfeky", "Amotti", "Julia Wolf"].flatMap((a) => by(a, 4));

describe("makePlaylist", () => {
  test("an artist the model doesn't know is looked up, and the playlist is picked from their songs and related ones", async () => {
    const { deps, calls, radios } = fakeDeps({
      extract: '{"artists": ["Jiinzo"], "songs": [], "vibe": "dark"}',
      // Every song but the artist's own: the third is made up from the pool.
      answer: (user) =>
        JSON.stringify({
          name: "Pretty Scars",
          tracks: listed(user)
            .filter((s) => s.artist !== "Jiinzo")
            .map((s) => s.n)
            .slice(0, 25),
        }),
    });
    deps.searchArtists = async (q) => (q === "Jiinzo" ? [{ id: 46922523, name: "Jiinzo" }] : []);
    deps.topTracks = async (id) => (id === 46922523 ? by("Jiinzo", 10) : []);
    deps.artistYtmSongs = async () => [...by("Jiinzo", 1), ...by("Jiinzo", 3, 20)];
    deps.radio = async (req) => {
      radios.push(req);
      return related;
    };
    const made = await makePlaylist("jiinzo", ["Nirvana", "Soundgarden"], deps);
    const tracks = made.kind === "made" ? made.tracks : [];
    expect(made).toMatchObject({ kind: "made", name: "Pretty Scars" });
    expect(tracks).toHaveLength(20);
    expect(names(tracks).filter((a) => a === "Jiinzo").length).toBeGreaterThanOrEqual(Math.ceil(20 / 3));
    // Tidal's top tracks and YouTube Music's songs, one copy of Jiinzo Song 0.
    const shown = listed(calls[1].user);
    expect(shown.filter((s) => s.artist === "Jiinzo")).toHaveLength(13);
    expect(calls[1].user).toContain("Artists it names: Jiinzo");
    expect(calls[1].user).toContain("Vibe: dark");
    // The radio is the artist's mix, from their top songs.
    expect(radios).toMatchObject([{ artistId: 46922523, focusArtist: "jiinzo", favorArtists: [] }]);
    expect(radios[0].seeds.map((s) => s.id)).toEqual(["Jiinzo-0", "Jiinzo-1", "Jiinzo-2"]);
    // The listener's taste never reaches a request that names an artist.
    expect(calls.some((c) => c.user.includes("Nirvana"))).toBe(false);
  });

  test("songs the model adds are found on Tidal, else on YouTube Music under the same artist and title", async () => {
    const { deps } = fakeDeps({
      extract: '{"artists": ["Jiinzo"], "songs": [], "vibe": ""}',
      answer: () =>
        JSON.stringify({
          tracks: [
            1,
            { artist: "Deftones", title: "Change (In the House of Flies)" },
            { artist: "Amotti", title: "Deep Cut" },
            { artist: "Ghost Band", title: "Made Up" },
            2,
          ],
        }),
    });
    deps.artistYtmSongs = async () => by("Jiinzo", 3);
    deps.resolveTidal = async (artist, title) => (artist === "Deftones" ? { ...by("Deftones", 1)[0], title } : null);
    deps.searchYtm = async (q) =>
      q === "Amotti Deep Cut"
        ? [
            { ...by("Cover Guy", 1)[0], title: "Deep Cut" },
            { ...by("Amotti", 1)[0], id: "amottiVid01", title: "Deep Cut (Official Audio)" },
          ]
        : [{ ...by("Ghost Band", 1)[0], title: "Something Else" }];
    const made = await makePlaylist("jiinzo", [], deps);
    const tracks = made.kind === "made" ? made.tracks : [];
    expect(tracks.map((t) => t.id)).toEqual(["Jiinzo-0", "Deftones-0", "amottiVid01", "Jiinzo-1"]);
  });

  test("when the model can't read the request, an artist it spells out is still found; anything else is made from memory", async () => {
    const { deps, calls } = fakeDeps({
      extract: new Error("timed out"),
      answer: (user, system) =>
        system.includes("numbered list")
          ? JSON.stringify({ tracks: listed(user).map((s) => s.n) })
          : JSON.stringify({ name: "Rain", tracks: [{ artist: "A", title: "One" }] }),
    });
    deps.searchArtists = async (q) =>
      ({
        "jiinzo for a rainy night": [
          { id: 2, name: "Jiinzo's Graveyard" },
          { id: 1, name: "Jiinzo" },
          { id: 3, name: "Rainy Day" },
        ],
        Jiinzo: [{ id: 1, name: "Jiinzo" }],
      })[q] ?? [];
    deps.topTracks = async () => by("Jiinzo", 6);
    deps.resolveTidal = async (artist, title) => ({ ...by(artist, 1)[0], title });

    const found = await makePlaylist("jiinzo for a rainy night", [], deps);
    expect(found.kind === "made" && names(found.tracks)).toEqual(Array(6).fill("Jiinzo"));
    expect(calls[1].user).toContain("Artists it names: Jiinzo\n");

    calls.length = 0;
    const vague = await makePlaylist("songs for a rainy night", ["Lorde"], deps);
    expect(vague).toMatchObject({ kind: "made", name: "Rain", tracks: [{ artist: "A", title: "One" }] });
    // From memory, the listener's favourites are the soft context they always were.
    expect(calls[1].system).toContain("exactly 35");
    expect(calls[1].user).toContain("lean on only when the request is vague: Lorde");
  });

  test("a model that fails on the playlist is unreachable; a reply with nothing usable is unusable", async () => {
    const down = fakeDeps({ extract: '{"artists": []}' });
    expect(await makePlaylist("anything", [], down.deps)).toEqual({ kind: "unreachable" });
    const junk = fakeDeps({ answer: () => "Sorry, I can't." });
    expect(await makePlaylist("anything", [], junk.deps)).toEqual({ kind: "unusable" });
  });
});

describe("djTimeOfDay", () => {
  test("splits the day", () => {
    expect(djTimeOfDay(5)).toBe("morning");
    expect(djTimeOfDay(11)).toBe("morning");
    expect(djTimeOfDay(12)).toBe("afternoon");
    expect(djTimeOfDay(17)).toBe("evening");
    expect(djTimeOfDay(22)).toBe("late night");
    expect(djTimeOfDay(0)).toBe("late night");
    expect(djTimeOfDay(4)).toBe("late night");
  });
});

describe("cleanDjLine", () => {
  test("strips wrapping quotes, markdown, emoji, hashtags and brackets", () => {
    expect(cleanDjLine('"**Alright**, here\'s _Dua Lipa_ 🎶 #vibes [pause] for you."')).toBe(
      "Alright, here's Dua Lipa for you.",
    );
  });

  test("makes it one line", () => {
    expect(cleanDjLine("Hey there.\n\n  Next up:   a  classic.")).toBe("Hey there. Next up: a classic.");
  });

  test("cuts a long line at a sentence end", () => {
    const first = "This is the first sentence and it goes on for a good while.";
    const out = cleanDjLine(`${first} ${"word ".repeat(80)}`);
    expect(out).toBe(first);
    expect(out.length).toBeLessThanOrEqual(AI_DJ_LINE_MAX);
  });

  test("cuts a long line with no sentence end at a word", () => {
    const out = cleanDjLine("word ".repeat(80));
    expect(out.length).toBeLessThanOrEqual(AI_DJ_LINE_MAX);
    expect(out.endsWith("word.")).toBe(true);
  });

  test("is empty when nothing is left", () => {
    expect(cleanDjLine('  "" ')).toBe("");
    expect(cleanDjLine("🎶 [music]")).toBe("");
  });
});

describe("parseDjRequest", () => {
  const ok = {
    segment: { kind: "spotlight", artist: " Lorde " },
    tracks: [{ title: "Royals", artist: "Lorde" }],
    prev: { title: "Ribs", artist: "Lorde" },
    localHour: 21,
    first: true,
  };

  test("accepts a valid request and trims", () => {
    expect(parseDjRequest(ok)).toEqual({
      segment: { kind: "spotlight", artist: "Lorde" },
      tracks: [{ title: "Royals", artist: "Lorde" }],
      prev: { title: "Ribs", artist: "Lorde" },
      localHour: 21,
      first: true,
    });
  });

  test("rejects bad shapes", () => {
    const track = { title: "t", artist: "a" };
    expect(parseDjRequest(null)).toBeNull();
    expect(parseDjRequest({ ...ok, segment: { kind: "party" } })).toBeNull();
    expect(parseDjRequest({ ...ok, tracks: [] })).toBeNull();
    expect(parseDjRequest({ ...ok, tracks: Array(6).fill(track) })).toBeNull();
    expect(parseDjRequest({ ...ok, tracks: [{ title: "x".repeat(201), artist: "a" }] })).toBeNull();
    expect(parseDjRequest({ ...ok, prev: { title: 1 } })).toBeNull();
    expect(parseDjRequest({ ...ok, localHour: 24 })).toBeNull();
    expect(parseDjRequest({ ...ok, localHour: 3.5 })).toBeNull();
    expect(parseDjRequest({ ...ok, segment: { kind: "rotation", artist: "x".repeat(201) } })).toBeNull();
  });

  test("prev is optional and first defaults to false", () => {
    const req = parseDjRequest({ ...ok, prev: undefined, first: undefined });
    expect(req?.prev).toBeUndefined();
    expect(req?.first).toBe(false);
  });
});

describe("djMessages", () => {
  const req = parseDjRequest({
    segment: { kind: "discover" },
    tracks: [{ title: "Royals", artist: "Lorde" }],
    localHour: 23,
    first: true,
  })!;
  const user = (r: typeof req, name = "sam") => String(djMessages(r, name)[1].content);

  test("greets by username only on the first line of a session", () => {
    expect(user(req)).toContain("greet the listener by their username, sam");
    const later = user({ ...req, first: false });
    expect(later).toContain("do not greet");
    expect(later).not.toContain("sam");
  });

  test("carries the time of day and the songs", () => {
    expect(user(req)).toContain("late night");
    expect(user(req)).toContain('"Royals" by Lorde');
  });
});
