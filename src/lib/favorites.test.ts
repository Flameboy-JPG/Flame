import { afterAll, beforeEach, expect, test } from "bun:test";
import { getFavs, isRemovedLaunch, saveFavs } from "./favorites";

const g = globalThis as Record<string, unknown>;
const hadStorage = "localStorage" in g;
const savedStorage = g.localStorage;
let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

afterAll(() => {
  if (hadStorage) g.localStorage = savedStorage;
  else delete g.localStorage;
});

test("an empty or unreadable list is []", () => {
  expect(getFavs()).toEqual([]);
  store.set("cherri_favorites", "");
  expect(getFavs()).toEqual([]);
  store.set("cherri_favorites", "{not json");
  expect(getFavs()).toEqual([]);
});

test("lumin ids are dropped on read, not rewritten", () => {
  store.set("cherri_favorites", '["lumin:42","/fruit/a.html"]');
  expect(getFavs()).toEqual(["/fruit/a.html"]);
  expect(store.get("cherri_favorites")).toBe('["lumin:42","/fruit/a.html"]');
  expect(isRemovedLaunch("lumin:42")).toBe(true);
  for (const live of ["/stores/a.html", "./a.html", "https://x.test/a", "http://x.test/a", "idb:1", "emu:1", "arcade:1:nes", "a"]) {
    expect(isRemovedLaunch(live)).toBe(false);
  }
});

test("the list is stored as a plain JSON array under cherri_favorites", () => {
  saveFavs(["a", "b"]);
  expect(store.get("cherri_favorites")).toBe('["a","b"]');
  expect(getFavs()).toEqual(["a", "b"]);
});
