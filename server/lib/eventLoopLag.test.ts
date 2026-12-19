import { beforeEach, describe, expect, test } from "bun:test";
import {
  eventLoopLagStats,
  percentile,
  recordLagSample,
  resetEventLoopLag,
} from "./eventLoopLag";

beforeEach(() => resetEventLoopLag());

describe("percentile", () => {
  test("nearest rank on a known series", () => {
    const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentile(s, 50)).toBe(5);
    expect(percentile(s, 99)).toBe(10);
    expect(percentile(s, 0)).toBe(1);
  });

  test("empty input is zero, not NaN", () => {
    expect(percentile([], 50)).toBe(0);
  });
});

describe("eventLoopLagStats", () => {
  test("reports the spread of recorded samples", () => {
    for (let i = 0; i < 100; i++) recordLagSample(i < 99 ? 1 : 250);
    const s = eventLoopLagStats();
    expect(s.samples).toBe(100);
    expect(s.p50Ms).toBe(1);
    expect(s.p99Ms).toBe(1);
    expect(s.maxMs).toBe(250);
  });

  test("ring wraps instead of growing", () => {
    for (let i = 0; i < 1500; i++) recordLagSample(i);
    const s = eventLoopLagStats();
    expect(s.samples).toBe(600);
    // The oldest 900 samples were overwritten, so the minimum is 900.
    expect(s.p50Ms).toBeGreaterThanOrEqual(900);
    expect(s.maxMs).toBe(1499);
  });
});
