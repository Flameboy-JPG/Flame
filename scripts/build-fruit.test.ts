import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fruitCatalog, titleOf } from "./build-fruit.ts";

function library(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "fruit-"));
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "<!doctype html>");
  }
  return dir;
}

test("folders, atlas folders and single pages are all games, and a folder without a page is not", () => {
  const dir = library(["slope/index.html", "atlas-games/2048-Cupcakes/index.html", "html/wordle.html", "notagame/readme.md"]);
  expect(fruitCatalog(dir, new Set()).map((g) => g.path)).toEqual(["atlas-games/2048-Cupcakes/index.html", "slope/index.html", "html/wordle.html"]);
});

test("the first copy of a name wins, hidden entries are left out, and the list is sorted by name", () => {
  const dir = library(["driftboss/index.html", "atlas-games/driftboss/index.html", "3kh0v4/index.html", "ovo/index.html"]);
  expect(fruitCatalog(dir, new Set()).map((g) => [g.name, g.path])).toEqual([
    ["Drift Boss", "driftboss/index.html"],
    ["OvO", "ovo/index.html"],
  ]);
});

test("a cover is named only when its file exists, and a second copy uses the first one's", () => {
  const dir = library(["slope/index.html", "papaburger/index.html", "vex/index.html"]);
  const byId = Object.fromEntries(fruitCatalog(dir, new Set(["slope", "papasburgeria"])).map((g) => [g.id, g.img]));
  expect(byId).toEqual({ slope: "assets/img/fruit/slope.webp", papaburger: "assets/img/fruit/papasburgeria.webp", vex: undefined });
});

test("a name with no override is spaced out and capitalised", () => {
  expect(titleOf("space-waves2")).toBe("Space Waves 2");
  expect(titleOf("gd")).toBe("Geometry Dash");
});
