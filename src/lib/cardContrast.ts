// Readable text on a user-chosen profile card gradient.
//
// The card text uses theme tokens, so a light-theme user (dark text) who picks
// a dark gradient, or a dark-theme user who picks a pale one, ends up with text
// that disappears. We can't change what the user picked, so pick the ink that
// reads best and, when no ink reaches the target on its own (e.g. a red-to-cyan
// pair where white fails on one end and black on the other), dim or lighten the
// gradient just enough with a scrim.

export type CardInk = {
  mode: "light" | "dark";
  /** Alpha of the scrim laid over the gradient: black for light ink, white for dark. */
  scrim: number;
  bright: string;
  text: string;
  muted: string;
};

type Rgb = [number, number, number];

const LIGHT = { bright: "#ffffff", text: "#f0f0f0", muted: "#d4d4d4" };
const DARK = { bright: "#0a0a0a", text: "#1c1c1c", muted: "#3f3f3f" };

// WCAG AA for body text. The muted ink is the weakest, so it sets the bar.
const TARGET = 4.5;
const MAX_SCRIM = 0.6;
const SCRIM_STEP = 0.05;
// Panels on a gradient card are bg-black/25 (see cardSurface.ts), which
// darkens whatever dark ink sits on them.
const PANEL_DARKEN = 0.25;
const SAMPLES = 7;

export function parseHexColor(value: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value.trim());
  if (!m) return null;
  let hex = m[1];
  if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// Browsers interpolate gradients in sRGB, so a straight lerp is what is drawn.
function sample(top: Rgb, bottom: Rgb): Rgb[] {
  const out: Rgb[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = i / (SAMPLES - 1);
    out.push([0, 1, 2].map((k) => top[k] + (bottom[k] - top[k]) * t) as Rgb);
  }
  return out;
}

// Smallest scrim at which `ink` reaches TARGET against every sample, or null
// when even the cap is not enough.
function scrimFor(samples: Rgb[], ink: Rgb, dark: boolean): number | null {
  for (let a = 0; a <= MAX_SCRIM + 1e-9; a += SCRIM_STEP) {
    const ok = samples.every((c) => {
      const under = c.map((v) => (dark ? v + (255 - v) * a : v * (1 - a))) as Rgb;
      // Dark ink also has to survive the panel tint; light ink only gains from it.
      const seen = dark ? (under.map((v) => v * (1 - PANEL_DARKEN)) as Rgb) : under;
      return contrastRatio(seen, ink) >= TARGET;
    });
    if (ok) return Math.round(a * 100) / 100;
  }
  return null;
}

/** Null when either colour is not a hex value we can measure: leave the theme alone. */
export function cardInk(top: string, bottom: string): CardInk | null {
  const a = parseHexColor(top);
  const b = parseHexColor(bottom);
  if (!a || !b) return null;
  const samples = sample(a, b);
  const light = scrimFor(samples, parseHexColor(LIGHT.muted)!, false);
  const dark = scrimFor(samples, parseHexColor(DARK.muted)!, true);
  // Prefer the ink needing less scrim; on a tie, light, which suits the panels.
  const useDark = dark !== null && (light === null || dark < light);
  if (useDark) return { mode: "dark", scrim: dark!, ...DARK };
  return { mode: "light", scrim: light ?? MAX_SCRIM, ...LIGHT };
}
