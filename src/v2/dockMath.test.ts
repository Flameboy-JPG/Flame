import { expect, test } from "bun:test";
import { BASE, PEAK, PITCH, grownBy, restSpans, rowShift } from "./dockMath";

const spans = restSpans(Array(12).fill(PITCH));
const row: [number, number] = [spans[0][0], spans[11][1]];

test("the point under the pointer stays under it, at the ends too", () => {
  const rest = row[1] - row[0];
  for (let at = row[0]; at <= row[1]; at += 7) {
    for (const amount of [0.3, 1]) {
      const grown = grownBy(row[0], row[1], at, amount);
      const left = -(rest + grown) / 2 + rowShift(at, amount, row);
      const drawn = left + (at - row[0]) + grownBy(row[0], at, at, amount);
      expect(drawn).toBeCloseTo(at, 9);
    }
  }
});

// The shake: with fixed gaps the shift zigzagged once per icon, so a quick
// sweep of the pointer jolted the row back and forth.
test("the row moves smoothly as the pointer sweeps, and never outruns it", () => {
  const shifts: number[] = [];
  for (let at = row[0] - 20; at <= row[1] + 20; at += 1) shifts.push(rowShift(at, 1, row));
  const steps = shifts.slice(1).map((x, i) => x - shifts[i]);
  const kinks = steps.slice(1).map((d, i) => Math.abs(d - steps[i]));
  expect(Math.max(...steps.map(Math.abs))).toBeLessThan(1);
  expect(Math.max(...kinks)).toBeLessThan(0.02);
  expect(rowShift(0, 1, row)).toBeCloseTo(0, 9);
});

test("the icon under the pointer is drawn PEAK wide, and nothing grows at rest", () => {
  const [from, to] = spans[5];
  const middle = (from + to) / 2;
  expect(((to - from + grownBy(from, to, middle, 1)) / PITCH) * BASE).toBeCloseTo(PEAK, 9);
  expect(grownBy(row[0], row[1], middle, 0)).toBe(0);
  expect(rowShift(middle, 0, row)).toBe(0);
});
