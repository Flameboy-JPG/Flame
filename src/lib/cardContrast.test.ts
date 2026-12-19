import { describe, expect, test } from "bun:test";
import { cardInk, contrastRatio, parseHexColor } from "./cardContrast";

describe("parseHexColor", () => {
  test("reads 3 and 6 digit hex, ignores alpha, rejects the rest", () => {
    expect(parseHexColor("#fff")).toEqual([255, 255, 255]);
    expect(parseHexColor("#ff9d5c")).toEqual([255, 157, 92]);
    expect(parseHexColor("#ff9d5c80")).toEqual([255, 157, 92]);
    expect(parseHexColor("rgb(1,2,3)")).toBeNull();
    expect(parseHexColor("red")).toBeNull();
  });
});

describe("cardInk", () => {
  test("dark gradient gets light ink with no scrim", () => {
    const ink = cardInk("#101820", "#1b2a41")!;
    expect(ink.mode).toBe("light");
    expect(ink.scrim).toBe(0);
  });

  test("pale gradient gets dark ink", () => {
    expect(cardInk("#fef9c3", "#fde68a")!.mode).toBe("dark");
  });

  test("a pair that fails both inks gets a scrim, and then passes", () => {
    const ink = cardInk("#ff0000", "#00ffff")!;
    expect(ink.scrim).toBeGreaterThan(0);
    const muted = parseHexColor(ink.muted)!;
    const top = parseHexColor("#ff0000")!;
    const bottom = parseHexColor("#00ffff")!;
    for (const base of [top, bottom]) {
      const under = (ink.mode === "light"
        ? base.map((v) => v * (1 - ink.scrim))
        : base.map((v) => v + (255 - v) * ink.scrim)) as [number, number, number];
      expect(contrastRatio(under, muted)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("hot pink to orange (the default picker pair) is readable", () => {
    const ink = cardInk("#ff9d5c", "#ff4d97")!;
    expect(["light", "dark"]).toContain(ink.mode);
    expect(ink.scrim).toBeLessThanOrEqual(0.6);
  });

  test("non-hex input leaves the theme alone", () => {
    expect(cardInk("rgb(0,0,0)", "#fff")).toBeNull();
  });
});
