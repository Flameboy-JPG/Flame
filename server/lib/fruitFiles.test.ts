import { expect, test } from "bun:test";
import path from "node:path";
import { byteRange, fruitDir, fruitPath, fruitType } from "./fruitFiles";

const root = "/srv/games";

test("a path inside the library resolves to its file", () => {
  expect(fruitPath(root, "slope/index.html")).toBe("/srv/games/slope/index.html");
  expect(fruitPath(root, "atlas-games/2048%20Cupcakes/index.html")).toBe("/srv/games/atlas-games/2048 Cupcakes/index.html");
  expect(fruitPath(root, "slope/index.html?v=2")).toBe("/srv/games/slope/index.html");
});

test("nothing outside the library, and nothing in a dot-folder, is served", () => {
  for (const bad of ["../etc/passwd", "%2e%2e/etc/passwd", "slope/../../x", "..%2F..%2Fx", ".git/config", "slope/.env", "", "%E0%A4%A", "a\0b"])
    expect(fruitPath(root, bad)).toBeNull();
  // The root itself is a folder, not a file to send.
  expect(fruitPath(root, ".")).toBeNull();
});

test("the library defaults to vendor/games at the repo root, and FRUIT_DIR moves it", () => {
  expect(fruitDir(undefined).endsWith(`${path.sep}vendor${path.sep}games`)).toBe(true);
  expect(fruitDir("/data/fruit")).toBe("/data/fruit");
});

test("types by extension, bytes for anything a game engine invents", () => {
  expect(fruitType("a/index.HTML")).toBe("text/html; charset=utf-8");
  expect(fruitType("a/build.wasm")).toBe("application/wasm");
  expect(fruitType("a/Build/game.data.unityweb")).toBe("application/octet-stream");
});

test("one byte range, clamped to the file; anything else sends the whole file", () => {
  expect(byteRange("bytes=0-99", 1000)).toEqual([0, 99]);
  expect(byteRange("bytes=900-", 1000)).toEqual([900, 999]);
  expect(byteRange("bytes=-100", 1000)).toEqual([900, 999]);
  expect(byteRange("bytes=500-5000", 1000)).toEqual([500, 999]);
  expect(byteRange("bytes=2000-", 1000)).toBeNull();
  expect(byteRange("bytes=0-1,5-9", 1000)).toBeNull();
  expect(byteRange(undefined, 1000)).toBeNull();
});
