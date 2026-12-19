// About one flake per 14,000 px² (a 1366×768 Chromebook gets 75), held
// between a sparse phone and a capped 4K screen: the cost is per flake, and
// past ~110 more of them only looks busier.
const AREA_PER_FLAKE = 14000;
export const FLAKES_MIN = 24;
export const FLAKES_MAX = 110;

export function flakeCount(width: number, height: number): number {
  const area = Math.max(0, width) * Math.max(0, height);
  if (!Number.isFinite(area)) return FLAKES_MIN;
  return Math.min(FLAKES_MAX, Math.max(FLAKES_MIN, Math.round(area / AREA_PER_FLAKE)));
}

/**
 * White snow on a dark page. On a light one white vanishes, so the flakes are
 * a soft slate there instead. `bg` is the page colour as a canvas normalises
 * it (#rrggbb); anything else is taken as dark, the common case.
 */
export function snowColor(bg: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(bg.trim());
  if (!m) return "rgba(255, 255, 255, 0.8)";
  const [r, g, b] = m.slice(1).map((c) => parseInt(c, 16));
  const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6;
  return light ? "rgba(90, 120, 160, 0.55)" : "rgba(255, 255, 255, 0.8)";
}

export const SNOW_AMOUNTS = ["light", "normal", "heavy"] as const;
export const SNOW_SIZES = ["small", "normal", "big"] as const;
export const SNOW_SPEEDS = ["slow", "normal", "fast"] as const;
export const SNOW_WINDS = ["left", "none", "right"] as const;

export interface SnowStyle {
  amount: (typeof SNOW_AMOUNTS)[number];
  size: (typeof SNOW_SIZES)[number];
  speed: (typeof SNOW_SPEEDS)[number];
  wind: (typeof SNOW_WINDS)[number];
}

export const SNOW_STYLE_DEFAULT: SnowStyle = { amount: "normal", size: "normal", speed: "normal", wind: "none" };

const pick = <T extends string>(list: readonly T[], v: unknown): T | null =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null;

/** Strict: null when any field is missing or not one of its choices. Share
 * codes and presets go through this, so a bad one is refused, not half-used. */
export function parseSnowStyle(raw: unknown): SnowStyle | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const amount = pick(SNOW_AMOUNTS, r.amount);
  const size = pick(SNOW_SIZES, r.size);
  const speed = pick(SNOW_SPEEDS, r.speed);
  const wind = pick(SNOW_WINDS, r.wind);
  return amount && size && speed && wind ? { amount, size, speed, wind } : null;
}

/** Lenient, for stored settings: each field that is not a known choice falls
 * back to its default on its own. */
export function normalizeSnowStyle(raw: unknown): SnowStyle {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    amount: pick(SNOW_AMOUNTS, r.amount) ?? SNOW_STYLE_DEFAULT.amount,
    size: pick(SNOW_SIZES, r.size) ?? SNOW_STYLE_DEFAULT.size,
    speed: pick(SNOW_SPEEDS, r.speed) ?? SNOW_STYLE_DEFAULT.speed,
    wind: pick(SNOW_WINDS, r.wind) ?? SNOW_STYLE_DEFAULT.wind,
  };
}

// Heavy is capped well under twice the normal cap: past ~180 flakes a
// Chromebook starts missing frames, and that is the choppiness this exists to fix.
const AMOUNT = { light: 0.5, normal: 1, heavy: 1.7 } as const;
const HEAVY_MAX = 180;

/** What the canvas multiplies by. Speeds are px per second at size 1. */
export function snowParams(style: SnowStyle, width: number, height: number) {
  const count = Math.min(HEAVY_MAX, Math.max(8, Math.round(flakeCount(width, height) * AMOUNT[style.amount])));
  return {
    count,
    size: { small: 0.7, normal: 1, big: 1.5 }[style.size],
    speed: { slow: 0.55, normal: 1, fast: 1.7 }[style.speed],
    wind: { left: -1, none: 0, right: 1 }[style.wind],
  };
}

/** Four digits, one per field, for share codes ("1111" is the default). */
export function snowStyleCode(s: SnowStyle): string {
  return [
    SNOW_AMOUNTS.indexOf(s.amount),
    SNOW_SIZES.indexOf(s.size),
    SNOW_SPEEDS.indexOf(s.speed),
    SNOW_WINDS.indexOf(s.wind),
  ].join("");
}

export function snowStyleFromCode(code: unknown): SnowStyle | null {
  if (typeof code !== "string" || !/^[0-2]{4}$/.test(code)) return null;
  const [a, z, p, w] = code.split("").map(Number);
  return { amount: SNOW_AMOUNTS[a], size: SNOW_SIZES[z], speed: SNOW_SPEEDS[p], wind: SNOW_WINDS[w] };
}
