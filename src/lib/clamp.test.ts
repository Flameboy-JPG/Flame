import { expect, test } from "bun:test";
import { clamp } from "./clamp";

test("holds a value inside the bounds", () => {
  expect(clamp(5, 0, 10)).toBe(5);
  expect(clamp(-3, 0, 10)).toBe(0);
  expect(clamp(11, 0, 10)).toBe(10);
  expect(clamp(0, 0, 10)).toBe(0);
  expect(clamp(10, 0, 10)).toBe(10);
  expect(clamp(-20, -12, 12)).toBe(-12);
});

test("infinities clamp to the bounds", () => {
  expect(clamp(Infinity, 1, 3)).toBe(3);
  expect(clamp(-Infinity, 1, 3)).toBe(1);
});

test("NaN stays NaN so the caller can tell", () => {
  expect(clamp(NaN, 0, 1)).toBeNaN();
});

test("bounds given the wrong way round give max", () => {
  expect(clamp(5, 10, 0)).toBe(0);
});
