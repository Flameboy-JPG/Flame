import { expect, test } from "bun:test";
import { sameSet } from "./sameSet";

test("sets with the same members are the same, whatever the order", () => {
  expect(sameSet(new Set(), new Set())).toBe(true);
  expect(sameSet(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
});

test("a different member or a different size is not", () => {
  expect(sameSet(new Set(["a"]), new Set(["b"]))).toBe(false);
  expect(sameSet(new Set(["a"]), new Set(["a", "b"]))).toBe(false);
  expect(sameSet(new Set(["a", "b"]), new Set(["a"]))).toBe(false);
});
