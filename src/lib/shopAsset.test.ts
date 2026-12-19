import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decorationSources, effectSources } from "./shopAsset";

// An APNG's acTL chunk carries a play count; anything but 0 freezes on the
// last frame. Exporters default to 1, and the winter effects shipped that way.
function apngPlays(buf: Buffer): number | null {
  for (let i = 8; i + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString("latin1", i + 4, i + 8);
    if (type === "acTL") return buf.readUInt32BE(i + 12);
    if (type === "IDAT") return null;
    i += 12 + len;
  }
  return null;
}

test("every built-in animated decoration and effect loops forever", () => {
  const once: string[] = [];
  for (const dir of ["pfpdeco", "profiledeco"]) {
    const abs = join(import.meta.dir, "../../public/elements", dir);
    for (const file of readdirSync(abs).filter((f) => f.endsWith(".png"))) {
      const plays = apngPlays(readFileSync(join(abs, file)));
      if (plays !== null && plays !== 0) once.push(`${dir}/${file}`);
    }
  }
  expect(once).toEqual([]);
});

test("a built-in decoration tries each extension, each with its still", () => {
  const s = decorationSources({ asset: "spirits.png" });
  expect(s[0].anim.endsWith("elements/pfpdeco/spirits.png")).toBe(true);
  expect(s[0].still?.endsWith("elements/pfpdeco-still/spirits.png")).toBe(true);
  expect(s.map((x) => x.anim.split("/").pop())).toEqual(["spirits.png", "spirits.gif", "spirits.apng", "spirits.webp"]);
});

test("an uploaded image is one source through mediaUrl", () => {
  const s = decorationSources({ url: "/uploads/shop/a.png", stillUrl: "/uploads/shop/a.still.webp" });
  expect(s).toHaveLength(1);
  expect(s[0].anim.endsWith("/uploads/shop/a.png")).toBe(true);
  expect(s[0].still?.endsWith("/uploads/shop/a.still.webp")).toBe(true);
});

test("an effect's still is the shared webp poster", () => {
  const s = effectSources({ asset: "doves.png" });
  expect(s[0].anim.endsWith("elements/profiledeco/doves.png")).toBe(true);
  expect(s.every((x) => x.still?.endsWith("elements/profiledeco-still/doves.webp"))).toBe(true);
});

test("nothing to draw gives no sources", () => {
  expect(decorationSources({ style: "neon" })).toEqual([]);
  expect(effectSources({})).toEqual([]);
});
