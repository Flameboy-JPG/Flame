import {
  CUSTOM_THEME_PROPS,
  GLASS_LIMITS,
  THEMES,
  type BackgroundSetting,
  type CustomTheme,
  type CustomThemeVarName,
  type GlassSetting,
  type Settings,
  type ThemeId,
} from "./settings";
import { parseSnowStyle, SNOW_STYLE_DEFAULT, snowStyleCode, snowStyleFromCode, type SnowStyle } from "./snow";

/**
 * The appearance settings that make up a look: what a preset stores and what
 * a share code carries. Everything here is validated on the way in, because a
 * share code is text from a stranger and a preset is a hand-editable copy of
 * it in storage, and every colour in it ends up in a style property.
 */
export interface Look {
  theme: ThemeId;
  customTheme: CustomTheme;
  glass: GlassSetting;
  /** Absent when the look's wallpaper was an upload: those stay on the device
   * (they are megabytes), so applying the look keeps whatever is set. */
  background?: BackgroundSetting;
  googleFont: string;
  snow: boolean;
  /** Absent in looks saved before snow had options: applying one keeps the
   * snow style that is set. */
  snowStyle?: SnowStyle;
}

export interface AppearancePreset {
  id: string;
  name: string;
  look: Look;
}

// Presets ride along in every cloud save.
export const PRESETS_MAX = 20;
export const SHARE_PREFIX = "cht1.";
// A full look with every variable overridden and a long wallpaper URL is
// about 1.4 KB. Anything far past that is not a code this build wrote.
export const SHARE_CODE_MAX = 4096;
export const PRESET_NAME_MAX = 40;
export const FONT_NAME_MAX = 64;
// Twenty presets each with a link this long is still only ~20 KB of save.
export const IMAGE_URL_MAX = 1024;
const COLOR_MAX = 64;
const BG_BLUR_MAX = 40;

const BACKGROUND_TYPES = ["none", "color", "image"] as const;

const own = (o: unknown, k: string): unknown =>
  o !== null && typeof o === "object" && !Array.isArray(o) && Object.hasOwn(o, k)
    ? (o as Record<string, unknown>)[k]
    : undefined;

const NUM = String.raw`\d{1,3}(?:\.\d{1,4})?`;
const ALPHA = String.raw`(?:0|1|0?\.\d{1,4}|${NUM}%)`;
// Colours as the editor and the theme derivations write them, and nothing
// else: no var(), no url(), no keywords, no second declaration after a `;`.
const COLOR_FORMS = [
  /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
  new RegExp(String.raw`^rgba?\(\s*${NUM}\s*,\s*${NUM}\s*,\s*${NUM}\s*(?:,\s*${ALPHA}\s*)?\)$`, "i"),
  new RegExp(String.raw`^rgba?\(\s*${NUM}\s+${NUM}\s+${NUM}\s*(?:\/\s*${ALPHA}\s*)?\)$`, "i"),
  new RegExp(String.raw`^hsla?\(\s*${NUM}(?:deg)?\s*,\s*${NUM}%\s*,\s*${NUM}%\s*(?:,\s*${ALPHA}\s*)?\)$`, "i"),
  new RegExp(String.raw`^hsla?\(\s*${NUM}(?:deg)?\s+${NUM}%\s+${NUM}%\s*(?:\/\s*${ALPHA}\s*)?\)$`, "i"),
];

export function isSafeColor(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= COLOR_MAX &&
    COLOR_FORMS.some((re) => re.test(value.trim()))
  );
}

/** #rgb or #rrggbb, as #rrggbb in lower case; null for anything else. */
export function strictHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) return `#${[...raw.slice(1)].map((c) => c + c).join("")}`;
  return null;
}

/**
 * A wallpaper link a stranger may hand over: https only, and none of the
 * characters that would end the `url("…")` WallpaperLayer puts it in.
 */
export function isSafeImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > IMAGE_URL_MAX) return false;
  if (!/^https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&*+,;=%]+$/.test(value)) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Letters, digits and spaces: what applyGoogleFont() lets through anyway. */
export function isSafeFontName(value: unknown): value is string {
  return typeof value === "string" && value.length <= FONT_NAME_MAX && /^[A-Za-z0-9 ]*$/.test(value);
}

const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : null;

/** A name as typed: control characters out, spaces collapsed, capped. */
export function cleanPresetName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return (
    [...raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()]
      // By code point, so a cut never splits an emoji into half a pair.
      .slice(0, PRESET_NAME_MAX)
      .join("")
      .trim()
  );
}

const isThemeId = (id: unknown): id is ThemeId =>
  typeof id === "string" && THEMES.some((t) => t.id === id);

/**
 * The one gate every look passes through, from storage or from a code. Null
 * when anything in it is not what this build would have written; the caller
 * says it is damaged rather than applying half of it.
 */
export function normalizeLook(raw: unknown): Look | null {
  const custom = own(raw, "customTheme");
  const accent = strictHex(own(custom, "accent"));
  if (!accent) return null;
  const mode = own(custom, "mode");
  if (mode !== "dark" && mode !== "light") return null;

  let theme = own(raw, "theme");
  const customTheme: CustomTheme = { mode, accent };
  // Fern's own theme is the custom theme in dark mode under another name
  // (fernThemeVars), so a code from that site still lands here as its colours.
  if (theme === "fern" && !isThemeId("fern")) {
    theme = "custom";
    customTheme.mode = "dark";
  }
  if (!isThemeId(theme)) return null;

  const rawVars = own(custom, "vars");
  if (rawVars !== undefined) {
    if (rawVars === null || typeof rawVars !== "object" || Array.isArray(rawVars)) return null;
    const vars: Partial<Record<CustomThemeVarName, string>> = {};
    for (const [k, v] of Object.entries(rawVars)) {
      if (!(CUSTOM_THEME_PROPS as readonly string[]).includes(k) || !isSafeColor(v)) return null;
      vars[k as CustomThemeVarName] = v.trim();
    }
    if (Object.keys(vars).length) customTheme.vars = vars;
  }

  const g = own(raw, "glass");
  const glassBlur = num(own(g, "blur"), GLASS_LIMITS.blur.min, GLASS_LIMITS.blur.max);
  const glassOpacity = num(own(g, "opacity"), GLASS_LIMITS.opacity.min, GLASS_LIMITS.opacity.max);
  if (typeof own(g, "enabled") !== "boolean" || glassBlur === null || glassOpacity === null) return null;
  const glass: GlassSetting = { enabled: own(g, "enabled") as boolean, blur: glassBlur, opacity: glassOpacity };

  const font = own(raw, "googleFont") ?? "";
  if (!isSafeFontName(font)) return null;
  const snow = own(raw, "snow") ?? false;
  if (typeof snow !== "boolean") return null;

  const look: Look = { theme, customTheme, glass, googleFont: font.trim(), snow };
  const rawStyle = own(raw, "snowStyle");
  if (rawStyle !== undefined) {
    const snowStyle = parseSnowStyle(rawStyle);
    if (!snowStyle) return null;
    look.snowStyle = snowStyle;
  }

  const b = own(raw, "background");
  if (b !== undefined) {
    const type = own(b, "type");
    const value = own(b, "value");
    const blur = num(own(b, "blur"), 0, BG_BLUR_MAX);
    const opacity = num(own(b, "opacity"), 0, 100);
    if (!BACKGROUND_TYPES.includes(type as never) || blur === null || opacity === null) return null;
    let clean: string;
    if (type === "color") {
      const hex = strictHex(value);
      if (!hex) return null;
      clean = hex;
    } else if (type === "image") {
      if (!isSafeImageUrl(value)) return null;
      clean = value;
    } else {
      clean = "";
    }
    look.background = { type: type as BackgroundSetting["type"], value: clean, blur, opacity };
  }
  return look;
}

/** The look the settings show now. An uploaded wallpaper is left out. */
export function lookFromSettings(s: Settings): Look {
  const look: Look = {
    theme: s.theme,
    customTheme: {
      mode: s.customTheme.mode,
      accent: s.customTheme.accent,
      ...(s.customTheme.vars && Object.keys(s.customTheme.vars).length
        ? { vars: { ...s.customTheme.vars } }
        : {}),
    },
    glass: { ...s.glass },
    googleFont: s.googleFont,
    snow: s.snow,
    snowStyle: { ...s.snowStyle },
  };
  const bg = s.background;
  if (bg.type === "none") look.background = { ...bg, value: "" };
  else if (bg.type === "color" || (bg.type === "image" && isSafeImageUrl(bg.value))) {
    look.background = { ...bg };
  }
  return look;
}

/** What to hand patchSettings() to wear a look. */
export function lookPatch(look: Look): Partial<Settings> {
  const patch: Partial<Settings> = {
    theme: look.theme,
    customTheme: look.customTheme,
    glass: look.glass,
    googleFont: look.googleFont,
    snow: look.snow,
  };
  if (look.background) patch.background = look.background;
  if (look.snowStyle) patch.snowStyle = look.snowStyle;
  return patch;
}

// Short keys keep a code short enough to paste in a chat message.
interface Wire {
  n?: string;
  t: string;
  c: { m: "d" | "l"; a: string; v?: Record<string, string> };
  g: [0 | 1, number, number];
  b?: [string, string, number, number];
  f?: string;
  s?: 1;
  /** Snow style as snowStyleCode() digits; left out when it is the default. */
  w?: string;
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function encodeShareCode(look: Look, name = ""): string {
  const wire: Wire = {
    t: look.theme,
    c: {
      m: look.customTheme.mode === "light" ? "l" : "d",
      a: look.customTheme.accent,
      ...(look.customTheme.vars && Object.keys(look.customTheme.vars).length
        ? { v: look.customTheme.vars as Record<string, string> }
        : {}),
    },
    g: [look.glass.enabled ? 1 : 0, look.glass.blur, look.glass.opacity],
  };
  const clean = cleanPresetName(name);
  if (clean) wire.n = clean;
  if (look.background) {
    const { type, value, blur, opacity } = look.background;
    wire.b = [type, value, blur, opacity];
  }
  if (look.googleFont) wire.f = look.googleFont;
  if (look.snow) wire.s = 1;
  if (look.snowStyle) {
    const w = snowStyleCode(look.snowStyle);
    if (w !== snowStyleCode(SNOW_STYLE_DEFAULT)) wire.w = w;
  }
  return SHARE_PREFIX + toBase64Url(JSON.stringify(wire));
}

export type DecodedShare = { ok: true; look: Look; name: string } | { ok: false; error: string };

const BAD = "That isn't a valid theme code.";

export function decodeShareCode(input: unknown): DecodedShare {
  if (typeof input !== "string") return { ok: false, error: BAD };
  // Codes pasted from a chat often pick up spaces or a line break.
  const code = input.length > SHARE_CODE_MAX * 2 ? input : input.replace(/\s+/g, "");
  if (code.length > SHARE_CODE_MAX) return { ok: false, error: "That code is too long." };
  const version = /^cht(\d+)\./.exec(code);
  if (!version) return { ok: false, error: BAD };
  if (!code.startsWith(SHARE_PREFIX)) {
    return { ok: false, error: "That code is from a newer version. Reload and try again." };
  }
  const json = fromBase64Url(code.slice(SHARE_PREFIX.length));
  if (json === null) return { ok: false, error: BAD };
  let wire: unknown;
  try {
    wire = JSON.parse(json);
  } catch {
    return { ok: false, error: BAD };
  }
  const c = own(wire, "c");
  const m = own(c, "m");
  const g = own(wire, "g");
  const b = own(wire, "b");
  if (!Array.isArray(g) || g.length !== 3 || (g[0] !== 0 && g[0] !== 1)) return { ok: false, error: BAD };
  if (b !== undefined && (!Array.isArray(b) || b.length !== 4)) return { ok: false, error: BAD };
  const s = own(wire, "s");
  if (s !== undefined && s !== 1) return { ok: false, error: BAD };
  const w = own(wire, "w");
  const snowStyle = w === undefined ? SNOW_STYLE_DEFAULT : snowStyleFromCode(w);
  if (!snowStyle) return { ok: false, error: BAD };
  const v = own(c, "v");
  const look = normalizeLook({
    theme: own(wire, "t"),
    customTheme: {
      mode: m === "l" ? "light" : m === "d" ? "dark" : undefined,
      accent: own(c, "a"),
      ...(v !== undefined ? { vars: v } : {}),
    },
    glass: { enabled: g[0] === 1, blur: g[1], opacity: g[2] },
    ...(b ? { background: { type: b[0], value: b[1], blur: b[2], opacity: b[3] } } : {}),
    googleFont: own(wire, "f") ?? "",
    snow: s === 1,
    snowStyle,
  });
  if (!look) {
    const t = own(wire, "t");
    if (typeof t === "string" && !isThemeId(t) && t !== "fern") {
      return { ok: false, error: "That code uses a theme this site doesn't have." };
    }
    return { ok: false, error: BAD };
  }
  const n = own(wire, "n");
  return { ok: true, look, name: cleanPresetName(typeof n === "string" ? n : "") };
}

/** Stored presets (settings.appearancePresets), as far as they can be
 * trusted: a hand-edited or synced copy may hold anything. Every reader goes
 * through this; a look that fails normalizeLook() is dropped. */
export function normalizePresets(raw: unknown): AppearancePreset[] {
  if (!Array.isArray(raw)) return [];
  const out: AppearancePreset[] = [];
  const seen = new Set<string>();
  for (const p of raw) {
    const id = own(p, "id");
    const name = cleanPresetName(own(p, "name"));
    const look = normalizeLook(own(p, "look"));
    if (typeof id !== "string" || !/^[a-z0-9]{1,24}$/.test(id) || seen.has(id) || !name || !look) continue;
    seen.add(id);
    out.push({ id, name, look });
    if (out.length === PRESETS_MAX) break;
  }
  return out;
}

export function newPresetId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export type PresetResult = { ok: true; presets: AppearancePreset[] } | { ok: false; error: string };

export function addPreset(list: AppearancePreset[], name: string, look: Look, id = newPresetId()): PresetResult {
  const clean = cleanPresetName(name);
  if (!clean) return { ok: false, error: "Give the preset a name." };
  if (list.length >= PRESETS_MAX) {
    return { ok: false, error: `You can keep up to ${PRESETS_MAX} presets. Delete one first.` };
  }
  return { ok: true, presets: [...list, { id, name: clean, look }] };
}

export function renamePreset(list: AppearancePreset[], id: string, name: string): PresetResult {
  const clean = cleanPresetName(name);
  if (!clean) return { ok: false, error: "Give the preset a name." };
  if (!list.some((p) => p.id === id)) return { ok: false, error: "That preset is gone." };
  return { ok: true, presets: list.map((p) => (p.id === id ? { ...p, name: clean } : p)) };
}

export function removePreset(list: AppearancePreset[], id: string): AppearancePreset[] {
  return list.filter((p) => p.id !== id);
}
