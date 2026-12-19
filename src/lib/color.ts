/**
 * r, g, b in 0..255 to [hue, saturation, lightness]. Saturation and lightness
 * are 0..1. Hue is 0..6, the position round the colour wheel in sixths, not
 * degrees and not a fraction: each caller scales it the way it always did
 * (`* 60`, `/ 6`). Those two roundings differ in the last bit, and rounding
 * the result flips for about 16 500 of the 16.7 million colours, so do not
 * fold the scaling in here.
 */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
  }
  return [h, s, l];
}
