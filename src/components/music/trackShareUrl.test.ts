import { describe, expect, test } from "bun:test";
import { trackShareUrl } from "./trackShareUrl";

describe("trackShareUrl", () => {
  test("builds the Tidal page from the id", () => {
    expect(trackShareUrl({ id: 123, source: "tidal" })).toBe("https://listen.tidal.com/track/123");
  });

  test("uses the permalink a ytm or soundcloud track carries", () => {
    const yt = "https://music.youtube.com/watch?v=dQw4w9WgXcQ";
    expect(trackShareUrl({ id: "dQw4w9WgXcQ", source: "ytm", permalinkUrl: yt })).toBe(yt);
    const sc = "https://soundcloud.com/artist/song";
    expect(trackShareUrl({ id: 5, source: "soundcloud", permalinkUrl: sc })).toBe(sc);
  });

  test("has no link for a track without one", () => {
    expect(trackShareUrl({ id: "dQw4w9WgXcQ", source: "ytm" })).toBeNull();
    expect(trackShareUrl({ id: 5 })).toBeNull();
    expect(trackShareUrl({ id: 5, permalinkUrl: "" })).toBeNull();
  });

  test("refuses a permalink that is not https on a known host", () => {
    expect(trackShareUrl({ id: 1, permalinkUrl: "http://soundcloud.com/a/b" })).toBeNull();
    expect(trackShareUrl({ id: 1, permalinkUrl: "https://evil.example/a" })).toBeNull();
    expect(trackShareUrl({ id: 1, permalinkUrl: "https://notyoutube.com/a" })).toBeNull();
    expect(trackShareUrl({ id: 1, permalinkUrl: "javascript:alert(1)" })).toBeNull();
  });
});
