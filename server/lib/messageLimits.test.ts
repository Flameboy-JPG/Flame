import { describe, expect, test } from "bun:test";
import { PERMISSIONS } from "./permissions";
import {
  MAX_MESSAGE_LENGTH,
  MAX_REQUEST_MESSAGE_LENGTH,
  MEDIA_COOLDOWN_MS,
  mediaCooldownLeft,
  messageLimit,
  neutralizeHeadings,
} from "./messageLimits";

describe("messageLimit", () => {
  test("members and mods get 2000, the admin tier and owners no cap of their own", () => {
    expect(messageLimit(0)).toBe(MAX_MESSAGE_LENGTH);
    expect(messageLimit(PERMISSIONS.BAN_MEMBERS | PERMISSIONS.MANAGE_MESSAGES)).toBe(MAX_MESSAGE_LENGTH);
    expect(messageLimit(PERMISSIONS.MANAGE_PROFILES)).toBe(Infinity);
    expect(messageLimit(PERMISSIONS.ADMINISTRATOR)).toBe(Infinity);
  });

  test("the ceiling that turns a request away sits far above what a member may send", () => {
    expect(MAX_REQUEST_MESSAGE_LENGTH).toBeGreaterThan(MAX_MESSAGE_LENGTH * 10);
  });
});

describe("mediaCooldownLeft", () => {
  test("none before the first, counts down, then clears", () => {
    expect(mediaCooldownLeft(undefined, 1000)).toBe(0);
    expect(mediaCooldownLeft(1000, 1000)).toBe(MEDIA_COOLDOWN_MS);
    expect(mediaCooldownLeft(1000, 6000)).toBe(MEDIA_COOLDOWN_MS - 5000);
    expect(mediaCooldownLeft(1000, 1000 + MEDIA_COOLDOWN_MS)).toBe(0);
  });
});

describe("neutralizeHeadings", () => {
  const defused = (s: string) => /^#{1,3}\s/.test(s);
  test("breaks # ## ### at the start of a line", () => {
    for (const h of ["# big", "## bigger", "### biggest"]) {
      const out = neutralizeHeadings(h);
      expect(defused(out)).toBe(false);
      expect(out.replace("​", "")).toBe(h);
    }
  });
  test("leaves hashtags, #### and mid-line hashes alone", () => {
    for (const s of ["#1 fan", "#### four", "see # here", "tag #general"]) {
      expect(neutralizeHeadings(s)).toBe(s);
    }
  });
  test("handles every line, and leaves code fences untouched", () => {
    const src = "# a\ntext\n```py\n# comment\n```\n## b";
    const out = neutralizeHeadings(src).split("\n");
    expect(defused(out[0])).toBe(false);
    expect(out[3]).toBe("# comment");
    expect(defused(out[5])).toBe(false);
  });
});
