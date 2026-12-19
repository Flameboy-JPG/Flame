import { describe, expect, test } from "bun:test";
import {
  isPerfMode,
  isSlowFrames,
  normalizePerfSetting,
  PERF_POLL_FACTOR,
  PROBE_MIN_FRAMES,
  resolvePerfMode,
  scalePoll,
  SLOW_FRAME_MS,
  weakReason,
  pollMs,
} from "./perfMode";

const frames = (ms: number, n = 40) => Array.from({ length: n }, () => ms);

describe("normalizePerfSetting", () => {
  test("keeps the three values and falls back to auto", () => {
    expect(normalizePerfSetting("on")).toBe("on");
    expect(normalizePerfSetting("off")).toBe("off");
    expect(normalizePerfSetting("auto")).toBe("auto");
    expect(normalizePerfSetting(undefined)).toBe("auto");
    expect(normalizePerfSetting(true)).toBe("auto");
    expect(normalizePerfSetting("ON")).toBe("auto");
  });
});

describe("weakReason", () => {
  test("a strong or unreported device is not weak", () => {
    expect(weakReason({})).toBeNull();
    expect(weakReason({ cores: 8, memory: 8 })).toBeNull();
    expect(weakReason({ cores: 0, memory: 0 })).toBeNull();
    expect(weakReason({ cores: Number.NaN })).toBeNull();
  });

  test("4 GB of memory or less is weak, 8 is not", () => {
    expect(weakReason({ cores: 8, memory: 4 })).toBe("low memory");
    expect(weakReason({ cores: 8, memory: 0.5 })).toBe("low memory");
    expect(weakReason({ cores: 8, memory: 8 })).toBeNull();
  });

  test("4 cores or fewer is weak, 6 is not", () => {
    expect(weakReason({ cores: 4 })).toBe("few processor cores");
    expect(weakReason({ cores: 2 })).toBe("few processor cores");
    expect(weakReason({ cores: 6 })).toBeNull();
  });

  test("data saver and a slow probe count", () => {
    expect(weakReason({ cores: 8, saveData: true })).toBe("data saver is on");
    expect(weakReason({ cores: 8, slowFrames: true })).toBe("slow frame rate");
  });

  test("memory is named first when several apply", () => {
    expect(weakReason({ cores: 2, memory: 2, saveData: true })).toBe("low memory");
  });
});

describe("resolvePerfMode", () => {
  const weak = { cores: 2 };
  const strong = { cores: 12, memory: 8 };

  test("on and off ignore the device", () => {
    expect(resolvePerfMode("on", strong)).toBe(true);
    expect(resolvePerfMode("off", weak)).toBe(false);
  });

  test("auto follows the device", () => {
    expect(resolvePerfMode("auto", weak)).toBe(true);
    expect(resolvePerfMode("auto", strong)).toBe(false);
  });
});

describe("isSlowFrames", () => {
  test("a steady 60fps is not slow", () => {
    expect(isSlowFrames(frames(16.7))).toBe(false);
  });

  test("a steady 20fps is slow", () => {
    expect(isSlowFrames(frames(50))).toBe(true);
  });

  test("the threshold is the median, not one long frame", () => {
    const mostlyFast = [...frames(16.7, 39), 400];
    expect(isSlowFrames(mostlyFast)).toBe(false);
    const mostlySlow = [...frames(60, 25), ...frames(16.7, 15)];
    expect(isSlowFrames(mostlySlow)).toBe(true);
  });

  test("exactly the limit is not slow", () => {
    expect(isSlowFrames(frames(SLOW_FRAME_MS))).toBe(false);
  });

  test("too few frames is no verdict", () => {
    expect(isSlowFrames(frames(200, PROBE_MIN_FRAMES - 1))).toBe(false);
    expect(isSlowFrames([])).toBe(false);
  });

  test("does not reorder the caller's array", () => {
    const input = [50, 10, 30, ...frames(20, 30)];
    const copy = [...input];
    isSlowFrames(input);
    expect(input).toEqual(copy);
  });
});

describe("polling", () => {
  test("stretches an interval only when the mode is on", () => {
    expect(scalePoll(5000, false)).toBe(5000);
    expect(scalePoll(5000, true)).toBe(5000 * PERF_POLL_FACTOR);
  });

  test("pollMs follows the live mode (off in a test run)", () => {
    expect(isPerfMode()).toBe(false);
    expect(pollMs(3000)).toBe(3000);
  });
});
