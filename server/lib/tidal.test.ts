import { afterEach, describe, expect, test } from "bun:test";
import {
  TidalDashManifestError,
  decodeTidalManifest,
  tidalRecommendations,
  tidalSearchTracks,
  tidalStreamBases,
  tidalStreamTrack,
} from "./tidal";

const realFetch = globalThis.fetch;
const savedBases = process.env.TIDAL_STREAM_BASES;

afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedBases === undefined) delete process.env.TIDAL_STREAM_BASES;
  else process.env.TIDAL_STREAM_BASES = savedBases;
});

const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64");

describe("decodeTidalManifest", () => {
  test("extracts direct HTTPS audio URL and mimeType from a FULL BTS manifest", () => {
    const manifest = b64({
      mimeType: "audio/mp4",
      codecs: "mp4a.40.2",
      encryptionType: "NONE",
      urls: ["https://amz-pr-fa.audio.tidal.com/abc.mp4?token=123"],
    });
    expect(
      decodeTidalManifest({
        version: "2.9",
        data: {
          trackId: 1550546,
          assetPresentation: "FULL",
          audioQuality: "HIGH",
          manifestMimeType: "application/vnd.tidal.bts",
          manifest,
        },
      }),
    ).toEqual({
      url: "https://amz-pr-fa.audio.tidal.com/abc.mp4?token=123",
      mimeType: "audio/mp4",
      codecs: "mp4a.40.2",
    });
  });

  test("rejects 30-second previews, DRM-encrypted manifests, and non-HTTPS URLs", () => {
    const good = b64({
      mimeType: "audio/mp4",
      encryptionType: "NONE",
      urls: ["https://audio.tidal.com/x.mp4"],
    });
    expect(() =>
      decodeTidalManifest({ data: { assetPresentation: "PREVIEW", manifestMimeType: "application/vnd.tidal.bts", manifest: good } }),
    ).toThrow(/PREVIEW/);

    const drm = b64({
      mimeType: "audio/mp4",
      encryptionType: "OLD_AES",
      urls: ["https://audio.tidal.com/x.mp4"],
    });
    expect(() =>
      decodeTidalManifest({ data: { assetPresentation: "FULL", manifestMimeType: "application/vnd.tidal.bts", manifest: drm } }),
    ).toThrow(/encryption/i);

    const httpOnly = b64({
      mimeType: "audio/mp4",
      encryptionType: "NONE",
      urls: ["http://audio.tidal.com/x.mp4"],
    });
    expect(() =>
      decodeTidalManifest({ data: { assetPresentation: "FULL", manifestMimeType: "application/vnd.tidal.bts", manifest: httpOnly } }),
    ).toThrow(/HTTPS/i);
  });

  test("throws TidalDashManifestError for DASH XML manifests", () => {
    const mpd = b64('<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>');
    expect(() =>
      decodeTidalManifest({
        data: {
          assetPresentation: "FULL",
          manifestMimeType: "application/dash+xml",
          manifest: mpd,
        },
      }),
    ).toThrow(TidalDashManifestError);
  });
});

describe("tidalStreamTrack", () => {
  test("requests HIGH by default, falls back to HIGH if a higher quality returns DASH", async () => {
    process.env.TIDAL_STREAM_BASES = "https://stream.example.test";
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      asked.push(`${url.pathname}${url.search}`);
      const q = url.searchParams.get("quality");
      if (q === "LOSSLESS") {
        return Response.json({
          data: {
            assetPresentation: "FULL",
            audioQuality: "LOSSLESS",
            manifestMimeType: "application/dash+xml",
            manifest: b64("<MPD></MPD>"),
          },
        });
      }
      return Response.json({
        data: {
          assetPresentation: "FULL",
          audioQuality: "HIGH",
          manifestMimeType: "application/vnd.tidal.bts",
          manifest: b64({
            mimeType: "audio/mp4",
            encryptionType: "NONE",
            urls: ["https://audio.tidal.com/high.mp4"],
          }),
        },
      });
    }) as typeof fetch;

    const res = await tidalStreamTrack(1550546, "LOSSLESS");
    expect(res).toEqual({ url: "https://audio.tidal.com/high.mp4", mimeType: "audio/mp4", quality: "HIGH" });
    expect(asked).toEqual(["/track/?id=1550546&quality=LOSSLESS", "/track/?id=1550546&quality=HIGH"]);
  });

  test("tries configured bases in order when the first fails", async () => {
    process.env.TIDAL_STREAM_BASES = "https://dead.example.test, https://live.example.test/";
    expect(tidalStreamBases()).toEqual(["https://dead.example.test", "https://live.example.test"]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "dead.example.test") return new Response("down", { status: 502 });
      return Response.json({
        data: {
          assetPresentation: "FULL",
          audioQuality: "HIGH",
          manifestMimeType: "application/vnd.tidal.bts",
          manifest: b64({
            mimeType: "audio/mp4",
            encryptionType: "NONE",
            urls: ["https://audio.tidal.com/ok.mp4"],
          }),
        },
      });
    }) as typeof fetch;

    const res = await tidalStreamTrack("42");
    expect(res.url).toBe("https://audio.tidal.com/ok.mp4");
  });
});

describe("tidalRecommendations and tidalSearchTracks fallback", () => {
  test("unwraps track objects from /recommendations/", async () => {
    process.env.TIDAL_STREAM_BASES = "https://stream.example.test";
    globalThis.fetch = (async () =>
      Response.json({
        version: "2.9",
        data: {
          items: [
            { track: { id: 101, title: "A", duration: 200, artists: [{ id: 1, name: "X" }] } },
            { track: null },
            { track: { id: 102, title: "B", duration: 180, artists: [{ id: 2, name: "Y" }] } },
          ],
        },
      })) as unknown as typeof fetch;

    const tracks = await tidalRecommendations(1550546);
    expect(tracks.map((t) => t.id)).toEqual([101, 102]);
  });

  test("tidalSearchTracks falls back to the stream API when api.tidal.com fails", async () => {
    process.env.TIDAL_STREAM_BASES = "https://stream.example.test";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "auth.tidal.com") return new Response("fail", { status: 503 });
      if (url.hostname === "stream.example.test" && url.pathname === "/search/") {
        return Response.json({
          data: { items: [{ id: 7, title: "Fallback", duration: 190 }] },
        });
      }
      return new Response("nope", { status: 404 });
    }) as typeof fetch;

    const res = await tidalSearchTracks("daft punk", 5);
    expect(res.items).toEqual([{ id: 7, title: "Fallback", duration: 190 }]);
  });
});
