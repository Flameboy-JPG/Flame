import { afterEach, beforeAll, expect, test } from "bun:test";

// assetUrl.ts pulls in api-origin.ts, whose build-time defines vite would have
// replaced. Under bun:test they are bare globals, so they have to exist first.
let assetUrl: (path: string) => string;
beforeAll(async () => {
  Object.assign(globalThis, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
  ({ assetUrl } = await import("./assetUrl"));
});

const scope = globalThis as { __cherriAssets?: string };
afterEach(() => {
  delete scope.__cherriAssets;
});

test("without a cdn every public file follows the page", () => {
  expect(assetUrl("/elements/pfpdeco/x.png")).toBe("/elements/pfpdeco/x.png");
  expect(assetUrl("favicon.svg")).toBe("/favicon.svg");
});

test("a proven cdn takes images, and only images", () => {
  scope.__cherriAssets = "https://cdn.example/mirror@abc/";
  expect(assetUrl("/elements/pfpdeco/x.png")).toBe("https://cdn.example/mirror@abc/elements/pfpdeco/x.png");
  expect(assetUrl("favicon.svg")).toBe("https://cdn.example/mirror@abc/favicon.svg");
  // Parsed as data or code, and the cdn copy carries no integrity hash here.
  expect(assetUrl("assets/json/ugs.json")).toBe("/assets/json/ugs.json");
  expect(assetUrl("/sapphire-sw-router.js")).toBe("/sapphire-sw-router.js");
});

test("a demoted cdn (empty string) sends images back to the page", () => {
  scope.__cherriAssets = "";
  expect(assetUrl("elements/a.png")).toBe("/elements/a.png");
});

test("the launch address is built under w", async () => {
  const { launchQuery } = await import("./assetUrl");
  expect(launchQuery("https://example.com/a?b=1")).toBe("w=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1");
});

test("readLaunch prefers w and still opens an old u link", async () => {
  const { readLaunch } = await import("./assetUrl");
  expect(readLaunch(new URLSearchParams("w=cherri%3A%2F%2Fchat&u=cherri%3A%2F%2Fmusic"))).toBe("cherri://chat");
  expect(readLaunch(new URLSearchParams("u=https%3A%2F%2Fexample.com"))).toBe("https://example.com");
  expect(readLaunch(new URLSearchParams("ref=producthunt"))).toBeNull();
});

test("clearLaunch removes both keys and nothing else", async () => {
  const { clearLaunch } = await import("./assetUrl");
  expect(clearLaunch(new URLSearchParams("w=a&u=b&ref=producthunt")).toString()).toBe("ref=producthunt");
});

test("the cloaks open the app, not the CDN's front page", async () => {
  const { entryUrlFor } = await import("./assetUrl");
  // Normal build: the site root is the app.
  expect(entryUrlFor({ origin: "https://cherri.example", pathname: "/chat" }, false)).toBe("https://cherri.example/");
  // SVG build on jsDelivr: the app is the file, and its routes live in the hash.
  expect(
    entryUrlFor({ origin: "https://cdn.jsdelivr.net", pathname: "/gh/user/repo@main/index.svg" }, true),
  ).toBe("https://cdn.jsdelivr.net/gh/user/repo@main/index.svg");
});
