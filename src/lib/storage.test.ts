import { afterAll, beforeEach, expect, test } from "bun:test";
import { isDeviceKey, readJson, writeJson } from "./storage";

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

test("a missing or empty key reads as the fallback", () => {
  expect(readJson("k", [])).toEqual([]);
  expect(readJson("k", null)).toBeNull();
  store.set("k", "");
  expect(readJson("k", { a: 1 })).toEqual({ a: 1 });
});

test("text that is not JSON reads as the fallback", () => {
  store.set("k", "{nope");
  expect(readJson("k", [1])).toEqual([1]);
});

test("a blocked localStorage reads as the fallback", () => {
  g.localStorage = {
    getItem: () => {
      throw new Error("denied");
    },
  };
  expect(readJson("k", "fb")).toBe("fb");
});

test("the stored value comes back as parsed, whatever its shape", () => {
  store.set("k", '{"a":[1,2]}');
  expect(readJson("k", {})).toEqual({ a: [1, 2] });
  // A stored literal is a value, not a miss: callers that treat null or a
  // wrong shape as empty rely on getting it back unchanged.
  store.set("k", "null");
  expect(readJson<unknown>("k", [])).toBeNull();
  store.set("k", '"str"');
  expect(readJson<unknown>("k", [])).toBe("str");
});

test("writeJson stores the JSON text and readJson reads it back", () => {
  writeJson("k", { a: [1, "b"] });
  expect(store.get("k")).toBe('{"a":[1,"b"]}');
  expect(readJson<unknown>("k", null)).toEqual({ a: [1, "b"] });
});

test("writeJson lets a failed setItem throw", () => {
  g.localStorage = {
    setItem: () => {
      throw new Error("quota");
    },
  };
  expect(() => writeJson("k", 1)).toThrow("quota");
});

test("isDeviceKey is true for the device ids and nothing else", () => {
  for (const k of ["cherri_dev", "cherri_dev_hello", "cherri_dev_sync", "cherri_device", "cherri_device_synced", "cherri_visitor_token"])
    expect(isDeviceKey(k)).toBe(true);
  for (const k of ["", "cherri_settings", "cherri_visitor_token2", "cherri_visitor", "xcherri_dev", "Cherri_dev", "session_token", "cherri_music_queue_v1"])
    expect(isDeviceKey(k)).toBe(false);
});
