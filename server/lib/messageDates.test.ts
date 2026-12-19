import { expect, test } from "bun:test";
import { firstIdAtOrAfter } from "./messageDates";

// Ids with gaps (deleted messages), one message a day.
const rows = [2, 3, 7, 8, 12].map((id, i) => ({ id, sentAt: `2026-09-0${i + 1}T12:00:00.000Z` }));
const lookup = (id: number) => rows.find((r) => r.id >= id) ?? null;
const bound = (iso: string) => firstIdAtOrAfter(lookup, 0, 13, iso);

// The bound can land in a gap: any id after the last earlier message and up
// to the first later one selects the same rows.
test("a date maps to a bound just past the last earlier message", async () => {
  for (const [iso, lastEarlier, firstLater] of [
    ["2026-09-03T12:00:00.000Z", 3, 7],
    ["2026-09-03T00:00:00.000Z", 3, 7],
    ["2026-09-03T13:00:00.000Z", 7, 8],
  ] as const) {
    const b = await bound(iso);
    expect(b).toBeGreaterThan(lastEarlier);
    expect(b).toBeLessThanOrEqual(firstLater);
  }
});

test("dates outside the range clamp to the ends", async () => {
  expect(await bound("2026-08-01T00:00:00.000Z")).toBeLessThanOrEqual(2);
  expect(await bound("2026-10-01T00:00:00.000Z")).toBe(13);
});

test("the bound splits the rows exactly", async () => {
  for (const day of ["01", "02", "03", "04", "05", "06"]) {
    const iso = `2026-09-${day}T00:00:00.000Z`;
    const b = await bound(iso);
    expect(rows.filter((r) => r.id < b).every((r) => r.sentAt < iso)).toBe(true);
    expect(rows.filter((r) => r.id >= b).every((r) => r.sentAt >= iso)).toBe(true);
  }
});
