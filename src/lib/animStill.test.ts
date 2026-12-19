import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canAnimate, isAnimatedImage } from "./animStill";

const file = (rel: string) => new Uint8Array(readFileSync(resolve(import.meta.dir, "../../public/elements", rel)).subarray(0, 4096));

test("an animated WebP, a still WebP", () => {
  expect(isAnimatedImage(file("emoji/snow/foxspin.webp"))).toBe(true);
  expect(isAnimatedImage(file("emoji/dominum/cry.webp"))).toBe(false);
});

test("an animated PNG is told from a plain one by acTL before IDAT", () => {
  const png = (chunks: string[]) => {
    const out = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (const type of chunks) out.push(0, 0, 0, 0, ...[...type].map((c) => c.charCodeAt(0)), 0, 0, 0, 0);
    return new Uint8Array(out);
  };
  expect(isAnimatedImage(png(["IHDR", "acTL", "IDAT"]))).toBe(true);
  expect(isAnimatedImage(png(["IHDR", "IDAT", "acTL"]))).toBe(false);
  expect(isAnimatedImage(png(["IHDR", "IDAT"]))).toBe(false);
});

test("a GIF is animated when it carries the loop extension", () => {
  const bytes = (text: string) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));
  expect(isAnimatedImage(bytes("GIF89a\0\0\0\0!\xFF\x0BNETSCAPE2.0\x03\x01\0\0\0"))).toBe(true);
  expect(isAnimatedImage(bytes("GIF89a\0\0\0\0,\0\0\0\0"))).toBe(false);
});

test("anything else, or nothing, is not animated", () => {
  expect(isAnimatedImage(new Uint8Array())).toBe(false);
  expect(isAnimatedImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
});

test("only files that can hold an animation are read", () => {
  expect(canAnimate("/uploads/pfps/a-1.webp")).toBe(true);
  expect(canAnimate("https://x.test/a.GIF?v=2")).toBe(true);
  expect(canAnimate("/uploads/chat/a.jpg")).toBe(false);
  expect(canAnimate("/favicon.svg")).toBe(false);
});
