import { expect, test } from "bun:test";
import {
  MAX_SIGNUP_PAUSE_MINUTES,
  clampPauseMinutes,
  parseDmAccess,
  signupsPaused,
} from "./siteSettings";

const NOW = Date.parse("2026-09-20T12:00:00.000Z");

test("a sign-up pause lapses on its own", () => {
  expect(signupsPaused("2026-09-20T12:00:01.000Z", NOW)).toBe(true);
  expect(signupsPaused("2026-09-20T12:00:00.000Z", NOW)).toBe(false);
  expect(signupsPaused("2026-09-20T11:00:00.000Z", NOW)).toBe(false);
});

test("a missing or corrupt pause is not a pause", () => {
  expect(signupsPaused(null, NOW)).toBe(false);
  expect(signupsPaused(undefined, NOW)).toBe(false);
  expect(signupsPaused("", NOW)).toBe(false);
  expect(signupsPaused("not a date", NOW)).toBe(false);
});

test("pause length is clamped, and junk can only resume", () => {
  expect(clampPauseMinutes(30)).toBe(30);
  expect(clampPauseMinutes("45")).toBe(45);
  expect(clampPauseMinutes(1.6)).toBe(2);
  expect(clampPauseMinutes(10 ** 9)).toBe(MAX_SIGNUP_PAUSE_MINUTES);
  for (const junk of [0, -5, NaN, Infinity, "abc", null, undefined, {}])
    expect(clampPauseMinutes(junk)).toBe(0);
});

test("dm access reads exactly staff or everyone, anything else is off", () => {
  expect(parseDmAccess("staff")).toBe("staff");
  expect(parseDmAccess("everyone")).toBe("everyone");
  for (const junk of ["off", "Staff", "EVERYONE", " staff", "", null, undefined, 1, {}])
    expect(parseDmAccess(junk)).toBe("off");
});
