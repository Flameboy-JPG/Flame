// The geometry of the shortcut dock (Dock.tsx), apart so it can be tested.
// Positions are px along the row from its centre, as laid out at rest.
//
// The row is one strip, magnified under a bell that follows the pointer, the
// way the macOS dock is: each slot is drawn as wide as the bell makes its
// stretch of the strip, gaps included. Growing each icon by the bell's height
// at its centre instead, with fixed gaps, makes the growth either side of the
// pointer jump as it crosses an icon, and the row shakes when the pointer is
// moved quickly.

export const BASE = 44;
export const PEAK = 64;
export const GAP = 8;
/** An icon's slot: the icon and half a gap either side, so slots touch. */
export const PITCH = BASE + GAP;
const REACH = 150;

/** The stretch of the row each slot covers at rest, slots touching. */
export function restSpans(widths: number[]): [number, number][] {
  let at = -widths.reduce((sum, width) => sum + width, 0) / 2;
  return widths.map((width) => {
    const span: [number, number] = [at, at + width];
    at += width;
    return span;
  });
}

/** The area under a cos² bell, 1 high at 0 and 0 from REACH on, up to `d`. */
function bellArea(d: number): number {
  const c = Math.min(REACH, Math.max(-REACH, d));
  return (c + REACH) / 2 + (REACH / (2 * Math.PI)) * Math.sin((Math.PI * c) / REACH);
}

// Extra width per px of strip under the bell's top, set so an icon centred
// under the pointer is drawn PEAK wide.
const DENSITY = ((PEAK / BASE - 1) * PITCH) / (bellArea(PITCH / 2) - bellArea(-PITCH / 2));

/** How much wider than at rest the stretch [from, to] is drawn, with the
 * pointer at `at` and the magnification `amount` (0 to 1) of the way in. */
export function grownBy(from: number, to: number, at: number, amount: number): number {
  return DENSITY * amount * (bellArea(to - at) - bellArea(from - at));
}

/** How far to move the row so the point under the pointer stays under it.
 * In the middle of a row the growth either side of the pointer is equal and
 * this is 0; nearer an end, where the bell runs off the row, it is not, and
 * the row spreads from the pointer rather than from its centre. Not clamped
 * to the row: over the padding the growth "left of the pointer" runs
 * negative, which keeps the shift smooth as the pointer crosses onto the
 * first icon instead of starting with a jolt. */
export function rowShift(at: number, amount: number, row: [number, number]): number {
  return grownBy(row[0], row[1], at, amount) / 2 - grownBy(row[0], at, at, amount);
}
