import { afterAll, expect, test } from "bun:test";
import { randomBytes } from "crypto";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { db } from "../data/db";
import { users } from "../data/schema";
import { PLAY_TICKET_TTL_SECONDS, createAccessToken, createPlayTicket, verifyPlayTicket } from "../lib/auth";
import { invalidateUser } from "../lib/userCache";
import { clearMonochromeTracksCache } from "../lib/monochromeTracks";
import { PLAY_TICKET_PARAM, browseRows, lookupTidalAlbum, lookupTidalArtist, musicRoutes, uniqueReleases } from "./music";

const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.fetch = realFetch;
});

const tidalTrack = (id: number, title: string, artist = "Band") => ({
  id,
  title,
  duration: 200,
  explicit: false,
  isrc: "X",
  artists: [{ id: 2, name: artist }],
  album: { id: 3, title: "Album", cover: "a-b" },
});

/** Answers the Tidal token request, then hands every other request's path
 * (with any TIDAL_PROXY prefix dropped) to `route`; undefined is a 404. */
function mockTidal(route: (path: string, url: URL) => unknown): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });
    const path = url.pathname.replace(/^.*?(?=\/v1\/)/, "");
    seen.push(`${path}${url.search}`);
    const body = await route(path, url);
    return body === undefined ? new Response("nope", { status: 404 }) : Response.json(body);
  }) as typeof fetch;
  return seen;
}

async function app() {
  const server = Fastify();
  await server.register(musicRoutes);
  return server;
}

test("browse rows come from Tidal playlists; a failed row is empty and the set is asked for again", async () => {
  let failRock = true;
  let playlistCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("https://auth.tidal.com")) return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.includes("/featured/new/albums"))
      return Response.json({ items: [{ id: 9, title: "New LP", artists: [{ id: 2, name: "Band" }], cover: "c-d" }] });
    playlistCalls++;
    if (failRock && url.includes("/playlists/94fe2b9b")) return new Response("down", { status: 503 });
    return Response.json({
      items: [{ id: 1, title: "Song", duration: 200, explicit: false, isrc: "X", artists: [{ id: 2, name: "Band" }], album: { id: 3, title: "Album", cover: "a-b" } }],
    });
  }) as typeof fetch;
  try {
    const first = await browseRows();
    expect(first.rows.rock).toEqual([]);
    expect(first.rows.hits[0]).toMatchObject({ id: 1, title: "Song", artist: "Band", albumId: 3, source: "tidal" });
    expect(first.albums).toEqual([expect.objectContaining({ id: 9, title: "New LP", artist: { id: 2, name: "Band" } })]);
    failRock = false;
    expect((await browseRows()).rows.rock).toHaveLength(1);
    const calls = playlistCalls;
    await browseRows();
    expect(playlistCalls).toBe(calls);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("an album page lists every track across pages and leaves out music videos", async () => {
  mockTidal((path, url) => {
    if (path === "/v1/albums/77")
      return { id: 77, title: "LP", artist: { id: 2, name: "Band" }, numberOfTracks: 150, type: "ALBUM", cover: "a-b" };
    if (path === "/v1/albums/77/items") {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const n = offset === 0 ? 100 : 50;
      const items = Array.from({ length: n }, (_, i) => ({ type: "track", item: tidalTrack(offset + i + 1, `T${offset + i + 1}`) }));
      if (offset === 0) items[1] = { type: "video", item: tidalTrack(9999, "Video") };
      return { items, totalNumberOfItems: 150 };
    }
  });
  const server = await app();
  const res = await server.inject({ method: "GET", url: "/api/music/album/77" });
  expect(res.statusCode).toBe(200);
  const { album, tracks } = res.json();
  expect(album).toMatchObject({ id: 77, title: "LP", artist: { id: 2, name: "Band" }, type: "ALBUM" });
  expect(tracks).toHaveLength(149);
  expect(tracks.some((t: { title: string }) => t.title === "Video")).toBe(false);
  expect(tracks.at(-1)).toMatchObject({ id: 150, albumId: 3, source: "tidal" });
});

test("album and artist ids must be numeric, and nothing is fetched for a bad one", async () => {
  const seen = mockTidal(() => ({}));
  const server = await app();
  for (const url of ["/api/music/album/abc", "/api/music/album/1%2F..%2Fx", "/api/music/artist/12a", "/api/music/album/1x/similar"])
    expect((await server.inject({ method: "GET", url })).statusCode).toBe(400);
  expect(seen).toEqual([]);
});

test("an artist page has albums and EPs newest first, one per edition, and top tracks", async () => {
  mockTidal((path, url) => {
    if (path === "/v1/artists/2") return { id: 2, name: "Band", picture: "p-q" };
    if (path === "/v1/artists/2/albums" && url.searchParams.get("filter") === "EPSANDSINGLES")
      return { items: [{ id: 20, title: "Single", type: "SINGLE", releaseDate: "2025-01-01", artist: { id: 2, name: "Band" } }] };
    if (path === "/v1/artists/2/albums")
      return {
        items: [
          { id: 10, title: "Old LP", releaseDate: "2019-01-01", artist: { id: 2, name: "Band" } },
          { id: 11, title: "New LP", releaseDate: "2024-01-01", artist: { id: 2, name: "Band" } },
          { id: 12, title: "New LP", releaseDate: "2024-01-01", artist: { id: 2, name: "Band" } },
        ],
      };
    if (path === "/v1/artists/2/toptracks") return { items: [tidalTrack(1, "Hit")] };
  });
  const res = await (await app()).inject({ method: "GET", url: "/api/music/artist/2" });
  expect(res.statusCode).toBe(200);
  const page = res.json();
  expect(page.artist).toMatchObject({ id: 2, name: "Band" });
  expect(page.albums.map((a: { id: number }) => a.id)).toEqual([11, 10]);
  expect(page.eps.map((a: { id: number }) => a.id)).toEqual([20]);
  expect(page.tracks[0]).toMatchObject({ id: 1, title: "Hit" });
});

test("a single with no similar albums shows the artist's other releases", async () => {
  mockTidal((path) => {
    if (path === "/v1/albums/5/similar") return undefined;
    if (path === "/v1/albums/5") return { id: 5, title: "Espresso", artist: { id: 2, name: "Band" } };
    if (path === "/v1/artists/2/albums") return { items: [{ id: 6, title: "LP", artist: { id: 2, name: "Band" } }] };
    if (path.startsWith("/v1/artists/2/albums")) return { items: [] };
  });
  const res = await (await app()).inject({ method: "GET", url: "/api/music/album/5/similar" });
  expect(res.json().albums.map((a: { id: number }) => a.id)).toEqual([6]);
});

test("when api.tidal.com fails the album page comes from a hifi mirror", async () => {
  mockTidal((path) => {
    if (path === "/album/") return { data: { id: 78, title: "Mirror LP", numberOfTracks: 1, items: [{ item: tidalTrack(1, "Song") }] } };
    if (path.startsWith("/v1/")) return undefined;
  });
  const res = await (await app()).inject({ method: "GET", url: "/api/music/album/78" });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ album: { id: 78, title: "Mirror LP" }, tracks: [{ id: 1, title: "Song" }] });
});

test("search results carry Tidal albums and artists whatever the track source", async () => {
  mockTidal((path) => {
    if (path === "/v1/search/tracks") return { items: [tidalTrack(1, "Song")] };
    if (path === "/v1/search")
      return {
        albums: { items: [{ id: 30, title: "LP", artists: [{ id: 2, name: "Band" }] }] },
        artists: { items: [{ id: 2, name: "Band" }] },
      };
  });
  const res = await (await app()).inject({ method: "GET", url: "/api/music/search?q=band&limit=5&source=tidal" });
  expect(res.json()).toMatchObject({ items: [{ id: 1 }], albums: [{ id: 30, title: "LP" }], artists: [{ id: 2, name: "Band" }] });
});

test("an album is found by name: exact title and artist, then an edition, never another artist's", async () => {
  mockTidal((path, url) => {
    if (path !== "/v1/search/albums") return undefined;
    const q = url.searchParams.get("query") ?? "";
    if (q.includes("NewJeans"))
      return { items: [{ id: 5, title: "뉴진스", artists: [{ name: "NewJeans" }] }, { id: 6, title: "다른", artists: [{ name: "NewJeans" }] }] };
    return {
      items: [
        { id: 1, title: "Greatest Hits", artist: { name: "Other" } },
        { id: 2, title: "Greatest Hits", artists: [{ name: "Queen" }] },
        { id: 3, title: "A Night at the Opera (Deluxe Edition)", artists: [{ name: "Queen" }] },
      ],
    };
  });
  expect(await lookupTidalAlbum("Queen", "Greatest Hits")).toBe(2);
  expect(await lookupTidalAlbum("Queen, David Bowie", "Greatest Hits")).toBe(2);
  expect(await lookupTidalAlbum("Queen", "A Night at the Opera")).toBe(3);
  expect(await lookupTidalAlbum("Nobody", "Greatest Hits")).toBeNull();
  expect(await lookupTidalAlbum("", "Greatest Hits")).toBe(1);
  // "Unknown" is a missing artist, not an artist called Unknown.
  expect(await lookupTidalAlbum("Unknown", "Greatest Hits")).toBe(1);
  // Hangul normalises to nothing; that must not match the first album.
  expect(await lookupTidalAlbum("NewJeans", "다른")).toBe(6);
});

test("album editions collapse to one, the explicit stereo one, in the first edition's place", () => {
  const a = (id: number, title: string, extra: object = {}) => ({
    id,
    title,
    releaseDate: "2022-07-15",
    artist: { id: 1, name: "Band" },
    ...extra,
  });
  const out = uniqueReleases([
    a(1, "emails i can’t send", { audioModes: ["DOLBY_ATMOS"] }),
    a(2, "Other LP"),
    a(3, "emails i can't send", { explicit: true, audioModes: ["STEREO"] }),
    a(4, "emails i can't send", { audioModes: ["STEREO"] }),
    // Same title, different release: a second "Greatest Hits" is its own album.
    a(5, "Greatest Hits", { releaseDate: "1981-10-26" }),
    a(6, "Greatest Hits", { releaseDate: "1991-10-28" }),
    a(7, "Other LP", { artist: { id: 9, name: "Other Band" } }),
  ]);
  expect(out.map((x) => x.id)).toEqual([3, 2, 5, 6, 7]);
});

test("an album page is asked of Tidal once and then cached, but a failure is asked again", async () => {
  let up = false;
  const seen = mockTidal((path) => {
    if (!up) return undefined;
    if (path === "/v1/albums/88") return { id: 88, title: "Cached", artist: { id: 2, name: "Band" } };
    if (path === "/v1/albums/88/items") return { items: [{ type: "track", item: tidalTrack(1, "A") }], totalNumberOfItems: 1 };
  });
  const server = await app();
  expect((await server.inject({ method: "GET", url: "/api/music/album/88" })).statusCode).not.toBe(200);
  up = true;
  for (let i = 0; i < 3; i++) expect((await server.inject({ method: "GET", url: "/api/music/album/88" })).statusCode).toBe(200);
  // Two failed calls, then the two that answered; nothing after that.
  expect(seen.filter((p) => p.startsWith("/v1/albums/88"))).toHaveLength(4);
});

test("artist names are tried whole before they are split", async () => {
  mockTidal((path, url) => {
    if (path !== "/v1/search/artists") return undefined;
    const q = url.searchParams.get("query");
    const all = [
      { id: 1, name: "Tyler, The Creator" },
      { id: 2, name: "Tyler" },
      { id: 3, name: "Lil Nas X" },
      { id: 4, name: "X Ambassadors" },
      { id: 5, name: "Drake" },
    ];
    return { items: all.filter((a) => a.name.toLowerCase().includes((q ?? "").toLowerCase().split(",")[0])) };
  });
  expect(await lookupTidalArtist("Tyler, The Creator")).toBe(1);
  expect(await lookupTidalArtist("Lil Nas X")).toBe(3);
  expect(await lookupTidalArtist("X Ambassadors")).toBe(4);
  expect(await lookupTidalArtist("Drake, 21 Savage")).toBe(5);
  expect(await lookupTidalArtist("Unknown")).toBeNull();
});

test("a Tidal error on similar albums is not cached as the artist fallback", async () => {
  let similarStatus = 503;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });
    const path = url.pathname.replace(/^.*?(?=\/v1\/)/, "");
    if (path === "/v1/albums/41/similar") return new Response("x", { status: similarStatus });
    if (path === "/v1/albums/41") return Response.json({ id: 41, title: "Single", artist: { id: 2, name: "Band" } });
    if (path === "/v1/artists/2/albums") return Response.json({ items: [{ id: 42, title: "LP", artist: { id: 2, name: "Band" } }] });
    return new Response("nope", { status: 404 });
  }) as typeof fetch;
  const server = await app();
  expect((await server.inject({ method: "GET", url: "/api/music/album/41/similar" })).json().albums).toEqual([]);
  similarStatus = 404;
  expect((await server.inject({ method: "GET", url: "/api/music/album/41/similar" })).json().albums.map((a: { id: number }) => a.id)).toEqual([42]);
});

test("concurrent requests for one album share one Tidal request", async () => {
  const seen = mockTidal((path) => {
    if (path === "/v1/albums/55") return { id: 55, title: "Shared", artist: { id: 2, name: "Band" } };
    if (path === "/v1/albums/55/items") return { items: [{ type: "track", item: tidalTrack(1, "A") }], totalNumberOfItems: 1 };
  });
  const server = await app();
  const res = await Promise.all([1, 2, 3].map(() => server.inject({ method: "GET", url: "/api/music/album/55" })));
  expect(res.map((r) => r.statusCode)).toEqual([200, 200, 200]);
  expect(seen.filter((p) => p.startsWith("/v1/albums/55"))).toHaveLength(2);
});

test("a search is not held up by a Tidal catalog that doesn't answer", async () => {
  mockTidal((path) => {
    if (path === "/v1/search/tracks") return { items: [tidalTrack(1, "Song")] };
    if (path === "/v1/search") return new Promise(() => {});
  });
  const t = Date.now();
  const res = await (await app()).inject({ method: "GET", url: "/api/music/search?q=slow+catalog&limit=5&source=tidal" });
  expect(Date.now() - t).toBeLessThan(3500);
  expect(res.json()).toMatchObject({ items: [{ id: 1 }], albums: [], artists: [] });
});

test("the routes that hand out audio need a sign-in or a play ticket; browsing does not", async () => {
  const server = await app();
  for (const url of ["/api/music/stream?id=1", "/api/music/track?id=1", "/api/music/manifest?id=1", "/api/music/ytm/audio/dQw4w9WgXcQ"]) {
    const res = await server.inject({ method: "GET", url });
    expect(res.statusCode).toBe(401);
    expect(res.body).toBe(JSON.stringify({ error: "Sign in to play music." }));
  }
  expect((await server.inject({ method: "GET", url: "/api/music/search?q=" })).statusCode).toBe(200);

  // Past the gate each route goes on to refuse the request for its own
  // reason, before anything upstream is asked.
  const k = `${PLAY_TICKET_PARAM}=${createPlayTicket("user-1")}`;
  for (const url of [`/api/music/stream?${k}`, `/api/music/track?${k}`, `/api/music/manifest?${k}`, `/api/music/ytm/audio/nope?${k}`])
    expect((await server.inject({ method: "GET", url })).statusCode).toBe(400);

  // An expired ticket, and a session token where the ticket goes: a session
  // is only ever taken from the header.
  for (const bad of [createPlayTicket("user-1", -1), createAccessToken("user-1", "someone"), "x"])
    expect((await server.inject({ method: "GET", url: `/api/music/stream?${PLAY_TICKET_PARAM}=${bad}` })).statusCode).toBe(401);
});

test("a ticket is issued to a signed-in listener only, and their session opens the same routes", async () => {
  const server = await app();
  expect((await server.inject({ method: "GET", url: "/api/music/ticket" })).statusCode).toBe(401);

  const id = `music-test-${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  await db.insert(users).values({
    id,
    username: `mt_${randomBytes(6).toString("hex")}`,
    passwordHash: "unused",
    display: "Music Test User",
    pfp: "",
    badges: "[]",
    createdAt: now,
    updatedAt: now,
  });
  try {
    const headers = { authorization: `Bearer ${createAccessToken(id, "someone")}` };
    const res = await server.inject({ method: "GET", url: "/api/music/ticket", headers });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { ticket, expiresIn } = res.json();
    expect(verifyPlayTicket(ticket)).toBe(id);
    expect(expiresIn).toBe(PLAY_TICKET_TTL_SECONDS);
    // The ticket is no session: it cannot fetch the next ticket.
    const reuse = await server.inject({ method: "GET", url: "/api/music/ticket", headers: { authorization: `Bearer ${ticket}` } });
    expect(reuse.statusCode).toBe(401);

    expect((await server.inject({ method: "GET", url: `/api/music/stream?${PLAY_TICKET_PARAM}=${ticket}` })).statusCode).toBe(400);
    expect((await server.inject({ method: "GET", url: "/api/music/stream", headers })).statusCode).toBe(400);
  } finally {
    await db.delete(users).where(eq(users.id, id));
    invalidateUser(id);
  }
});

test("monochrome is the primary streamer (using Tidal ISRC lookup for bare ids) and hides loopback proxy URLs on /track", async () => {
  const prevBase = process.env.MONOCHROME_TRACKS_URL;
  process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
  clearMonochromeTracksCache();
  let streamHits = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.pathname === "/v1/tracks/998877") {
      return Response.json({
        ...tidalTrack(998877, "Blinding Lights", "The Weeknd"),
        isrc: "USUG11904206",
      });
    }
    if (url.origin + url.pathname === "http://127.0.0.1:7011/search/tracks") {
      return Response.json({
        tracks: [
          {
            trackId: "154014286732070912",
            title: "Blinding Lights",
            artistNames: ["The Weeknd"],
            duration: 200040,
            isrc: "USUG11904206",
            playable: true,
          },
        ],
      });
    }
    if (url.origin + url.pathname === "http://127.0.0.1:7011/track/154014286732070912") {
      streamHits++;
      return new Response(new Uint8Array([0x66, 0x4c, 0x61, 0x43]), {
        status: 206,
        headers: {
          "content-type": "application/octet-stream",
          "content-range": "bytes 0-3/4",
          "content-length": "4",
          "accept-ranges": "bytes",
        },
      });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  try {
    const server = await app();
    const k = `${PLAY_TICKET_PARAM}=${createPlayTicket("user-1")}`;
    const res = await server.inject({ method: "GET", url: `/api/music/track?id=998877&source=tidal&${k}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      url: "/api/music/stream?id=154014286732070912&source=monochrome",
      mimeType: "audio/flac",
      source: "monochrome",
    });
    expect(streamHits).toBe(1);
  } finally {
    clearMonochromeTracksCache();
    if (prevBase === undefined) delete process.env.MONOCHROME_TRACKS_URL;
    else process.env.MONOCHROME_TRACKS_URL = prevBase;
  }
});

test("Tidal tracks fall back to the base64 manifest when monochrome has no match, and legacy ytm tracks resolve by name", async () => {
  clearMonochromeTracksCache();
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
  const audioUrl = "https://amz-pr-fa.audio.tidal.com/test-track.mp4?token=1";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.pathname === "/search/tracks") {
      return Response.json({ tracks: [] });
    }
    if (url.pathname === "/v1/tracks/1550546") {
      return Response.json(tidalTrack(1550546, "One More Time", "Daft Punk"));
    }
    if (url.pathname === "/v1/search") {
      return Response.json({ albums: { items: [] }, artists: { items: [] }, tracks: { items: [] } });
    }
    if (url.pathname === "/v1/search/tracks") {
      return Response.json({ items: [tidalTrack(1550546, "One More Time", "Daft Punk")] });
    }
    if (url.pathname === "/track/") {
      const id = url.searchParams.get("id");
      if (id === "1550546") {
        return Response.json({
          version: "2.9",
          data: {
            trackId: 1550546,
            assetPresentation: "FULL",
            audioQuality: "HIGH",
            manifestMimeType: "application/vnd.tidal.bts",
            manifest: b64({
              mimeType: "audio/mp4",
              codecs: "mp4a.40.2",
              encryptionType: "NONE",
              urls: [audioUrl],
            }),
          },
        });
      }
      return new Response("not found", { status: 404 });
    }
    if (String(input) === audioUrl) {
      return new Response(new Uint8Array([0, 1]), {
        status: 206,
        headers: { "content-type": "audio/mp4", "content-range": "bytes 0-1/4000000" },
      });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  const server = await app();
  const k = `${PLAY_TICKET_PARAM}=${createPlayTicket("user-1")}`;

  // Direct Tidal track id (falls back to Tidal stream after monochrome miss)
  const direct = await server.inject({ method: "GET", url: `/api/music/track?id=1550546&source=tidal&${k}` });
  expect(direct.statusCode).toBe(200);
  expect(direct.json()).toEqual({ url: audioUrl, mimeType: "audio/mp4", source: "tidal" });

  // Legacy ytm track resolves by artist + title to Tidal
  const legacy = await server.inject({
    method: "GET",
    url: `/api/music/track?id=FGBhQbmPwH8&source=ytm&artist=Daft+Punk&title=One+More+Time&duration=200&${k}`,
  });
  expect(legacy.statusCode).toBe(200);
  expect(legacy.json()).toEqual({ url: audioUrl, mimeType: "audio/mp4", source: "tidal" });

  // Old clients asking for source=ytm search get Tidal results without hitting Invidious
  const search = await server.inject({ method: "GET", url: "/api/music/search?q=one+more+time&limit=5&source=ytm" });
  expect(search.statusCode).toBe(200);
  expect(search.json().items[0]).toMatchObject({ id: 1550546, title: "One More Time", source: "tidal" });
});

test("when MONOCHROME_TRACKS_URL is set, search returns only playable streamer tracks enriched with Tidal metadata", async () => {
  const prevBase = process.env.MONOCHROME_TRACKS_URL;
  process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
  clearMonochromeTracksCache();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });
    if (url.origin + url.pathname === "http://127.0.0.1:7011/search/tracks") {
      return Response.json({
        tracks: [
          {
            trackId: "154014286732070912",
            title: "Blinding Lights",
            artistNames: ["The Weeknd"],
            duration: 200040,
            isrc: "USUG11904206",
            artwork: "https://private.example.test/proxy/mi/154010323538415616-1A01.jpg",
            playable: true,
          },
          {
            trackId: "154014286732070999",
            title: "Unplayable Song",
            artistNames: ["Nobody"],
            duration: 180000,
            playable: false,
          },
        ],
      });
    }
    if (url.pathname === "/v1/search") {
      return Response.json({
        albums: { items: [{ id: 88, title: "After Hours", cover: "a-b", artist: { id: 42, name: "The Weeknd" } }] },
        artists: { items: [{ id: 42, name: "The Weeknd", picture: "p-q" }] },
        tracks: {
          items: [
            {
              id: 777,
              title: "Blinding Lights",
              duration: 200,
              explicit: true,
              isrc: "USUG11904206",
              artists: [{ id: 42, name: "The Weeknd" }],
              album: { id: 88, title: "After Hours", cover: "a-b" },
            },
          ],
        },
      });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  try {
    const server = await app();
    const res = await server.inject({ method: "GET", url: "/api/music/search?q=blinding+lights&limit=10" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.source).toBe("monochrome");
    expect(body.items).toEqual([
      {
        id: "154014286732070912",
        title: "Blinding Lights",
        artist: "The Weeknd",
        artistId: 42,
        album: "After Hours",
        albumId: 88,
        artwork: "https://resources.tidal.com/images/a/b/640x640.jpg",
        duration: 200,
        explicit: true,
        isrc: "USUG11904206",
        source: "monochrome",
      },
    ]);
    expect(body.albums[0]).toMatchObject({ id: 88, title: "After Hours" });
    expect(body.artists[0]).toMatchObject({ id: 42, name: "The Weeknd" });
  } finally {
    clearMonochromeTracksCache();
    if (prevBase === undefined) delete process.env.MONOCHROME_TRACKS_URL;
    else process.env.MONOCHROME_TRACKS_URL = prevBase;
  }
});

test("artist, album, and search routes filter out releases unavailable on the streamer while keeping Tidal metadata", async () => {
  const prevBase = process.env.MONOCHROME_TRACKS_URL;
  process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
  clearMonochromeTracksCache();

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === "auth.tidal.com") return Response.json({ access_token: "t", expires_in: 3600 });

    // Streamer proxy mocks
    if (url.origin === "http://127.0.0.1:7011") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      if (url.pathname === "/search/artists") {
        return Response.json({
          artists: q.includes("ericdoa")
            ? [{ artistId: "153247029261242368", name: "ericdoa", avatar: "https://x.test/proxy/c/e.jpg" }]
            : [],
        });
      }
      if (url.pathname === "/artists/153247029261242368") {
        return Response.json({
          artistId: "153247029261242368",
          name: "ericdoa",
          releases: [
            { releaseId: "155084592875835392", title: "DOA", releaseType: "ALBUM" },
            { releaseId: "315356154438139904", title: "Backdoor", releaseType: "SINGLE" },
          ],
          topTracks: [
            {
              trackId: "246024699040935936",
              title: "dancinwithsomebawdy",
              isrc: "USUM72316090",
              duration: 143000,
              releaseId: "155084592875835392",
              playable: true,
            },
          ],
        });
      }
      if (url.pathname === "/search/releases") {
        if (q.includes("musica divino")) return Response.json({ releases: [] });
        if (q.includes("doa") || q.includes("ericdoa")) {
          return Response.json({
            releases: [
              { releaseId: "155084592875835392", title: "DOA", artistNames: ["ericdoa"], releaseType: "ALBUM" },
              { releaseId: "315356154438139904", title: "Backdoor", artistNames: ["ericdoa"], releaseType: "SINGLE" },
            ],
          });
        }
        return Response.json({ releases: [] });
      }
      if (url.pathname === "/releases/155084592875835392") {
        return Response.json({
          releaseId: "155084592875835392",
          title: "DOA",
          artistNames: ["ericdoa"],
          tracks: [
            {
              trackId: "246024699040935936",
              title: "dancinwithsomebawdy",
              isrc: "USUM72316090",
              duration: 143000,
              playable: true,
            },
          ],
        });
      }
      if (url.pathname === "/search/tracks") {
        if (q.includes("musica divino")) return Response.json({ tracks: [] });
        return Response.json({
          tracks: [
            {
              trackId: "246024699040935936",
              title: "dancinwithsomebawdy",
              artistNames: ["ericdoa"],
              isrc: "USUM72316090",
              duration: 143000,
              playable: true,
            },
          ],
        });
      }
      return new Response("nope", { status: 404 });
    }

    // Tidal catalog mocks
    const path = url.pathname.replace(/^.*?(?=\/v1\/)/, "");
    if (path === "/v1/artists/9001") return Response.json({ id: 9001, name: "ericdoa", picture: "e-p" });
    if (path === "/v1/artists/9001/bio") return Response.json({ text: "Connecticut-based artist ericdoa" });
    if (path === "/v1/artists/9001/albums" && url.searchParams.get("filter") === "EPSANDSINGLES") {
      return Response.json({
        items: [
          { id: 9101, title: "Tengo Algo Para Ti", type: "SINGLE", releaseDate: "2026-05-01", artist: { id: 9001, name: "ericdoa" } },
          { id: 9102, title: "Backdoor", type: "SINGLE", releaseDate: "2026-04-10", artist: { id: 9001, name: "ericdoa" }, cover: "b-c" },
        ],
      });
    }
    if (path === "/v1/artists/9001/albums" && url.searchParams.get("filter") === "COMPILATIONS") {
      return Response.json({ items: [] });
    }
    if (path === "/v1/artists/9001/albums") {
      return Response.json({
        items: [
          { id: 9201, title: "Música Divino", type: "ALBUM", releaseDate: "2026-06-01", artist: { id: 9001, name: "ericdoa" } },
          { id: 9202, title: "DOA", type: "ALBUM", releaseDate: "2024-01-19", artist: { id: 9001, name: "ericdoa" }, cover: "d-c" },
        ],
      });
    }
    if (path === "/v1/artists/9001/toptracks") {
      return Response.json({
        items: [
          {
            id: 5001,
            title: "dancinwithsomebawdy",
            duration: 143,
            explicit: true,
            isrc: "USUM72316090",
            artists: [{ id: 9001, name: "ericdoa" }],
            album: { id: 9202, title: "DOA", cover: "d-c" },
          },
        ],
      });
    }
    if (path === "/v1/albums/9202") {
      return Response.json({
        id: 9202,
        title: "DOA",
        type: "ALBUM",
        releaseDate: "2024-01-19",
        numberOfTracks: 2,
        artist: { id: 9001, name: "ericdoa" },
        cover: "d-c",
      });
    }
    if (path === "/v1/albums/9202/items") {
      return Response.json({
        items: [
          {
            type: "track",
            item: {
              id: 5001,
              title: "dancinwithsomebawdy",
              duration: 143,
              explicit: true,
              isrc: "USUM72316090",
              artists: [{ id: 9001, name: "ericdoa" }],
              album: { id: 9202, title: "DOA", cover: "d-c" },
            },
          },
          {
            type: "track",
            item: {
              id: 5002,
              title: "missing bonus track",
              duration: 100,
              explicit: false,
              isrc: "USUM72399999",
              artists: [{ id: 9001, name: "ericdoa" }],
              album: { id: 9202, title: "DOA", cover: "d-c" },
            },
          },
        ],
        totalNumberOfItems: 2,
      });
    }
    if (path === "/v1/albums/9201") {
      return Response.json({
        id: 9201,
        title: "Música Divino",
        type: "ALBUM",
        releaseDate: "2026-06-01",
        numberOfTracks: 1,
        artist: { id: 9001, name: "ericdoa" },
      });
    }
    if (path === "/v1/albums/9201/items") {
      return Response.json({
        items: [{ type: "track", item: tidalTrack(5999, "Unavailable Track", "ericdoa") }],
        totalNumberOfItems: 1,
      });
    }
    if (path === "/v1/search") {
      return Response.json({
        albums: {
          items: [
            { id: 9201, title: "Música Divino", type: "ALBUM", artist: { id: 9001, name: "ericdoa" } },
            { id: 9202, title: "DOA", type: "ALBUM", artist: { id: 9001, name: "ericdoa" }, cover: "d-c" },
          ],
        },
        artists: { items: [{ id: 9001, name: "ericdoa", picture: "e-p" }] },
        tracks: { items: [tidalTrack(5999, "Unavailable Track", "ericdoa")] },
      });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  try {
    const server = await app();

    // 1. Artist page drops Música Divino & Tengo Algo Para Ti, keeps DOA & Backdoor + bio + playable top tracks.
    const artistRes = await server.inject({ method: "GET", url: "/api/music/artist/9001" });
    expect(artistRes.statusCode).toBe(200);
    const artistBody = artistRes.json();
    expect(artistBody.bio).toBe("Connecticut-based artist ericdoa");
    expect(artistBody.albums.map((a: { title: string }) => a.title)).toEqual(["DOA"]);
    expect(artistBody.eps.map((a: { title: string }) => a.title)).toEqual(["Backdoor"]);
    expect(artistBody.tracks).toEqual([
      expect.objectContaining({
        id: "246024699040935936",
        title: "dancinwithsomebawdy",
        album: "DOA",
        albumId: 9202,
        artistId: 9001,
        source: "monochrome",
      }),
    ]);

    // 2. Available album upgrades matched tracks to streamer snowflake ids and drops unavailable ones.
    const doaRes = await server.inject({ method: "GET", url: "/api/music/album/9202" });
    expect(doaRes.statusCode).toBe(200);
    const doaBody = doaRes.json();
    expect(doaBody.album.numberOfTracks).toBe(1);
    expect(doaBody.tracks).toEqual([
      expect.objectContaining({
        id: "246024699040935936",
        title: "dancinwithsomebawdy",
        albumId: 9202,
        source: "monochrome",
      }),
    ]);

    // 3. Unavailable album returns 0 tracks rather than broken Tidal tracks.
    const missingAlbumRes = await server.inject({ method: "GET", url: "/api/music/album/9201" });
    expect(missingAlbumRes.statusCode).toBe(200);
    expect(missingAlbumRes.json().tracks).toEqual([]);

    // 4. Search drops Música Divino from Albums and doesn't fall back to unplayable Tidal songs on an empty streamer hit.
    const searchArtistRes = await server.inject({ method: "GET", url: "/api/music/search?q=ericdoa&limit=10" });
    expect(searchArtistRes.statusCode).toBe(200);
    expect(searchArtistRes.json().albums.map((a: { title: string }) => a.title)).toEqual(["DOA"]);

    const searchMissingRes = await server.inject({ method: "GET", url: "/api/music/search?q=musica+divino&limit=10" });
    expect(searchMissingRes.statusCode).toBe(200);
    expect(searchMissingRes.json().source).toBe("monochrome");
    expect(searchMissingRes.json().items).toEqual([]);
    expect(searchMissingRes.json().albums).toEqual([]);
  } finally {
    clearMonochromeTracksCache();
    if (prevBase === undefined) delete process.env.MONOCHROME_TRACKS_URL;
    else process.env.MONOCHROME_TRACKS_URL = prevBase;
  }
});
