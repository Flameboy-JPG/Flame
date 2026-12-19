import { expect, test } from "bun:test";
import { rgbToHsl } from "./color";

test("greys have no hue or saturation", () => {
  expect(rgbToHsl(0, 0, 0)).toEqual([0, 0, 0]);
  expect(rgbToHsl(255, 255, 255)).toEqual([0, 0, 1]);
  expect(rgbToHsl(51, 51, 51)).toEqual([0, 0, 0.2]);
});

test("the primaries and secondaries sit on the sixths of the wheel", () => {
  expect(rgbToHsl(255, 0, 0)).toEqual([0, 1, 0.5]);
  expect(rgbToHsl(255, 255, 0)).toEqual([1, 1, 0.5]);
  expect(rgbToHsl(0, 255, 0)).toEqual([2, 1, 0.5]);
  expect(rgbToHsl(0, 255, 255)).toEqual([3, 1, 0.5]);
  expect(rgbToHsl(0, 0, 255)).toEqual([4, 1, 0.5]);
  expect(rgbToHsl(255, 0, 255)).toEqual([5, 1, 0.5]);
});

test("a red leaning towards blue wraps to the end of the wheel, not below 0", () => {
  const [h] = rgbToHsl(255, 0, 128);
  expect(h).toBeGreaterThan(5);
  expect(h).toBeLessThan(6);
});

test("hue stays in sixths so each caller's own scaling rounds as before", () => {
  // (0, 1, 3) is one of the colours where `h * 60` gives exactly 220 but
  // `(h / 6) * 360` gives 219.99999999999997.
  const [h] = rgbToHsl(0, 1, 3);
  expect(h * 60).toBe(220);
  expect((h / 6) * 360).not.toBe(220);
});

test("lightness goes with the lighter side, saturation with its distance", () => {
  const [, s, l] = rgbToHsl(255, 128, 0);
  expect(l).toBeCloseTo(0.5, 2);
  expect(s).toBe(1);
  const [, s2, l2] = rgbToHsl(200, 150, 150);
  expect(l2).toBeCloseTo(0.686, 2);
  expect(s2).toBeCloseTo(0.3125, 3);
});
