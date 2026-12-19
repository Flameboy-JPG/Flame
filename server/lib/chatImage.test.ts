import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { CHAT_IMAGE_MAX_EDGE, chatImageStill, shrinkChatImage } from "./chatImage";

// Random noise so PNG/GIF can't compress it under the size threshold.
const noise = (width: number, height: number) =>
  sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });

test("a big image is scaled to the max edge and stored as webp", async () => {
  const input = await noise(3000, 1000).png().toBuffer();
  const out = await shrinkChatImage(input);
  expect(out?.ext).toBe("webp");
  const meta = await sharp(out!.data).metadata();
  expect(meta.format).toBe("webp");
  expect(meta.width).toBe(CHAT_IMAGE_MAX_EDGE);
  expect(meta.height).toBe(533);
  expect(out!.data.length).toBeLessThan(input.length);
});

test("small files and animations are kept as uploaded", async () => {
  expect(await shrinkChatImage(await noise(64, 64).png().toBuffer())).toBeNull();
  const frames = await Promise.all([0, 1, 2].map(() => noise(400, 400).png().toBuffer()));
  const gif = await sharp(frames, { join: { animated: true } }).gif().toBuffer();
  expect(gif.length).toBeGreaterThan(200 * 1024);
  expect((await sharp(gif).metadata()).pages).toBe(3);
  expect(await shrinkChatImage(gif)).toBeNull();
});

const decode = (dataUrl: string | null) => {
  expect(dataUrl).toStartWith("data:image/jpeg;base64,");
  return sharp(Buffer.from(dataUrl!.split(",")[1], "base64")).metadata();
};

test("a stored upload becomes a small JPEG still, an animation a strip of three frames", async () => {
  const dir = path.join(process.cwd(), "public", "uploads", "chat");
  await fs.mkdir(dir, { recursive: true });
  const tag = `test-${randomBytes(6).toString("hex")}`;
  const names = [`${tag}.png`, `${tag}.gif`, `dm-${tag}.png`, `${tag}-big.png`];
  const frames = await Promise.all([0, 1, 2].map(() => noise(200, 100).png().toBuffer()));
  try {
    await fs.writeFile(path.join(dir, names[0]), await noise(2000, 600).png().toBuffer());
    await fs.writeFile(path.join(dir, names[1]), await sharp(frames, { join: { animated: true } }).gif().toBuffer());
    await fs.writeFile(path.join(dir, names[2]), frames[0]);
    // 9 MB of noise: over what is read off the disk for this.
    await fs.writeFile(path.join(dir, names[3]), await noise(3000, 1000).png().toBuffer());
    const signal = AbortSignal.timeout(20_000);

    const still = await decode(await chatImageStill(`/uploads/chat/${names[0]}`, signal));
    expect([still.width, still.height]).toEqual([1024, 307]);
    const strip = await decode(await chatImageStill(`/uploads/chat/${names[1]}`, signal));
    expect([strip.width, strip.height]).toEqual([600, 100]);

    // DM uploads share the folder and never leave the server.
    expect(await chatImageStill(`/uploads/chat/${names[2]}`, signal)).toBeNull();
    expect(await chatImageStill(`/uploads/chat/${names[3]}`, signal)).toBeNull();
    expect(await chatImageStill(`/uploads/chat/${tag}-gone.png`, signal)).toBeNull();
    expect(await chatImageStill(`/uploads/chat/../../../package.json`, signal)).toBeNull();
    expect(await chatImageStill("https://example.com/a.gif", signal)).toBeNull();
    expect(await chatImageStill(`/uploads/chat/${names[0]}`, AbortSignal.abort())).toBeNull();
  } finally {
    await Promise.all(names.map((n) => fs.rm(path.join(dir, n), { force: true })));
  }
});
