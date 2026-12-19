import { expect, test } from "bun:test";
import {
  describeBanUntil,
  describeTimeoutUntil,
  fmtTime,
  formatMinutes,
  isBanActive,
  parseDurationMinutes,
  relTime,
} from "./duration";

test("parses units and bare numbers in the default unit", () => {
  expect(parseDurationMinutes("10m")).toBe(10);
  expect(parseDurationMinutes("2h")).toBe(120);
  expect(parseDurationMinutes("3 days")).toBe(4320);
  expect(parseDurationMinutes("1w")).toBe(10080);
  expect(parseDurationMinutes("1.5h")).toBe(90);
  expect(parseDurationMinutes("45")).toBe(45);
  expect(parseDurationMinutes("7", "d")).toBe(10080);
  expect(parseDurationMinutes("0")).toBe(0);
});

test("rejects things that are not durations", () => {
  expect(parseDurationMinutes("")).toBeNull();
  expect(parseDurationMinutes("soon")).toBeNull();
  expect(parseDurationMinutes("-5m")).toBeNull();
  expect(parseDurationMinutes("5 fortnights")).toBeNull();
});

test("formats minutes with the largest unit", () => {
  expect(formatMinutes(5)).toBe("5m");
  expect(formatMinutes(90)).toBe("1.5h");
  expect(formatMinutes(1440)).toBe("1d");
  expect(formatMinutes(1440 * 7)).toBe("7d");
});

const NOW = Date.parse("2026-09-23T12:00:00.000Z");

test("a ban is active only while its end is in the future", () => {
  expect(isBanActive("2026-09-24T12:00:00.000Z", NOW)).toBe(true);
  expect(isBanActive("9999-12-31T00:00:00.000Z", NOW)).toBe(true);
  expect(isBanActive("2026-09-23T11:59:59.000Z", NOW)).toBe(false);
  expect(isBanActive(null, NOW)).toBe(false);
  expect(isBanActive(undefined, NOW)).toBe(false);
  expect(isBanActive("not a date", NOW)).toBe(false);
});

test("describes a timeout by the time it has left", () => {
  expect(describeTimeoutUntil("2026-09-23T15:00:00.000Z", NOW)).toBe("Timed out · 3h left");
  expect(describeTimeoutUntil("2026-09-24T12:00:00.000Z", NOW)).toBe("Timed out · 1d left");
  expect(describeTimeoutUntil("2026-09-23T11:00:00.000Z", NOW)).toBe("Timeout expired");
  expect(describeTimeoutUntil(null, NOW)).toBe("Timeout expired");
});

test("describes a ban as permanent, timed, or expired", () => {
  expect(describeBanUntil(null, NOW)).toBe("Banned permanently");
  expect(describeBanUntil("9999-12-31T00:00:00.000Z", NOW)).toBe("Banned permanently");
  expect(describeBanUntil("2026-09-30T12:00:00.000Z", NOW)).toBe("Banned · 7d left");
  expect(describeBanUntil("2026-09-23T12:30:00.000Z", NOW)).toBe("Banned · 30m left");
  expect(describeBanUntil("2026-09-23T11:00:00.000Z", NOW)).toBe("Ban expired");
});

test("relTime picks the largest whole unit", () => {
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  expect(relTime(ago(30))).toBe("30s");
  expect(relTime(ago(3 * 3600 + 5))).toBe("3h");
  expect(relTime(ago(40 * 86400))).toBe("1mo");
  expect(relTime("not a date")).toBe("");
});

test("fmtTime is m:ss with uncapped minutes and 0:00 for junk", () => {
  expect(fmtTime(0)).toBe("0:00");
  expect(fmtTime(65.9)).toBe("1:05");
  expect(fmtTime(4325)).toBe("72:05");
  expect(fmtTime(NaN)).toBe("0:00");
  expect(fmtTime(Infinity)).toBe("0:00");
  expect(fmtTime(-3)).toBe("0:00");
});
