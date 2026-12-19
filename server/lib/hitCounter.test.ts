import { expect, test } from "bun:test";
import { envCount, HitCounter } from "./hitCounter";

test("says keep once, on the hit that reaches the threshold", () => {
  const c = new HitCounter(3, 100);
  expect([c.hit("a"), c.hit("a"), c.hit("a"), c.hit("a"), c.hit("a")]).toEqual([false, false, true, false, false]);
});

test("hits closer together than the gap count once", () => {
  let t = 0;
  const c = new HitCounter(2, 100, 1000, () => t);
  expect(c.hit("a")).toBe(false);
  t = 500;
  expect(c.hit("a")).toBe(false);
  t = 999;
  expect(c.hit("a")).toBe(false);
  t = 1000;
  expect(c.hit("a")).toBe(true);
});

test("a key marked kept is never asked for", () => {
  const c = new HitCounter(1, 100);
  c.markKept("a");
  expect(c.hit("a")).toBe(false);
  c.hit("b");
  c.markKept("b");
  expect(c.hit("b")).toBe(false);
});

test("drops the least recently used key past the cap", () => {
  const c = new HitCounter(2, 2);
  c.hit("a");
  c.hit("b");
  c.hit("a"); // a is now the most recent, and reaches the threshold
  c.hit("c"); // evicts b
  expect(c.size).toBe(2);
  expect(c.hit("b")).toBe(false); // starts over at one
  expect(c.hit("b")).toBe(true);
});

test("envCount takes positive integers only", () => {
  expect(envCount("4", 3)).toBe(4);
  expect(envCount("", 3)).toBe(3);
  expect(envCount(undefined, 3)).toBe(3);
  expect(envCount("0", 3)).toBe(3);
  expect(envCount("2.5", 3)).toBe(3);
  expect(envCount("x", 3)).toBe(3);
});
