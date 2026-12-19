import { describe, expect, test } from "bun:test";
import { measureMemory, parseAnonymousBytes } from "./rssWatchdog";

describe("parseAnonymousBytes", () => {
  test("reads the Anonymous line of a smaps_rollup dump", () => {
    const dump = [
      "00400000-7fff0000 ---p 00000000 00:00 0    [rollup]",
      "Rss:              516608 kB",
      "Anonymous:        458752 kB",
      "Swap:                  0 kB",
    ].join("\n");
    expect(parseAnonymousBytes(dump)).toBe(458752 * 1024);
  });

  test("reads the RssAnon line of /proc/self/status", () => {
    const status = ["Name:\tbun", "VmRSS:\t  516608 kB", "RssAnon:\t  458752 kB", "RssFile:\t   57856 kB"].join("\n");
    expect(parseAnonymousBytes(status)).toBe(458752 * 1024);
  });

  test("returns null when the line is missing", () => {
    expect(parseAnonymousBytes("Rss: 1 kB\n")).toBeNull();
    expect(parseAnonymousBytes("")).toBeNull();
  });
});

describe("measureMemory", () => {
  test("returns a positive byte count and names its source", () => {
    const m = measureMemory();
    expect(m.bytes).toBeGreaterThan(0);
    expect(["anonymous", "rss"]).toContain(m.kind);
  });
});
