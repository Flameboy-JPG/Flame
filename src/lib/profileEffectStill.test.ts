import { expect, test } from "bun:test";
import { profileEffectStillName } from "./profileEffectStill";

test("the still takes the asset's name with a .webp extension", () => {
  expect(profileEffectStillName("doves.png")).toBe("doves.webp");
  expect(profileEffectStillName("hallelujamountains.png")).toBe("hallelujamountains.webp");
});

test("only the last extension is replaced", () => {
  expect(profileEffectStillName("aurora.v2.gif")).toBe("aurora.v2.webp");
});

test("a name with no extension, or a leading dot only, is kept whole", () => {
  expect(profileEffectStillName("aurora")).toBe("aurora.webp");
  expect(profileEffectStillName(".png")).toBe(".png.webp");
});
