import { describe, expect, test } from "bun:test";
import { canonicalJson, hash64, stableHash } from "./stableHash";

describe("stableHash", () => {
  test("is independent of key order at every depth", () => {
    const a = { b: 1, a: { y: [1, { k: 2, j: 3 }], x: "s" } };
    const b = { a: { x: "s", y: [1, { j: 3, k: 2 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(stableHash(a)).toBe(stableHash(b));
  });

  test("changes when the data changes", () => {
    expect(stableHash({ a: 1 })).not.toBe(stableHash({ a: 2 }));
    expect(stableHash([1, 2])).not.toBe(stableHash([2, 1]));
  });

  test("hash64 lane one is standard 32-bit FNV-1a", () => {
    expect(hash64("").slice(0, 8)).toBe("811c9dc5");
    expect(hash64("a").slice(0, 8)).toBe("e40c292c");
    expect(hash64("a")).toHaveLength(16);
  });

  test("hashes a few MB fast", () => {
    const big = "x".repeat(4_000_000);
    const t0 = performance.now();
    hash64(big);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
