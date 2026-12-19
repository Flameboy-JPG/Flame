import { describe, expect, test } from "bun:test";
import { canAutoReload, updateAction } from "./updateAction";

const BASE = "https://cdn.jsdelivr.net/gh/cherriunblocked/svg@main/";
const OFFICIAL = "https://cdn.jsdelivr.net/gh/cherriunblocked/svg/index.svg#/chat";

describe("updateAction", () => {
  test("same id, nothing to say", () => {
    expect(updateAction("abc123", "abc123", OFFICIAL, BASE)).toBe("none");
  });
  test("official host with a newer build offers a reload", () => {
    expect(updateAction("abc123", "def456", OFFICIAL, BASE)).toBe("reload");
    expect(updateAction("abc123", "def456", "https://fastly.jsdelivr.net/gh/cherriunblocked/svg@main/index.svg", BASE)).toBe("reload");
  });
  test("a fork or another host is sent to the official link", () => {
    expect(updateAction("abc123", "def456", "https://cdn.jsdelivr.net/gh/lurexh/svg/index.svg", BASE)).toBe("official");
    expect(updateAction("abc123", "def456", "https://example.org/svg/index.svg", BASE)).toBe("official");
  });
  test("dev and dirty builds never prompt", () => {
    expect(updateAction("dev", "def456", OFFICIAL, BASE)).toBe("none");
    expect(updateAction("abc123-dirty", "def456", OFFICIAL, BASE)).toBe("none");
  });
  test("a malformed answer never prompts", () => {
    expect(updateAction("abc123", undefined, OFFICIAL, BASE)).toBe("none");
    expect(updateAction("abc123", "", OFFICIAL, BASE)).toBe("none");
    expect(updateAction("abc123", 5, OFFICIAL, BASE)).toBe("none");
  });
  test("canAutoReload enforces the 60 s reload loop guard", () => {
    const now = 1_750_000_000_000;
    expect(canAutoReload(0, now)).toBe(true);
    expect(canAutoReload(Number.NaN, now)).toBe(true);
    expect(canAutoReload(now - 60_000, now)).toBe(true);
    expect(canAutoReload(now - 5_000, now)).toBe(false);
    expect(canAutoReload(now - 59_999, now)).toBe(false);
  });
});
