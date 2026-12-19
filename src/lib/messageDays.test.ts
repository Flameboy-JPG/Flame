import { describe, expect, test } from "bun:test";
import { dayKey, dayLabel, startsNewDay } from "./messageDays";

// Local-time dates, so the tests hold in any timezone.
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();

describe("startsNewDay", () => {
  test("the first message always does", () => {
    expect(startsNewDay(undefined, at(2026, 9, 7))).toBe(true);
  });
  test("same calendar day does not, even across hours", () => {
    expect(startsNewDay(at(2026, 9, 7, 0), at(2026, 9, 7, 23))).toBe(false);
  });
  test("just after midnight does", () => {
    expect(startsNewDay(at(2026, 9, 7, 23), at(2026, 9, 8, 0))).toBe(true);
  });
  test("same day number in a different month or year does", () => {
    expect(startsNewDay(at(2026, 8, 7), at(2026, 9, 7))).toBe(true);
    expect(startsNewDay(at(2025, 9, 7), at(2026, 9, 7))).toBe(true);
  });
});

describe("dayLabel", () => {
  const now = new Date(2026, 9, 7, 15);
  test("today and yesterday are named", () => {
    expect(dayLabel(at(2026, 9, 7, 1), now)).toBe("Today");
    expect(dayLabel(at(2026, 9, 6, 23), now)).toBe("Yesterday");
  });
  test("older days spell the date and only add the year when it differs", () => {
    expect(dayLabel(at(2026, 8, 30), now)).not.toContain("2026");
    expect(dayLabel(at(2025, 11, 25), now)).toContain("2025");
  });
  test("keys are stable per local day", () => {
    expect(dayKey(at(2026, 9, 7, 1))).toBe(dayKey(at(2026, 9, 7, 23)));
  });
});
