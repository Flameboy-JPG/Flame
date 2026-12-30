import { describe, expect, test } from "bun:test";
import { isKnownFrameBlocked, normalizeEmbedUrl } from "./embedFrame";

describe("normalizeEmbedUrl", () => {
  test("adds https when the scheme is missing", () => {
    expect(normalizeEmbedUrl("example.com/path")).toBe(
      "https://example.com/path",
    );
  });

  test("keeps an explicit https URL", () => {
    expect(normalizeEmbedUrl("https://example.com")).toBe(
      "https://example.com/",
    );
  });

  test("rejects non-http schemes and junk", () => {
    expect(normalizeEmbedUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeEmbedUrl("flame://home")).toBeNull();
    expect(normalizeEmbedUrl("   ")).toBeNull();
  });
});

describe("isKnownFrameBlocked", () => {
  test("matches known hosts and their subdomains", () => {
    expect(isKnownFrameBlocked("https://www.google.com/search?q=x")).toBe(
      true,
    );
    expect(isKnownFrameBlocked("https://mail.google.com")).toBe(true);
    expect(isKnownFrameBlocked("https://example.com")).toBe(false);
    expect(isKnownFrameBlocked("https://notgoogle.com")).toBe(false);
  });
});
