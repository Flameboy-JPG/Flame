import { expect, test } from "bun:test";
import { eloChange, lastFullWeek, pairKey, settle, utcDayBoard } from "./settle";

test("no stake pays nothing", () => {
  expect(settle(0, [1, 2])).toEqual([0, 0]);
});

test("a duel pays the winner the pot less 10%", () => {
  expect(settle(100, [1, 2])).toEqual([180, 0]);
  expect(settle(100, [2, 1])).toEqual([0, 180]);
});

test("a table of four pays one winner, and the loser's place doesn't matter", () => {
  expect(settle(100, [2, 1, 4, 3])).toEqual([0, 360, 0, 0]);
});

test("winners split the pot, rounded down, so coins are never created", () => {
  const paid = settle(50, [1, 1, 3]);
  expect(paid).toEqual([67, 67, 0]);
  expect(paid.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(150);
});

test("if everyone tied everyone gets their stake back", () => {
  expect(settle(100, [1, 1])).toEqual([100, 100]);
  expect(settle(100, [1, 1, 1])).toEqual([100, 100, 100]);
});

test("no result ever pays out more than went in", () => {
  for (const stake of [10, 11, 37, 999, 5000])
    for (let n = 2; n <= 8; n++)
      for (let winners = 1; winners < n; winners++) {
        const places = Array.from({ length: n }, (_, i) => (i < winners ? 1 : winners + 1));
        expect(settle(stake, places).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(stake * n);
      }
});

test("beating an equal moves 16 points, and an upset moves more", () => {
  expect(eloChange(1000, 1000, 1)).toBe(16);
  expect(eloChange(1000, 1000, 0)).toBe(-16);
  expect(eloChange(1000, 1000, 0.5)).toBe(0);
  expect(eloChange(800, 1200, 1)).toBeGreaterThan(16);
  expect(eloChange(1200, 800, 1)).toBeLessThan(16);
});

test("the last full week is Monday to Monday, whatever day it is now", () => {
  // Sunday 2026-11-01 and Monday 2026-11-02.
  const sunday = Date.UTC(2026, 10, 1, 12);
  expect(lastFullWeek(sunday)).toEqual({
    from: "2026-10-19T00:00:00.000Z",
    to: "2026-10-26T00:00:00.000Z",
    key: "2026-10-19",
  });
  const monday = Date.UTC(2026, 10, 2, 0, 0, 1);
  expect(lastFullWeek(monday).key).toBe("2026-10-26");
});

test("a day's board and a pair's key are stable", () => {
  expect(utcDayBoard(Date.UTC(2026, 10, 1, 23, 59))).toBe("2026-11-01");
  expect(pairKey("a", "b")).toBe(pairKey("b", "a"));
});
