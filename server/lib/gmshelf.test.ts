import { describe, expect, test } from "bun:test";
import {
  GMSHELF_DEFAULT_ORIGIN,
  gmshelfOrigin,
  gmshelfUpstreamUrl,
  normalizeGmshelfCatalog,
} from "./gmshelf";

const O = "https://g.example";

describe("gmshelfUpstreamUrl", () => {
  test("maps an allowed repo path", () => {
    expect(gmshelfUpstreamUrl(O, "ckv/ckv/foo.html")).toBe("https://g.example/ckv/ckv/foo.html");
    expect(gmshelfUpstreamUrl(O, "gmshelf/gmshelf.json")).toBe("https://g.example/gmshelf/gmshelf.json");
  });

  test("re-encodes segments so names with spaces and symbols stay one path", () => {
    expect(gmshelfUpstreamUrl(O, "ugs/ugs/my game #1.html")).toBe(
      "https://g.example/ugs/ugs/my%20game%20%231.html",
    );
  });

  test("refuses traversal, empty segments and unknown repos", () => {
    for (const bad of [
      "",
      "ckv/../secret",
      "ckv//foo",
      "ckv/./foo",
      "/ckv/foo",
      "other/foo.html",
      "ckv",
      "ckv/foo\\bar",
    ]) {
      expect(gmshelfUpstreamUrl(O, bad)).toBeNull();
    }
  });

  test("a decoded slash in a name cannot add a path level", () => {
    // Fastify hands us the decoded wildcard; "a%2F..%2Fb" arrives as "a/../b".
    expect(gmshelfUpstreamUrl(O, "ckv/a/../b")).toBeNull();
  });
});

describe("gmshelfOrigin", () => {
  test("defaults, trims paths, and ignores junk", () => {
    expect(gmshelfOrigin(undefined)).toBe(GMSHELF_DEFAULT_ORIGIN);
    expect(gmshelfOrigin("")).toBe(GMSHELF_DEFAULT_ORIGIN);
    expect(gmshelfOrigin("https://games.example.com/some/path/")).toBe("https://games.example.com");
    expect(gmshelfOrigin("javascript:alert(1)")).toBe(GMSHELF_DEFAULT_ORIGIN);
    expect(gmshelfOrigin("not a url")).toBe(GMSHELF_DEFAULT_ORIGIN);
  });
});

describe("normalizeGmshelfCatalog", () => {
  test("keeps usable entries, drops alts and bad paths, nulls bad covers", () => {
    const games = normalizeGmshelfCatalog({
      games: [
        { id: "a", title: "A", cover: "ckv/covers/a.jpg", path: "ckv/ckv/a.html", source: "ckv", alts: [{}] },
        { id: "b", title: "B", cover: null, path: "ugs/ugs/b.html" },
        { id: "c", title: "C", cover: "../x.png", path: "seraph/seraph/c/index.html" },
        { id: "d", title: "D", cover: null, path: "../etc/passwd" },
        { id: "e", title: "E", cover: null, path: "nope/e.html" },
        { title: "no id", path: "ckv/x.html" },
        null,
      ],
    });
    expect(games).toEqual([
      { id: "a", title: "A", cover: "ckv/covers/a.jpg", path: "ckv/ckv/a.html" },
      { id: "b", title: "B", cover: null, path: "ugs/ugs/b.html" },
      { id: "c", title: "C", cover: null, path: "seraph/seraph/c/index.html" },
    ]);
  });

  test("anything that is not a catalog yields an empty list", () => {
    expect(normalizeGmshelfCatalog(null)).toEqual([]);
    expect(normalizeGmshelfCatalog({ games: "x" })).toEqual([]);
    expect(normalizeGmshelfCatalog([])).toEqual([]);
  });
});
