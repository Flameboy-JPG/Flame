/** `n` held inside [min, max]. A NaN stays NaN, and with min above max the
 * result is max: callers pass constant, ordered bounds. */
export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
