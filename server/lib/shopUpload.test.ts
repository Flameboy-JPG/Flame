import { expect, test } from "bun:test";
import sharp from "sharp";
import { checkShopImage, makeStill, shopImageMime } from "./shopUpload";

test("only transparent-capable types are accepted", () => {
  expect(shopImageMime("image/png")).toBe("png");
  expect(shopImageMime("image/gif")).toBe("gif");
  expect(shopImageMime("image/webp")).toBe("webp");
  expect(shopImageMime("image/jpeg")).toBeNull();
  expect(shopImageMime("text/plain")).toBeNull();
});

test("decorations must be square and inside the size range", () => {
  expect(checkShopImage({ width: 288, height: 288 }, "avatar_decoration")).toBeNull();
  expect(checkShopImage({ width: 288, height: 300 }, "avatar_decoration")).toMatch(/square/);
  expect(checkShopImage({ width: 64, height: 64 }, "avatar_decoration")).toMatch(/128/);
  expect(checkShopImage({ width: 2048, height: 2048 }, "avatar_decoration")).toMatch(/1024/);
  expect(checkShopImage({ width: 450, height: 880 }, "profile_effect")).toBeNull();
  expect(checkShopImage({ width: 450, height: 1100 }, "profile_effect")).toMatch(/1024/);
});

test("a still is a webp sized for its slot", async () => {
  const png = await sharp({ create: { width: 288, height: 288, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
  const deco = await sharp(await makeStill(png, "avatar_decoration")).metadata();
  expect(deco.format).toBe("webp");
  expect(deco.width).toBeLessThanOrEqual(288);
  const tall = await sharp({ create: { width: 450, height: 880, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }).png().toBuffer();
  const effect = await sharp(await makeStill(tall, "profile_effect")).metadata();
  expect([effect.width, effect.height]).toEqual([288, 160]);
});
