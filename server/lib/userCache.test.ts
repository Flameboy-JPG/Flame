import { describe, expect, test } from "bun:test";
import { LruCache, invalidateAll, invalidateUser, onInvalidate } from "./userCache";

describe("LruCache", () => {
  test("expires entries after the ttl", () => {
    let now = 0;
    const c = new LruCache<number>("ttl-test", 10, 100, () => now);
    c.set("a", 1);
    expect(c.get("a")).toBe(1);
    now = 101;
    expect(c.get("a")).toBeUndefined();
    expect(c.misses).toBe(1);
  });

  test("prune drops what expired and keeps the rest", () => {
    let now = 0;
    const c = new LruCache<number>("prune-test", 10, 100, () => now);
    c.set("old", 1);
    now = 50;
    c.set("fresh", 2);
    now = 120;
    c.prune();
    expect(c.size).toBe(1);
    expect(c.get("fresh")).toBe(2);
  });

  test("evicts the least recently used entry at capacity", () => {
    const c = new LruCache<number>("lru-test", 2, 10_000, () => 0);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a"); // a is now the most recent
    c.set("c", 3);
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe(1);
    expect(c.get("c")).toBe(3);
  });

  test("a cache not keyed by user survives both invalidations", () => {
    const perUser = new LruCache<number>("per-user-test", 10, 10_000, () => 0);
    const shared = new LruCache<number>("shared-test", 10, 10_000, () => 0, false);
    perUser.set("u1", 1);
    shared.set("u1", 1);
    shared.set("some search", 2);
    invalidateUser("u1");
    expect(perUser.get("u1")).toBeUndefined();
    expect(shared.get("u1")).toBe(1);
    perUser.set("u1", 1);
    invalidateAll();
    expect(perUser.get("u1")).toBeUndefined();
    expect(shared.get("some search")).toBe(2);
  });

  test("getOrLoad calls the loader once until invalidated", async () => {
    const c = new LruCache<string>("load-test", 10, 10_000, () => 0);
    let loads = 0;
    const load = async () => `v${++loads}`;
    expect(await c.getOrLoad("u1", load)).toBe("v1");
    expect(await c.getOrLoad("u1", load)).toBe("v1");
    invalidateUser("u1");
    expect(await c.getOrLoad("u1", load)).toBe("v2");
    expect(loads).toBe(2);
  });

  test("invalidateAll empties every registered cache and notifies listeners", () => {
    const a = new LruCache<number>("all-a", 10, 10_000, () => 0);
    const b = new LruCache<number>("all-b", 10, 10_000, () => 0);
    a.set("x", 1);
    b.set("y", 2);
    const seen: (string | null)[] = [];
    onInvalidate((id) => seen.push(id));
    invalidateAll();
    expect(a.size).toBe(0);
    expect(b.size).toBe(0);
    expect(seen).toEqual([null]);
  });
});
