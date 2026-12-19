import { afterEach, describe, expect, test } from "bun:test";
import {
  INTERNAL_COVER_HOST,
  MonochromeNotFoundError,
  cleanString,
  clearMonochromeTracksCache,
  enrichWithTidalMetadata,
  filterReleasesByAvailable,
  findMonochromeArtist,
  findMonochromeRelease,
  matchAlbumTracksToStreamer,
  monochromeTracksBase,
  monochromeTracksEnabled,
  normalizeCatalogText,
  resolveMonochromeTrack,
  scoreTrackCandidate,
  searchMonochromeTracks,
  toInternalCoverUrl,
} from "./monochromeTracks";

const realFetch = globalThis.fetch;
const savedBase = process.env.MONOCHROME_TRACKS_URL;

afterEach(() => {
  globalThis.fetch = realFetch;
  clearMonochromeTracksCache();
  if (savedBase === undefined) delete process.env.MONOCHROME_TRACKS_URL;
  else process.env.MONOCHROME_TRACKS_URL = savedBase;
});

describe("monochromeTracks scoring", () => {
  test("cleanString normalizes diacritics, features and brackets", () => {
    expect(cleanString("Blinding Lights (Remastered)")).toBe("blindinglights");
    expect(cleanString("Café feat. Someone")).toBe("cafe");
  });

  test("prefers exact ISRC matches and rejects unplayable or wrong-artist tracks", () => {
    expect(
      scoreTrackCandidate(
        { trackId: "1", title: "Different", artistNames: ["Other"], isrc: "usug11904206", playable: true },
        { title: "Blinding Lights", artist: "The Weeknd", isrc: "USUG11904206" },
      ),
    ).toBe(200);

    expect(
      scoreTrackCandidate(
        { trackId: "1", title: "Blinding Lights", artistNames: ["The Weeknd"], duration: 200040, playable: false },
        { title: "Blinding Lights", artist: "The Weeknd", duration: 200 },
      ),
    ).toBe(0);

    expect(
      scoreTrackCandidate(
        { trackId: "1", title: "22", artistNames: ["Random Cover Artist"], duration: 230000, playable: true },
        { title: "22", artist: "Taylor Swift", duration: 230 },
      ),
    ).toBe(0);

    expect(
      scoreTrackCandidate(
        { trackId: "1", title: "Get Lucky", artistNames: ["Daft Punk"], duration: 248000, playable: true },
        { title: "Get Lucky (Radio Edit)", artist: "Daft Punk, Pharrell Williams", duration: 248 },
      ),
    ).toBe(175);
  });
});

describe("resolveMonochromeTrack", () => {
  test("reads MONOCHROME_TRACKS_URL strictly from env and disables tier when unset", () => {
    delete process.env.MONOCHROME_TRACKS_URL;
    expect(monochromeTracksBase()).toBe("");
    expect(monochromeTracksEnabled()).toBe(false);
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011/";
    expect(monochromeTracksBase()).toBe("http://127.0.0.1:7011");
    expect(monochromeTracksEnabled()).toBe(true);
  });

  test("resolves a native snowflake id without searching", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("nope", { status: 500 });
    }) as unknown as typeof fetch;

    const out = await resolveMonochromeTrack({ id: "154014286732070912" });
    expect(calls).toBe(0);
    expect(out).toEqual({
      trackId: "154014286732070912",
      url: "http://127.0.0.1:7011/track/154014286732070912",
      publicUrl: "/api/music/stream?id=154014286732070912&source=monochrome",
      mimeType: "audio/flac",
    });
  });

  test("searches via configured proxy, caches positive matches, and deduplicates in-flight calls", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls++;
      const url = new URL(String(input));
      expect(url.origin + url.pathname).toBe("http://127.0.0.1:7011/search/tracks");
      expect(url.searchParams.get("q")).toBe("The Weeknd Blinding Lights");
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
    }) as typeof fetch;

    const target = {
      id: 12345,
      title: "Blinding Lights",
      artist: "The Weeknd",
      isrc: "USUG11904206",
      duration: 200,
    };
    const [a, b] = await Promise.all([resolveMonochromeTrack(target), resolveMonochromeTrack(target)]);
    const c = await resolveMonochromeTrack(target);
    expect(calls).toBe(1);
    expect(a).toEqual({
      trackId: "154014286732070912",
      url: "http://127.0.0.1:7011/track/154014286732070912",
      publicUrl: "/api/music/stream?id=154014286732070912&source=monochrome",
      mimeType: "audio/flac",
    });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  test("throws MonochromeNotFoundError on catalog miss and plain Error on upstream 503", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    globalThis.fetch = (async () => Response.json({ tracks: [] })) as unknown as typeof fetch;
    await expect(
      resolveMonochromeTrack({ title: "Nonexistent", artist: "Nobody" }),
    ).rejects.toBeInstanceOf(MonochromeNotFoundError);

    globalThis.fetch = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    try {
      await resolveMonochromeTrack({ title: "Nonexistent", artist: "Nobody" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).not.toBeInstanceOf(MonochromeNotFoundError);
      expect(String(err)).toContain("503");
    }
  });
});

describe("searchMonochromeTracks and Tidal enrichment", () => {
  test("toInternalCoverUrl strips upstream host and rejects bad paths", () => {
    expect(toInternalCoverUrl("https://private.example.test/proxy/mi/154010323538415616-1A01.jpg")).toBe(
      `https://${INTERNAL_COVER_HOST}/154010323538415616-1A01.jpg`,
    );
    expect(toInternalCoverUrl("https://private.example.test/proxy/mi/../secret.jpg")).toBe("");
    expect(toInternalCoverUrl("https://private.example.test/other/1.jpg")).toBe("");
  });

  test("searchMonochromeTracks drops unplayable rows, deduplicates by ISRC, and hides upstream host", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    globalThis.fetch = (async () =>
      Response.json({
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
            trackId: "156914575067897856",
            title: "Blinding Lights",
            artistNames: ["The Weeknd"],
            duration: 200045,
            isrc: "USUG11904206",
            playable: true,
          },
          {
            trackId: "999999999999999999",
            title: "Unplayable Track",
            artistNames: ["Nobody"],
            duration: 180000,
            playable: false,
          },
        ],
      })) as unknown as typeof fetch;

    const items = await searchMonochromeTracks("blinding lights", 10);
    expect(items).toEqual([
      {
        id: "154014286732070912",
        title: "Blinding Lights",
        artist: "The Weeknd",
        album: undefined,
        artwork: `https://${INTERNAL_COVER_HOST}/154010323538415616-1A01.jpg`,
        duration: 200,
        explicit: false,
        isrc: "USUG11904206",
        source: "monochrome",
      },
    ]);
  });

  test("enrichWithTidalMetadata attaches Tidal album, artistId, and artwork while keeping streamer id", () => {
    const streamerTracks = [
      {
        id: "154014286732070912",
        title: "Blinding Lights",
        artist: "The Weeknd",
        artwork: `https://${INTERNAL_COVER_HOST}/154010323538415616-1A01.jpg`,
        duration: 200,
        explicit: false,
        isrc: "USUG11904206",
        source: "monochrome" as const,
      },
      {
        id: "154014286732070999",
        title: "Rare B-Side",
        artist: "Indie Band",
        artwork: `https://${INTERNAL_COVER_HOST}/rare.jpg`,
        duration: 180,
        explicit: false,
        source: "monochrome" as const,
      },
    ];
    const tidalTracks = [
      {
        id: 123456,
        title: "Blinding Lights",
        artist: "The Weeknd",
        artistId: 42,
        album: "After Hours",
        albumId: 99,
        artwork: "https://resources.tidal.com/images/aa/bb/640x640.jpg",
        duration: 200,
        explicit: true,
        isrc: "USUG11904206",
        source: "tidal" as const,
      },
    ];

    const enriched = enrichWithTidalMetadata(streamerTracks, tidalTracks);
    expect(enriched[0]).toEqual({
      id: "154014286732070912",
      title: "Blinding Lights",
      artist: "The Weeknd",
      artistId: 42,
      album: "After Hours",
      albumId: 99,
      artwork: "https://resources.tidal.com/images/aa/bb/640x640.jpg",
      duration: 200,
      explicit: true,
      isrc: "USUG11904206",
      source: "monochrome",
    });
    expect(enriched[1]).toEqual(streamerTracks[1]);
  });
});

describe("streamer catalog filtering helpers", () => {
  test("normalizeCatalogText preserves non-Latin scripts and strips edition/soundtrack suffixes", () => {
    expect(normalizeCatalogText("Música Divino")).toBe("musicadivino");
    expect(normalizeCatalogText(">one (greater than one)")).toBe("one");
    expect(normalizeCatalogText('sad4whattt - From "Euphoria" An HBO Original Series')).toBe("sad4whattt");
    expect(normalizeCatalogText('sad4whattt (From "Euphoria" An HBO Original Series)')).toBe("sad4whattt");
    expect(normalizeCatalogText("DOA - EP")).toBe("doa");
    expect(normalizeCatalogText("뉴진스 (EP)")).toBe("뉴진스");
    expect(normalizeCatalogText("Part 1")).not.toBe(normalizeCatalogText("Part 2"));
  });

  test("filterReleasesByAvailable keeps only releases present on the streamer (or backed by matched tracks)", () => {
    const tidalAlbums = [
      { id: 1, title: "Música Divino", artist: { id: 9, name: "ericdoa" } },
      { id: 2, title: "DOA", artist: { id: 9, name: "ericdoa" } },
      { id: 3, title: ">one (greater than one)", artist: { id: 9, name: "ericdoa" } },
      { id: 4, title: "After Hours", artist: { id: 42, name: "The Weeknd" } },
      { id: 5, title: "DOA", artist: { id: 99, name: "Someone Else" } },
    ];
    const available = [
      { releaseId: "155084592875835392", title: "DOA", artistNames: ["ericdoa"], artwork: "", explicit: false },
      { releaseId: "213171863248101376", title: ">one", artistNames: ["ericdoa"], artwork: "", explicit: false },
    ];

    // Artist page mode (checkArtist: false)
    const artistFiltered = filterReleasesByAvailable(tidalAlbums.slice(0, 3), available, { checkArtist: false });
    expect(artistFiltered.map((a) => a.title)).toEqual(["DOA", ">one (greater than one)"]);

    // Global search mode (checkArtist: true) rejects another artist's identically titled album,
    // while keeping an album referenced by a matched playable track.
    const searchFiltered = filterReleasesByAvailable(tidalAlbums, available, {
      checkArtist: true,
      matchedTracks: [
        {
          id: "154014286732070912",
          title: "Blinding Lights",
          artist: "The Weeknd",
          album: "After Hours",
          albumId: 4,
          artwork: "",
          duration: 200,
          source: "monochrome",
        },
      ],
    });
    expect(searchFiltered.map((a) => a.id)).toEqual([2, 3, 4]);
  });

  test("findMonochromeArtist unions artist profile releases with collab releases and caches only non-errors", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    let fail = true;
    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls++;
      if (fail) return new Response("down", { status: 503 });
      const url = new URL(String(input));
      if (url.pathname === "/search/artists") {
        return Response.json({
          artists: [{ artistId: "153247029261242368", name: "ericdoa", avatar: "https://x.test/proxy/c/a.jpg" }],
        });
      }
      if (url.pathname === "/artists/153247029261242368") {
        return Response.json({
          artistId: "153247029261242368",
          name: "ericdoa",
          releases: [{ releaseId: "155084592875835392", title: "DOA", releaseType: "ALBUM" }],
          topTracks: [
            {
              trackId: "246024699040935936",
              title: "dancinwithsomebawdy",
              isrc: "USUM72316090",
              duration: 143000,
              releaseId: "155084592875835392",
              playable: true,
            },
            {
              trackId: "999999999999999999",
              title: "unplayable",
              playable: false,
            },
          ],
        });
      }
      if (url.pathname === "/search/releases") {
        return Response.json({
          releases: [
            { releaseId: "155015388495613952", title: "back n forth", artistNames: ["glaive", "ericdoa"] },
            { releaseId: "777777777777777777", title: "Unrelated", artistNames: ["Other Artist"] },
          ],
        });
      }
      return new Response("nope", { status: 404 });
    }) as typeof fetch;

    const first = await findMonochromeArtist("ericdoa");
    expect(first.status).toBe("error");

    fail = false;
    const second = await findMonochromeArtist("ericdoa");
    expect(second.status).toBe("found");
    if (second.status === "found") {
      expect(second.data.releases.map((r) => r.title)).toEqual(["DOA", "back n forth"]);
      expect(second.data.topTracks).toEqual([
        {
          id: "246024699040935936",
          title: "dancinwithsomebawdy",
          artist: "ericdoa",
          album: "DOA",
          artwork: "",
          duration: 143,
          explicit: false,
          isrc: "USUM72316090",
          source: "monochrome",
        },
      ]);
    }
    const callsAfterFound = calls;
    const third = await findMonochromeArtist("ericdoa");
    expect(third.status).toBe("found");
    expect(calls).toBe(callsAfterFound);
  });

  test("findMonochromeRelease and matchAlbumTracksToStreamer upgrade playable tracks and drop missing ones", async () => {
    process.env.MONOCHROME_TRACKS_URL = "http://127.0.0.1:7011";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/search/releases") {
        return Response.json({
          releases: [{ releaseId: "155084592875835392", title: "DOA", artistNames: ["ericdoa"], explicit: true }],
        });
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
            {
              trackId: "246024699040935999",
              title: "locked track",
              isrc: "USUM72316099",
              duration: 120000,
              playable: false,
            },
          ],
        });
      }
      return new Response("nope", { status: 404 });
    }) as typeof fetch;

    const found = await findMonochromeRelease("ericdoa", "DOA");
    expect(found.status).toBe("found");
    if (found.status === "found") {
      const tidalTracks = [
        {
          id: 101,
          title: "dancinwithsomebawdy",
          artist: "ericdoa",
          artistId: 9,
          album: "DOA",
          albumId: 500,
          artwork: "https://resources.tidal.com/images/a/b/640x640.jpg",
          duration: 143,
          explicit: true,
          isrc: "USUM72316090",
          source: "tidal" as const,
        },
        {
          id: 102,
          title: "locked track",
          artist: "ericdoa",
          artistId: 9,
          album: "DOA",
          albumId: 500,
          artwork: "https://resources.tidal.com/images/a/b/640x640.jpg",
          duration: 120,
          explicit: false,
          isrc: "USUM72316099",
          source: "tidal" as const,
        },
      ];
      const matched = matchAlbumTracksToStreamer(tidalTracks, found.data.tracks, {
        title: "DOA",
        id: 500,
        artistId: 9,
        artwork: "https://resources.tidal.com/images/a/b/640x640.jpg",
      });
      expect(matched).toEqual([
        {
          ...tidalTracks[0],
          id: "246024699040935936",
          source: "monochrome",
        },
      ]);
    }
  });
});
