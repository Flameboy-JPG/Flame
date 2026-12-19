import { expect, test } from "bun:test";
import { FLAKES_MAX, FLAKES_MIN, flakeCount, snowColor } from "./snow";

test("the flake count follows the screen's area, within its caps", () => {
  expect(flakeCount(1366, 768)).toBe(75);
  expect(flakeCount(375, 812)).toBe(FLAKES_MIN);
  expect(flakeCount(3840, 2160)).toBe(FLAKES_MAX);
  expect(flakeCount(0, 0)).toBe(FLAKES_MIN);
  expect(flakeCount(-5, 900)).toBe(FLAKES_MIN);
  expect(flakeCount(Infinity, 900)).toBe(FLAKES_MIN);
});

test("snow is white on a dark page and slate on a light one", () => {
  expect(snowColor("#0c0405")).toBe("rgba(255, 255, 255, 0.8)");
  expect(snowColor("#f7fbff")).toBe("rgba(90, 120, 160, 0.55)");
  expect(snowColor("#FFFFFF")).toBe("rgba(90, 120, 160, 0.55)");
  // A colour the canvas did not normalise reads as dark.
  expect(snowColor("rgba(0, 0, 0, 0)")).toBe("rgba(255, 255, 255, 0.8)");
  expect(snowColor("")).toBe("rgba(255, 255, 255, 0.8)");
});

test("a snow style from storage keeps each good field and defaults the rest", async () => {
  const { normalizeSnowStyle, SNOW_STYLE_DEFAULT } = await import("./snow");
  expect(normalizeSnowStyle(undefined)).toEqual(SNOW_STYLE_DEFAULT);
  expect(normalizeSnowStyle({ amount: "heavy", size: "huge", wind: "right" })).toEqual({
    ...SNOW_STYLE_DEFAULT,
    amount: "heavy",
    wind: "right",
  });
});

test("a snow style from a code or preset is all or nothing", async () => {
  const { parseSnowStyle } = await import("./snow");
  expect(parseSnowStyle({ amount: "light", size: "big", speed: "slow", wind: "left" })).toEqual({
    amount: "light", size: "big", speed: "slow", wind: "left",
  });
  expect(parseSnowStyle({ amount: "light", size: "big", speed: "slow" })).toBeNull();
  expect(parseSnowStyle({ amount: "light", size: "big", speed: "slow", wind: "up" })).toBeNull();
  expect(parseSnowStyle(["light"])).toBeNull();
});

test("snow style codes round-trip and refuse anything else", async () => {
  const { snowStyleCode, snowStyleFromCode, SNOW_STYLE_DEFAULT } = await import("./snow");
  expect(snowStyleCode(SNOW_STYLE_DEFAULT)).toBe("1111");
  const s = { amount: "heavy", size: "small", speed: "fast", wind: "right" } as const;
  expect(snowStyleFromCode(snowStyleCode(s))).toEqual(s);
  for (const bad of ["3111", "111", "11110", "a111", 1111, null]) expect(snowStyleFromCode(bad)).toBeNull();
});

test("heavy snow is capped so a big screen cannot drop frames", async () => {
  const { snowParams, SNOW_STYLE_DEFAULT } = await import("./snow");
  expect(snowParams({ ...SNOW_STYLE_DEFAULT, amount: "heavy" }, 3840, 2160).count).toBe(180);
  expect(snowParams(SNOW_STYLE_DEFAULT, 1366, 768).count).toBe(75);
  expect(snowParams({ ...SNOW_STYLE_DEFAULT, amount: "light" }, 1366, 768).count).toBe(38);
  expect(snowParams({ ...SNOW_STYLE_DEFAULT, wind: "left" }, 1366, 768).wind).toBe(-1);
});
