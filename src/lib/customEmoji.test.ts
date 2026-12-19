import { expect, test } from "bun:test";
import { existsSync } from "fs";
import { join } from "path";
import { CUSTOM_EMOJI, CUSTOM_EMOJI_PACKS, customEmojiUrl, searchCustomEmoji } from "./customEmoji";

// The registry is hand-written beside files in /public, so a typo in either
// is a broken image in chat rather than a build error.
test("every pack emoji has a file and a name no other emoji uses", () => {
  const names = CUSTOM_EMOJI.map((e) => e.name);
  expect(new Set(names).size).toBe(names.length);
  for (const { emoji } of CUSTOM_EMOJI_PACKS) {
    for (const e of emoji) {
      const file = e.url.slice(e.url.indexOf("elements/"));
      expect(existsSync(join(import.meta.dir, "../../public", file))).toBe(true);
    }
  }
});

test("winter emoji resolve and are found by their pack-less name and keywords", () => {
  expect(customEmojiUrl(":w_cocoa:")).toContain("elements/emoji/winter/cocoa.webp");
  expect(customEmojiUrl(":w_nope:")).toBeNull();
  expect(searchCustomEmoji("cocoa").map((e) => e.name)).toContain("w_cocoa");
  expect(searchCustomEmoji("brr").map((e) => e.name)).toContain("w_cold");
  expect(customEmojiUrl(":s_foxspin:")).toContain("elements/emoji/snow/foxspin.webp");
});
