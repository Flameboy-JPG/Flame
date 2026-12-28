import { absoluteAssetUrl, assetUrl } from "./assetUrl";
import {
  DEFAULT_WIDGETS,
  normalizeNote,
  normalizeSizes,
  normalizeTodos,
  normalizeWidgets,
  type Todo,
  type WidgetId,
  type WidgetSize,
} from "./homeWidgets";
import { normalizeWorkspaces, type Workspace } from "./workspaces";
import { BRAND, FERN, FERN_BRAND } from "./brand";
import { CLOUD_SAVE_RESTORED } from "./cloudSave";
import { clamp } from "./clamp";
import { rgbToHsl } from "./color";
import { markSettingsUnpushed, UNPUSHED_SETTINGS_KEY, WALLPAPER_KEY } from "./settingsSync";
import { normalizeSnowStyle, SNOW_STYLE_DEFAULT, type SnowStyle } from "./snow";
import { isDeviceKey } from "./storage";
import { decodeWispUrl } from "./wispUrl";
import { allowLeave } from "./shellNavigate";
import { isPerfMode, normalizePerfSetting, setPerfSetting, subscribePerfMode, type PerfSetting } from "./perfMode";

export type ThemeId =
  | "fern"
  | "flame"
  | "midnight"
  | "darker"
  | "forest"
  | "sunset"
  | "nord"
  | "mono"
  | "light"
  | "abyss"
  | "matcha"
  | "ember"
  | "glacier"
  | "void"
  | "peach"
  | "synthwave"
  | "fall"
  | "christmas"
  | "winter"
  | "frost"
  | "mistletoe"
  | "candycane"
  | "custom";

export type CustomThemeMode = "dark" | "light";

export interface CustomTheme {
  mode: CustomThemeMode;
  accent: string;
  // Advanced mode: explicit per-variable overrides. Any var not present here
  // falls back to the value derived from `accent` by customThemeVars().
  vars?: Partial<Record<CustomThemeVarName, string>>;
}

export type BackgroundType = "none" | "color" | "image";

export interface BackgroundSetting {
  type: BackgroundType;
  value: string;
  blur: number;
  opacity: number;
}

/**
 * Glass mode: makes the active theme's surfaces translucent so the new-tab
 * wallpaper reads through the whole shell. It is a modifier, not a theme —
 * every theme keeps its own hue and just goes see-through at it.
 *
 * `opacity` is how much of the solid theme colour survives (100 = fully
 * opaque, i.e. glass off in all but name). `blur` is the backdrop blur applied
 * to the top-level panes, in px.
 */
export interface GlassSetting {
  enabled: boolean;
  blur: number;
  opacity: number;
}

export const GLASS_LIMITS = {
  blur: { min: 0, max: 48 },
  // Below ~40% the stacked translucent surfaces stop separating from each
  // other and text over a busy wallpaper becomes unreadable.
  opacity: { min: 40, max: 100 },
} as const;

export interface Theme {
  id: ThemeId;
  label: string;
  swatch: string;
}

// The accent of the fern theme block in App.css.
export const FERN_ACCENT_DEFAULT = "#c2ffe0";
// The accent the picker starts from before anyone picks one.
const LOOK_ACCENT_DEFAULT = FERN_BRAND ? FERN_ACCENT_DEFAULT : "#ff82e8";

/**
 * The theme the accent picker draws on. Fern's own theme is tinted whole from
 * the pick. Flame wearing the look has no such theme: there the pick is the
 * accent of Void, a plain dark theme (voidThemeVars). Without the look there
 * is no picker and Void is its theme block in App.css.
 */
export const ACCENT_THEME: ThemeId = FERN_BRAND ? "fern" : "void";
/**
 * The key of Fern's own theme block in App.css. The setting keeps the id
 * "fern", and the page gets this key's nonce (themeAttr), so the site's name
 * is in neither the stylesheet nor the page.
 */
export const FERN_THEME_ATTR = "mint";
const VOID_TAKES_ACCENT = FERN && !FERN_BRAND;

export const THEMES: Theme[] = [
  // Only on Fern, so Flame's picker and the themes it accepts from storage
  // (parseSettings) are what they were.
  ...(FERN_BRAND ? [{ id: "fern" as const, label: "Fern", swatch: FERN_ACCENT_DEFAULT }] : []),
  { id: "flame", label: "Flame", swatch: "#e8112d" },
  { id: "midnight", label: "Midnight", swatch: "#6ec1ff" },
  { id: "darker", label: "Darker", swatch: "#ff82e8" },
  { id: "forest", label: "Forest", swatch: "#6ee7a8" },
  { id: "sunset", label: "Sunset", swatch: "#ffaa6b" },
  { id: "nord", label: "Nord", swatch: "#88c0d0" },
  { id: "mono", label: "Mono", swatch: "#e5e5e5" },
  { id: "light", label: "Light", swatch: "#c63ea7" },
  { id: "abyss", label: "Abyss", swatch: "#4f46e5" },
  { id: "matcha", label: "Matcha", swatch: "#86efac" },
  { id: "ember", label: "Ember", swatch: "#f97316" },
  { id: "glacier", label: "Glacier", swatch: "#a5f3fc" },
  { id: "void", label: "Void", swatch: "#7c3aed" },
  { id: "peach", label: "Peach", swatch: "#fda4af" },
  { id: "synthwave", label: "Synthwave", swatch: "#e879f9" },
  { id: "fall", label: "Fall", swatch: "#ec6a3c" },
  { id: "christmas", label: "Christmas", swatch: "#f0505f" },
  { id: "winter", label: "Winter", swatch: "#b4e1ff" },
  { id: "frost", label: "Frost", swatch: "#2b86cc" },
  { id: "mistletoe", label: "Mistletoe", swatch: "#1f9d55" },
  { id: "candycane", label: "Candy Cane", swatch: "#d93a49" },
  { id: "custom", label: "Custom", swatch: "#ff82e8" },
];

/**
 * The accents offered on top of the fern theme. The pick is stored in
 * customTheme.accent, and applyTheme() draws it.
 */
export const FERN_ACCENTS = [
  { id: "cloud", name: "Cloud", hex: "#ffffff" },
  { id: "strawberry", name: "Strawberry", hex: "#fecaca" },
  { id: "tangerine", name: "Tangerine", hex: "#fed7aa" },
  { id: "banana", name: "Banana", hex: "#fef08a" },
  { id: "lime", name: "Lime", hex: "#bbf7d0" },
  { id: "mint", name: "Mint", hex: FERN_ACCENT_DEFAULT },
  { id: "blueberry", name: "Blueberry", hex: "#bfdbfe" },
  { id: "grape", name: "Grape", hex: "#c7d2fe" },
  { id: "plum", name: "Plum", hex: "#e9d5ff" },
  { id: "bubblegum", name: "Bubblegum", hex: "#fbcfe8" },
  { id: "raspberry", name: "Raspberry", hex: "#fecdd3" },
  { id: "slate", name: "Slate", hex: "#e2e8f0" },
] as const;

export interface Cloak {
  id: string;
  label: string;
  title: string;
  domain: string;
  description?: string;
}

export const CLOAKS: Cloak[] = [
  {
    id: "none",
    label: "None",
    title: BRAND,
    domain: "",
  },
  {
    id: "google-docs",
    label: "Google Docs",
    title: "Untitled document - Google Docs",
    domain: "docs.google.com",
  },
  {
    id: "google-classroom",
    label: "Google Classroom",
    title: "Classes",
    domain: "classroom.google.com",
  },
  {
    id: "github",
    label: "GitHub",
    title: "GitHub",
    domain: "github.com",
  },
  {
    id: "khan-academy",
    label: "Khan Academy",
    title: "Khan Academy | Free Online Courses",
    domain: "khanacademy.org",
  },
  {
    id: "canvas",
    label: "Canvas",
    title: "Dashboard",
    domain: "canvas.instructure.com",
  },
  {
    id: "wikipedia",
    label: "Wikipedia",
    title: "Wikipedia, the free encyclopedia",
    domain: "wikipedia.org",
  },
  {
    id: "notion",
    label: "Notion",
    title: "Notion – The all-in-one workspace",
    domain: "notion.so",
  },
  {
    id: "coursera",
    label: "Coursera",
    title: "Dashboard | Coursera",
    domain: "coursera.org",
    description: "Learn online and earn credentials from top universities and companies on Coursera.",
  },
];

export const cloakFavicon = (domain: string) =>
  domain
    ? `https://www.google.com/s2/favicons?domain=${domain}&sz=64`
    : assetUrl("favicon.svg");

export type IdentityMode = "mirror" | "disguise";


export type TransportKind = "epoxy" | "libcurl";

/** Which proxy engine opens a tab's page. "default" is the one every release
 * has had; "stomp" is the second (src/lib/stompEngine.ts). Neutral words and
 * not the engines' names: postbuild rewrites every plain "scramjet" in the
 * bundle to a per-build token, which would put a value into saved settings
 * that the next build cannot read. */
export type ProxyEngine = "default" | "stomp";

export interface Settings {
  theme: ThemeId;
  customTheme: CustomTheme;
  background: BackgroundSetting;
  glass: GlassSetting;
  cloak: string;
  showShortcuts: boolean;
  /** The new tab's widgets, in the order drawn (homeWidgets.ts). */
  homeWidgets: WidgetId[];
  /** Sizes a widget was resized to; one not listed is DEFAULT_SIZE. */
  homeWidgetSizes: Partial<Record<WidgetId, WidgetSize>>;
  homeTodos: Todo[];
  homeNote: string;
  /** Saved sets of tabs, opened from the command palette (workspaces.ts). */
  workspaces: Workspace[];
  /** Keep playing similar songs when the music queue runs out (radio.ts). */
  musicRadio: boolean;
  /** The player widget's bars follow the sound rather than an idle movement.
   * Off by default: it routes playback through Web Audio for good, which
   * costs audio-thread time on a Chromebook (useEqualizer.ts). */
  accurateSpectrum: boolean;
  wisp: string;
  transport: TransportKind;
  engine: ProxyEngine;
  // Not "scramjetFlags": postbuild rewrites every "scramjet" left as plain text
  // after obfuscation, which renames object keys but not `settings.x` reads
  // (those are already string-array lookups), so the Dev tab read undefined.
  rewriterFlags: Record<string, boolean>;
  identityMode: IdentityMode;

  userAgent: string;
  panicKey: string;
  panicUrl: string;
  /** Auto-open decoy about:blank frame on first interaction. */
  autoCoverFrame: boolean;
  /** Show browser confirm dialog before leaving the page. */
  confirmBeforeLeave: boolean;
  googleFont: string;

  /** Id from SEARCH_ENGINES, or "custom" to use customSearchTemplate below. */
  searchEngine: string;
  /** Only consulted when searchEngine is "custom". Must contain %s. */
  customSearchTemplate: string;
  /** Show the old catalogs (GMShelf, CKV and the rest) on the Games page. */
  legacyGames: boolean;
  /** The Games page's notice that those catalogs were taken off has been dismissed. */
  legacyGamesNoticed: boolean;
  /** The one-line safety notice at the top of a DM conversation was closed. */
  dmNoticeDismissed: boolean;
  /** "conversationId:kind" -> when "I'm okay" was pressed on a DM safety notice. */
  dmSafetyDismissed: Record<string, number>;
  /** 0–100 intensity of Unicode homoglyph masking in the DOM. */
  charMaskLevel: number;
  /** Chat channel names whose unread dot is hidden. Mentions still ping. */
  mutedChannels: string[];
  /** Starred chat GIFs, newest first. */
  gifFavorites: GifFav[];
  /** Answered "no" to the sign-up form's 13-or-older question. Kept so the
   * answer can't simply be changed and sent again, which is what makes the
   * question an age screen rather than a formality. */
  ageBlocked: boolean;
  /** Staff only: chat's profile card also shows the record pill (reports,
   * staff actions, deleted messages). Off by default, it crowds the card. */
  staffRecord: boolean;
  /** Falling snow drawn over the shell (SnowLayer.tsx). Off by default: it is
   * a canvas redrawn every frame, which a Chromebook pays for. */
  snow: boolean;
  /** How the snow falls: amount, flake size, speed and wind. */
  snowStyle: SnowStyle;
  /** Saved looks. Raw from storage: read them through normalizePresets() in
   * themeShare.ts, which validates each one. */
  appearancePresets: unknown[];
  /** Performance mode (perfMode.ts): "auto" turns it on for a weak device. */
  perfMode: PerfSetting;
  /** Page ids in the order the sidebar draws them; a page not named keeps its
   * built-in place after those that are, and [] is the built-in order. One
   * list for both sites, each sorting its own entries by it (orderPages() in
   * internalPages.ts). */
  sidebarOrder: string[];
}

/** The id is what gets sent (the server resolves it); the url is only for showing it. */
export interface GifFav {
  id: string;
  url: string;
}

// Settings ride along in every cloud save; 100 entries is ~15 KB.
export const GIF_FAV_MAX = 100;

// Retired defaults; anyone still holding one gets pulled back onto the current
// default. The first two paths stopped speaking wisp: they answer a plain 200
// instead of upgrading, so a stored copy hangs every navigation for ~45s and
// looks exactly like a rewriter bug. The last two are the previous baked
// defaults, which a stored copy would keep pinned and readable in localStorage
// and every cloud save. All encoded so a "wss://" grep of the bundle can't find
// the hosts through them: the unobfuscated SVG build ships this file as text.
const LEGACY_WISP_URLS = [
  "L3BzaXcvdHNlYi5ucmVmLy86c3N3",
  "L3Rla2Nvcy90c2ViLm5yZWYvLzpzc3c=",
  "L3Rla2Nvcy9tb2Muc3BtYWNsbGFieWVsbG92bnJ1YmtjYWxibmV0c2lyay8vOnNzdw==",
  "L3Rla2Nvcy9tb2MuZ25pZHJhb2JldGlrZG5hbHNpZXJkYXBodHVvcy8vOnNzdw==",
].map(decodeWispUrl);

/**
 * Absolute wisp endpoint, used only when there's no `location` to derive a
 * same-origin one from. Normal and self-hosted deploys never reach this —
 * they get `/socket/` on their own host — and portable/CDN builds bake in
 * VITE_WISP_URL instead.
 */
const FALLBACK_WISP_URL = "wss://flameon.top/socket/";

const STORAGE_SALT: string = typeof __STORAGE_SALT__ === "string" ? __STORAGE_SALT__ : "dev";
const LEGACY_STORAGE_KEY = "flame_settings";

function fnv(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function settingsStorageKey(): string {
  return STORAGE_SALT === "dev" ? LEGACY_STORAGE_KEY : fnv(`${STORAGE_SALT} settings`);
}

// fnv() output: a uint32 in base36.
const SALTED_KEY = /^[0-9a-z]{1,7}$/;

// What a settings blob holds as background.value where an uploaded image used
// to be; the image itself is under WALLPAPER_KEY. A data: URL of its own, so a
// tab still running a build from before the move, which hands the value
// straight to CSS, draws nothing instead of requesting it. The suffix is new
// for every upload, so the blob changes whenever the image does: that is what
// other tabs' storage event and the parse cache in loadSettings() go by.
const WALLPAPER_SENTINEL = "data:,device-wallpaper-";
const newWallpaperSentinel = () =>
  WALLPAPER_SENTINEL + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const isWallpaperSentinel = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith(WALLPAPER_SENTINEL);
const isUploadedImage = (v: unknown): v is string =>
  typeof v === "string" && v.startsWith("data:") && !isWallpaperSentinel(v);

/**
 * Takes an uploaded image out of the settings blob stored under `key` and
 * leaves a sentinel. Returns the blob as now stored, or null when it held no
 * image or there was no room to move it. `keepImage: false` is for a blob
 * nothing reads any more, whose image must not replace the current one.
 */
function moveWallpaperOut(
  storage: Storage,
  key: string,
  raw: string,
  parsed: { background?: { value?: unknown } } | null,
  keepImage = true,
): { raw: string; sentinel: string } | null {
  const image = parsed?.background?.value;
  if (!isUploadedImage(image)) return null;
  const sentinel = newWallpaperSentinel();
  const slim = JSON.stringify({
    ...parsed,
    background: { ...parsed?.background, value: sentinel },
  });
  // Slim blob first: the image does not fit in the store twice, and `raw`
  // still has it if the second write fails.
  storage.setItem(key, slim);
  if (keepImage) {
    try {
      storage.setItem(WALLPAPER_KEY, image);
    } catch {
      storage.setItem(key, raw);
      return null;
    }
  }
  return { raw: slim, sentinel };
}

/**
 * The key is salted with the build id, so every deploy looks under a fresh key
 * and would boot everyone on defaults. This carries the previous build's copy
 * over and deletes the rest: an uploaded wallpaper makes each copy a multi-MB
 * data URL, and two of them fill the quota so nothing saves at all.
 */
export function migrateSettingsKey(
  storage: Storage = localStorage,
  key = settingsStorageKey(),
): void {
  if (key === LEGACY_STORAGE_KEY) return;
  const orphans: { k: string; raw: string; fields: number }[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k || k === key || !SALTED_KEY.test(k)) continue;
    const raw = storage.getItem(k) ?? "";
    try {
      const v = JSON.parse(raw);
      if (typeof v?.theme === "string" && typeof v?.wisp === "string") {
        orphans.push({ k, raw, fields: Object.keys(v).length });
      }
    } catch {
      // Not JSON, so some other short key rather than a settings copy.
    }
  }
  // ponytail: no saved-at stamp, so the newest schema (most fields) wins and
  // ties are arbitrary. Only the first run can see several; after that each
  // deploy leaves exactly one behind.
  const best =
    storage.getItem(key) === null
      ? orphans.sort((a, b) => b.fields - a.fields)[0]
      : undefined;
  for (const o of orphans) if (o !== best) storage.removeItem(o.k);
  if (best) {
    // Move, not copy: a wallpaper-sized copy may not fit beside the original.
    storage.removeItem(best.k);
    try {
      storage.setItem(key, best.raw);
    } catch {
      storage.setItem(best.k, best.raw);
    }
  }
  const legacy = storage.getItem(LEGACY_STORAGE_KEY);
  if (!legacy) return;
  const adopt = !best && storage.getItem(key) === null;
  // The pre-salt copy is read by nothing once a salted one exists, but it is
  // in every cloud save, and with a wallpaper inside it alone kept the upload
  // over the body limit. Being adopted, it would not fit beside its own copy.
  let slim = legacy;
  try {
    slim = moveWallpaperOut(storage, LEGACY_STORAGE_KEY, legacy, JSON.parse(legacy), adopt)?.raw ?? legacy;
  } catch {
    // Not JSON: copied as it is, and readSettings() falls back to defaults.
  }
  if (adopt) storage.setItem(key, slim);
}

if (typeof window !== "undefined") {
  try {
    migrateSettingsKey();
  } catch {}
  // A pull writes back every key in the cloud copy, the settings past builds
  // saved among them. Left until the next load, they went up again with every
  // push (an old wallpaper included), and a browser signing in after a deploy
  // showed defaults until it was reloaded.
  window.addEventListener(CLOUD_SAVE_RESTORED, () => {
    try {
      migrateSettingsKey();
    } catch {
      // Same as at load: a store that cannot be tidied is still usable.
    }
  });
}

/** Wisp server on the page's own origin, so a self-hosted deploy works untouched. */
/**
 * Public wisp for local development. A dev host serves no /socket/ of its own,
 * so the derived same-origin default just hangs every navigation — which looks
 * exactly like a rewriter bug and has cost real debugging time.
 */
const DEV_WISP_URL = "wss://anura.pro/";

const DEV_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

function defaultWispUrl(): string {
  if (typeof location === "undefined") return FALLBACK_WISP_URL;
  if (DEV_HOSTS.has(location.hostname)) return DEV_WISP_URL;
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/socket/`;
}

export const DEFAULTS: Settings = {
  // Each site opens in its own theme, whichever look it wears.
  theme: BRAND,
  customTheme: {
    mode: "dark",
    accent: LOOK_ACCENT_DEFAULT,
  },
  background: {
    type: "none",
    value: "",
    blur: 0,
    opacity: 100,
  },
  glass: {
    enabled: false,
    blur: 18,
    opacity: 72,
  },
  cloak: "coursera",
  showShortcuts: true,
  homeWidgets: [...DEFAULT_WIDGETS],
  homeWidgetSizes: {},
  homeTodos: [],
  homeNote: "",
  workspaces: [],
  musicRadio: true,
  accurateSpectrum: false,
  wisp: decodeWispUrl(typeof __WISP_URL__ === "string" ? __WISP_URL__ : "") || defaultWispUrl(),
  transport: "epoxy",
  engine: "default",
  rewriterFlags: {},
  identityMode: "mirror",
  userAgent: "",
  panicKey: "`",
  panicUrl: "https://google.com",
  autoCoverFrame: false,
  confirmBeforeLeave: false,
  googleFont: "",
  searchEngine: "brave",
  customSearchTemplate: "",
  legacyGames: false,
  legacyGamesNoticed: false,
  dmNoticeDismissed: false,
  dmSafetyDismissed: {},
  charMaskLevel: 0,
  mutedChannels: [],
  gifFavorites: [],
  ageBlocked: false,
  staffRecord: false,
  snow: false,
  snowStyle: SNOW_STYLE_DEFAULT,
  appearancePresets: [],
  perfMode: "auto",
  sidebarOrder: [],
};

const STORAGE_KEY = settingsStorageKey();

// readSettings() runs at least seven times during boot and again inside every
// patchSettings(), and the parse was the whole cost. Keyed on the stored string
// rather than cleared on write, so a change from another tab or from a
// cloud-save pull (which sets the key directly) is still picked up. Every
// caller is handed the same object: it is read-only.
type Loaded = {
  raw: string;
  settings: Settings;
  /** The blob's background.value when that is a wallpaper sentinel, else "". */
  sentinel: string;
};
let loaded: Loaded | null = null;

function loadSettings(): Loaded | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  if (raw !== loaded?.raw) loaded = parseSettings(raw, loaded);
  return loaded;
}

export function readSettings(): Settings {
  try {
    return loadSettings()?.settings ?? DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

function parseSettings(raw: string, previous: Loaded | null): Loaded {
  const parsed = JSON.parse(raw);
  const background: BackgroundSetting = { ...DEFAULTS.background, ...(parsed?.background ?? {}) };
  let sentinel = "";
  if (isWallpaperSentinel(background.value)) {
    sentinel = background.value;
    // Same sentinel, same image: any other settings change lands here, and
    // must not read megabytes back out of storage. No image at all is a
    // sentinel pulled from the account's other device, and reads as unset.
    background.value =
      previous?.sentinel === sentinel
        ? previous.settings.background.value
        : (localStorage.getItem(WALLPAPER_KEY) ?? "");
  } else {
    // A blob from before the image had its own key, or one a pull restored.
    const moved = moveWallpaperOut(localStorage, STORAGE_KEY, raw, parsed);
    if (moved) ({ raw, sentinel } = moved);
  }
  const customTheme = {
    ...DEFAULTS.customTheme,
    ...(parsed?.customTheme ?? {}),
  };
  const settings: Settings = {
    ...DEFAULTS,
    ...parsed,
    // The list differs by brand, and a settings copy saved on one site can
    // reach the other (a cloud save, or the CDN hosts, which are one origin
    // for both): "fern" there is not a theme here.
    theme: THEMES.some((t) => t.id === parsed?.theme) ? parsed.theme : DEFAULTS.theme,
    // Stored copies of the retired default get pulled onto the current host.
    wisp:
      !parsed?.wisp || LEGACY_WISP_URLS.includes(parsed.wisp)
        ? DEFAULTS.wisp
        : parsed.wisp,
    customTheme: {
      mode: customTheme.mode === "light" ? "light" : "dark",
      accent: normalizeHex(String(customTheme.accent ?? "")),
      ...(customTheme.vars ? { vars: customTheme.vars } : {}),
    },
    background,
    glass: normalizeGlass(parsed?.glass),
    snow: parsed?.snow === true,
    snowStyle: normalizeSnowStyle(parsed?.snowStyle),
    perfMode: normalizePerfSetting(parsed?.perfMode),
    appearancePresets: Array.isArray(parsed?.appearancePresets) ? parsed.appearancePresets : [],
    rewriterFlags: { ...(parsed?.rewriterFlags ?? {}) },
    homeWidgets: normalizeWidgets(parsed?.homeWidgets),
    homeWidgetSizes: normalizeSizes(parsed?.homeWidgetSizes),
    homeTodos: normalizeTodos(parsed?.homeTodos),
    homeNote: normalizeNote(parsed?.homeNote),
    workspaces: normalizeWorkspaces(parsed?.workspaces),
    dmSafetyDismissed: Object.fromEntries(
      Object.entries(
        parsed?.dmSafetyDismissed && typeof parsed.dmSafetyDismissed === "object" && !Array.isArray(parsed.dmSafetyDismissed)
          ? parsed.dmSafetyDismissed
          : {},
      ).filter(([, v]) => typeof v === "number" && Number.isFinite(v)),
    ),
    // Chat builds a Set from this; a hand-edited non-array would throw there.
    mutedChannels: Array.isArray(parsed?.mutedChannels)
      ? parsed.mutedChannels.filter((n: unknown) => typeof n === "string")
      : [],
    // Only the shape is checked here: an id that is no page is ignored where
    // the shells sort by this (orderPages), and may be the other site's.
    sidebarOrder: Array.isArray(parsed?.sidebarOrder)
      ? parsed.sidebarOrder.filter((n: unknown) => typeof n === "string")
      : [],
    gifFavorites: Array.isArray(parsed?.gifFavorites)
      ? parsed.gifFavorites
          .filter(
            (f: Partial<GifFav> | null) =>
              typeof f?.id === "string" && typeof f?.url === "string",
          )
          .slice(0, GIF_FAV_MAX)
      : [],
  };
  return { raw, settings, sentinel };
}

/** `background` as the blob stores it, with an uploaded image put under its own key. */
function storeBackground(background: BackgroundSetting): BackgroundSetting {
  let current: Loaded | null = null;
  try {
    current = loadSettings();
  } catch {
    // An unreadable blob is about to be replaced anyway.
  }
  const { value } = background;
  const shown = current?.settings.background.value;
  if (isUploadedImage(value)) {
    // Unchanged, which is every write that is not an upload: megabytes that
    // must not be written again. With no sentinel it is still inside the blob
    // (no room to move it when read) and stays there until a read can.
    if (value === shown) return current?.sentinel ? { ...background, value: current.sentinel } : background;
    // Throws when the store is full, before the blob is touched; the upload
    // in Settings.tsx reports it.
    localStorage.setItem(WALLPAPER_KEY, value);
    return { ...background, value: newWallpaperSentinel() };
  }
  // Only a file exported by an older build holds one. It is not this
  // browser's image to delete.
  if (isWallpaperSentinel(value)) return background;
  // The image is on the account's other device and read as "" here. Writing
  // that "" back with some unrelated change would take the wallpaper away
  // from the device that has it.
  if (!value && !shown && current?.sentinel) return { ...background, value: current.sentinel };
  localStorage.removeItem(WALLPAPER_KEY);
  return background;
}

/**
 * Fired on window whenever settings are written from *this* document. The
 * "storage" event only reaches other documents on the origin, so anything
 * living in the same document as the settings panel (WallpaperLayer) would
 * otherwise never see an edit until a reload.
 */
export const SETTINGS_EVENT = "flame:settings";

export function writeSettings(s: Settings) {
  // The default is stored as "" (readSettings fills it back in) so the baked
  // wisp host never lands in localStorage, and from there in the cloud save.
  let stored = s.wisp === DEFAULTS.wisp ? { ...s, wisp: "" } : s;
  // Absent on the partial object an import can hand over.
  if (s.background) stored = { ...stored, background: storeBackground(s.background) };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  markSettingsUnpushed(STORAGE_KEY);
  try {
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: s }));
  } catch {}
}

/** Subscribe to settings changes from this document *and* from other tabs. */
export function onSettingsChange(handler: (s: Settings) => void): () => void {
  // Other keys change constantly (the music queue is saved several times a
  // second while playing) and each re-read parses the whole settings blob.
  // A null key means localStorage.clear().
  const fromStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) handler(readSettings());
  };
  const fromLocal = (e: Event) =>
    handler((e as CustomEvent<Settings>).detail ?? readSettings());
  window.addEventListener("storage", fromStorage);
  window.addEventListener(SETTINGS_EVENT, fromLocal);
  return () => {
    window.removeEventListener("storage", fromStorage);
    window.removeEventListener(SETTINGS_EVENT, fromLocal);
  };
}

export function patchSettings(patch: Partial<Settings>): Settings {
  const next = { ...readSettings(), ...patch };
  writeSettings(next);
  return next;
}

export const CUSTOM_THEME_PROPS = [
  "--bg",
  "--bg-1",
  "--bg-2",
  "--bg-3",
  "--bg-4",
  "--accent",
  "--accent-2",
  "--accent-glow",
  "--text",
  "--text-muted",
  "--bright-text",
  "--border",
  "--border-2",
  "--border-3",
  "--border-4",
] as const;

export type CustomThemeVarName = (typeof CUSTOM_THEME_PROPS)[number];

/**
 * Glass values come out of localStorage, so they can be anything. Clamping
 * here (rather than at the slider) keeps a hand-edited or stale stored value
 * from writing a nonsense blur radius onto the root element.
 */
function normalizeGlass(raw: unknown): GlassSetting {
  const g = (raw ?? {}) as Partial<GlassSetting>;
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  return {
    enabled: g.enabled === true,
    blur: clamp(
      num(g.blur, DEFAULTS.glass.blur),
      GLASS_LIMITS.blur.min,
      GLASS_LIMITS.blur.max,
    ),
    opacity: clamp(
      num(g.opacity, DEFAULTS.glass.opacity),
      GLASS_LIMITS.opacity.min,
      GLASS_LIMITS.opacity.max,
    ),
  };
}

function normalizeHex(hex: string) {
  const raw = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split("")
      .map((c) => c + c)
      .join("")
      .toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toLowerCase()}`;
  return DEFAULTS.customTheme.accent;
}

function hexToRgb(hex: string) {
  const normalized = normalizeHex(hex).slice(1);
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
}

function hsl(h: number, s: number, l: number) {
  return `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%)`;
}

function customThemeVars(customTheme: CustomTheme) {
  const accent = normalizeHex(customTheme.accent);
  const { r, g, b } = hexToRgb(accent);
  const [wheel, sat, lum] = rgbToHsl(r, g, b);
  const h = wheel * 60;
  const s = sat * 100;
  const l = lum * 100;
  const tint = clamp(s * 0.34, 10, 34);
  const accent2 = hsl(h, clamp(s, 35, 90), clamp(l - 12, 22, 70));

  if (customTheme.mode === "light") {
    return {
      "--bg": hsl(h, tint, 99),
      "--bg-1": hsl(h, tint, 97),
      "--bg-2": hsl(h, tint, 94),
      "--bg-3": hsl(h, tint, 90),
      "--bg-4": hsl(h, tint, 84),
      "--accent": accent,
      "--accent-2": accent2,
      "--accent-glow": `rgba(${r}, ${g}, ${b}, 0.5)`,
      "--text": hsl(h, 18, 24),
      "--text-muted": hsl(h, 12, 43),
      "--bright-text": hsl(h, 24, 8),
      "--border": `rgba(${r}, ${g}, ${b}, 0.22)`,
      "--border-2": `rgba(${r}, ${g}, ${b}, 0.14)`,
      "--border-3": `rgba(${r}, ${g}, ${b}, 0.09)`,
      "--border-4": `rgba(${r}, ${g}, ${b}, 0.07)`,
    };
  }

  return {
    "--bg": hsl(h, tint, 3),
    "--bg-1": hsl(h, tint, 5),
    "--bg-2": hsl(h, tint, 8),
    "--bg-3": hsl(h, tint, 11),
    "--bg-4": hsl(h, tint, 15),
    "--accent": accent,
    "--accent-2": accent2,
    "--accent-glow": `rgba(${r}, ${g}, ${b}, 0.74)`,
    "--text": hsl(h, 18, 84),
    "--text-muted": hsl(h, 13, 62),
    "--bright-text": hsl(h, 30, 98),
    "--border": `rgba(${r}, ${g}, ${b}, 0.24)`,
    "--border-2": `rgba(${r}, ${g}, ${b}, 0.16)`,
    "--border-3": `rgba(${r}, ${g}, ${b}, 0.1)`,
    "--border-4": `rgba(${r}, ${g}, ${b}, 0.06)`,
  };
}

/**
 * The surface variables are consumed as --bg .. --bg-4 but *declared* as
 * --bg-base .. --bg-4-base, because glass mode derives the translucent value
 * from the solid one and a custom property may not reference itself (see the
 * "Glass mode" block in App.css).
 *
 * CUSTOM_THEME_PROPS keeps the plain names: they are the keys of
 * customTheme.vars in localStorage and the labels in the advanced editor, so
 * renaming them would invalidate everyone's saved custom theme. The
 * translation happens here instead, at the point the value is written to the
 * DOM. Writing the plain name would set an inline --bg that outranks the
 * [data-glass] rule, silently opting custom themes out of glass.
 */
function surfaceVarTarget(prop: string): string {
  return /^--bg(-[1-4])?$/.test(prop) ? `${prop}-base` : prop;
}

function clearCustomThemeVars() {
  CUSTOM_THEME_PROPS.forEach((prop) =>
    document.documentElement.style.removeProperty(surfaceVarTarget(prop)),
  );
}

/**
 * The fern theme, whole, for an accent: what the custom theme derives from
 * that accent in dark mode, so the surfaces and the text carry a little of its
 * hue. The theme block in App.css is this for the default accent, written out
 * for the paint before any script runs (settings.test.ts holds the two
 * together).
 */
export function fernThemeVars(accent: string) {
  // Always "dark": the mode belongs to the custom theme's editor.
  const vars = customThemeVars({ mode: "dark", accent });
  // The pick itself, darkened: the derived secondary has a saturation floor,
  // which turns a white accent (Cloud) pink. A colour and not a var(), since
  // the Fern build registers --accent-2 as <color> for its cross-fade. The
  // glow is already the pick at reduced alpha.
  vars["--accent-2"] = `color-mix(in srgb, ${vars["--accent"]} 72%, black)`;
  return vars;
}

/**
 * Void where its accent is picked: neutral dark surfaces and text, so any
 * accent sits on them, and nothing of the pick but the accent itself.
 */
export function voidThemeVars(accent: string) {
  const hex = normalizeHex(accent);
  const { r, g, b } = hexToRgb(hex);
  return {
    "--bg": "hsl(0 0% 3%)",
    "--bg-1": "hsl(0 0% 5%)",
    "--bg-2": "hsl(0 0% 8%)",
    "--bg-3": "hsl(0 0% 11%)",
    "--bg-4": "hsl(0 0% 15%)",
    "--accent": hex,
    // A colour and not a var(), for the reason in fernThemeVars().
    "--accent-2": `color-mix(in srgb, ${hex} 72%, black)`,
    "--accent-glow": `rgba(${r}, ${g}, ${b}, 0.74)`,
    "--text": "hsl(0 0% 84%)",
    "--text-muted": "hsl(0 0% 62%)",
    "--bright-text": "hsl(0 0% 98%)",
    "--border": "rgba(255, 255, 255, 0.22)",
    "--border-2": "rgba(255, 255, 255, 0.15)",
    "--border-3": "rgba(255, 255, 255, 0.1)",
    "--border-4": "rgba(255, 255, 255, 0.06)",
  };
}

/**
 * The data-theme value a stylesheet key is on the page under. A build gives
 * each key a nonce (vite.config.ts), so the page never carries a theme's name.
 * Dev and bun tests have no map and get the key back.
 */
export function themeAttr(key: string): string {
  const nonces = typeof __THEME_ATTRS__ !== "undefined" ? __THEME_ATTRS__ : {};
  return nonces[key] ?? key;
}

export function applyTheme(theme: ThemeId, customTheme = DEFAULTS.customTheme) {
  clearCustomThemeVars();
  document.documentElement.dataset.theme = themeAttr(theme === "fern" ? FERN_THEME_ATTR : theme);
  if (theme === "void" && VOID_TAKES_ACCENT) {
    Object.entries(voidThemeVars(customTheme.accent || LOOK_ACCENT_DEFAULT)).forEach(([prop, value]) =>
      document.documentElement.style.setProperty(surfaceVarTarget(prop), value),
    );
    return;
  }
  if (theme === "fern") {
    // The default accent is the theme block's own, and the clear above has
    // already taken an earlier pick off: nothing to write.
    if (!customTheme.accent || normalizeHex(customTheme.accent) === FERN_ACCENT_DEFAULT) return;
    Object.entries(fernThemeVars(customTheme.accent)).forEach(([prop, value]) =>
      document.documentElement.style.setProperty(surfaceVarTarget(prop), value),
    );
    return;
  }
  if (theme !== "custom") return;
  const vars = { ...customThemeVars(customTheme), ...customTheme.vars };
  Object.entries(vars).forEach(([prop, value]) => {
    if (value) document.documentElement.style.setProperty(surfaceVarTarget(prop), value);
  });
}

export function applyGlass(glass: GlassSetting = DEFAULTS.glass) {
  const root = document.documentElement;
  // Glass is a backdrop blur over every pane, the costliest effect there is.
  // The setting is kept, so turning performance mode off brings it back.
  if (!glass.enabled || isPerfMode()) {
    delete root.dataset.glass;
    root.style.removeProperty("--glass-alpha");
    root.style.removeProperty("--glass-blur");
    return;
  }
  const { blur, opacity } = normalizeGlass(glass);
  root.dataset.glass = "";
  root.style.setProperty("--glass-alpha", `${opacity}%`);
  root.style.setProperty("--glass-blur", `${blur}px`);
}

// The icon the page shipped with. The S3 index.html inlines it as a data: URL
// so the tab icon costs the bucket nothing; putting assetUrl("favicon.svg")
// back on "no cloak" would undo that with a GET per visit.
let shippedIcon: string | undefined;

export function applyCloak(cloakId: string) {
  const cloak = CLOAKS.find((c) => c.id === cloakId) ?? CLOAKS[0];
  document.title = cloak.title;
  let desc = document.querySelector<HTMLMetaElement>("meta[name='description']");
  if (cloak.description) {
    if (!desc) {
      desc = document.createElement("meta");
      desc.name = "description";
      document.head.appendChild(desc);
    }
    desc.content = cloak.description;
  }
  let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  shippedIcon ??= link.getAttribute("href") || assetUrl("favicon.svg");
  link.href = cloak.id === "none" ? shippedIcon : cloakFavicon(cloak.domain);
}

/**
 * Re-open the site inside an about:blank tab: a new blank tab is filled with a
 * full-page iframe pointing back here, so the visible URL is just "about:blank"
 * and the site stays out of history. The current tab is then sent to the panic
 * URL so nothing incriminating is left behind it. Returns false if the popup
 * was blocked (the caller surfaces that).
 */
export function openInAboutBlank(
  url: string = location.href,
  redirectCurrentTo?: string,
): boolean {
  const win = window.open("about:blank", "_blank");
  if (!win || !win.document) return false;
  const doc = win.document;
  // Carry the current title + favicon so the blank tab still reads as the cloak.
  doc.title = document.title;
  const icon = doc.createElement("link");
  icon.rel = "icon";
  // Absolute on both sides: the <link>'s .href property is already resolved,
  // and the fallback has to be too — a relative one would resolve against
  // about:blank in the new window and show the browser's default icon, which
  // is exactly the tell the cloak exists to remove.
  icon.href =
    document.querySelector<HTMLLinkElement>("link[rel='icon']")?.href ??
    absoluteAssetUrl("favicon.svg");
  doc.head.appendChild(icon);
  const style = doc.createElement("style");
  style.textContent =
    "html,body{margin:0;height:100%;overflow:hidden;background:#000}iframe{border:0;width:100%;height:100%;display:block}";
  doc.head.appendChild(style);
  const frame = doc.createElement("iframe");
  frame.src = url;
  frame.referrerPolicy = "no-referrer";
  frame.allow = [
    "autoplay", "fullscreen", "clipboard-read", "clipboard-write",
    "camera", "microphone", "display-capture", "encrypted-media",
    "web-share", "geolocation", "payment", "publickey-credentials-get",
  ].join("; ");
  frame.setAttribute("allowfullscreen", "");
  doc.body.appendChild(frame);
  if (redirectCurrentTo) {
    allowLeave();
    try {
      location.replace(redirectCurrentTo);
    } catch {
      /* ignore — the blank tab still opened */
    }
  }
  return true;
}

export function openInBlob(
  url: string = location.href,
  redirectCurrentTo?: string,
): boolean {
  const title = document.title;
  const iconHref =
    document.querySelector<HTMLLinkElement>("link[rel='icon']")?.href ??
    absoluteAssetUrl("favicon.svg");
  const html = `<!DOCTYPE html><html><head><title>${title.replace(/</g, "&lt;")}</title><link rel="icon" href="${iconHref}"><style>html,body{margin:0;height:100%;overflow:hidden;background:#000}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe src="${url}" referrerpolicy="no-referrer" allow="autoplay; fullscreen; clipboard-read; clipboard-write; camera; microphone; display-capture; encrypted-media; web-share; geolocation; payment; publickey-credentials-get" allowfullscreen></iframe></body></html>`;
  const blob = new Blob([html], { type: "text/html" });
  const blobUrl = URL.createObjectURL(blob);
  const win = window.open(blobUrl, "_blank");
  URL.revokeObjectURL(blobUrl);
  if (!win) return false;
  if (redirectCurrentTo) {
    allowLeave();
    try {
      location.replace(redirectCurrentTo);
    } catch {
      /* ignore */
    }
  }
  return true;
}

const GOOGLE_FONT_LINK_ID = "flame-google-font";

/**
 * The font picker's own choices. All but Inter ship in the bundle: they set
 * the variable directly and skip the Google stylesheet, because Google answers
 * 400 for a family it does not carry. Inter it does carry, so Inter is served
 * from there to keep its bytes off our bandwidth.
 */
export const BUNDLED_FONTS = [
  "SF Compact Text",
  "Adwaita Sans",
  "Inter",
  "gg sans",
  "Netflix Sans",
  "Helvetica Neue",
] as const;

// Every weight the UI draws, font-normal to font-extrabold. Inter was bundled
// at exactly these, and a weight left out has no face: it silently renders as
// the nearest one that has.
const INTER_WEIGHTS = "400;500;600;700;800";

// Fern's face when no font is picked, through the same link and variable as a
// picked one. Where Google Fonts is blocked the rest of that stack shows: the
// system font.
const FERN_FONT = FERN ? "Google Sans Flex" : "";

export function applyGoogleFont(name: string) {
  const trimmed = (name || "").trim() || FERN_FONT;
  const existing = document.getElementById(
    GOOGLE_FONT_LINK_ID,
  ) as HTMLLinkElement | null;
  if (!trimmed) {
    existing?.remove();
    document.documentElement.style.removeProperty("--flame-font");
    return;
  }
  // Only allow letters, digits, spaces — matches Google Fonts family syntax
  // and blocks header/CSS injection via the query string.
  const safe = trimmed.replace(/[^A-Za-z0-9 ]/g, "").trim();
  if (!safe) {
    existing?.remove();
    document.documentElement.style.removeProperty("--flame-font");
    return;
  }
  const bundled = BUNDLED_FONTS.find(
    (f) => f.toLowerCase() === safe.toLowerCase(),
  );
  if (bundled && bundled !== "Inter") {
    existing?.remove();
    document.documentElement.style.setProperty(
      "--flame-font",
      `"${bundled}", ui-sans-serif, system-ui, sans-serif`,
    );
    return;
  }

  // The picker's spelling, not the stored one: css2 answers 400 for "inter",
  // and settings saved while Inter was bundled may hold any casing.
  const shown = bundled ?? safe;
  const family = shown.replace(/\s+/g, "+");
  // FERN_FONT is a variable family, so a range is one rule per script for
  // every weight the UI draws (the same files; a list is a rule per weight,
  // five times the stylesheet). Never true on Flame, where FERN_FONT is "".
  const weights = bundled
    ? INTER_WEIGHTS
    : shown === FERN_FONT
      ? "400..800"
      : "300;400;500;600;700";
  const href = `https://fonts.googleapis.com/css2?family=${family}:wght@${weights}&display=swap`;
  let link = existing;
  if (!link) {
    link = document.createElement("link");
    link.id = GOOGLE_FONT_LINK_ID;
    link.rel = "stylesheet";
    document.head.appendChild(link);
  }
  // A family without every requested weight makes css2 answer 400 for the
  // whole stylesheet, so the font silently never loads. Fall back to the
  // plain family request (default weight) when that happens.
  link.onerror = () => {
    const plain = `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
    if (link.href !== plain) link.href = plain;
  };
  if (link.href !== href) link.href = href;
  document.fonts?.load(`400 16px "${shown}"`).catch(() => {});
  const stack = `"${shown}", ui-sans-serif, system-ui, sans-serif`;
  document.documentElement.style.setProperty("--flame-font", stack);
}

export function applySettings(s: Settings = readSettings()) {
  // "none" was the old default; migrate existing users to the current default.
  if (s.cloak === "none") {
    s = patchSettings({ cloak: "coursera" });
  }
  // Before applyGlass: glass reads whether performance mode is on.
  setPerfSetting(s.perfMode);
  applyTheme(s.theme, s.customTheme);
  applyGlass(s.glass);
  applyCloak(s.cloak);
  applyGoogleFont(s.googleFont);
}

const FLAME_PREFIX = "flame_";

export function exportAll(): string {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    // The mark describes this browser's session, not the user's data, and
    // the wallpaper is already in the settings written below.
    // A device id in a file would give the next device that imports it this one's identity.
    if (!k || !k.startsWith(FLAME_PREFIX) || isDeviceKey(k) || k === UNPUSHED_SETTINGS_KEY || k === WALLPAPER_KEY) continue;
    try {
      out[k] = JSON.parse(localStorage.getItem(k) ?? "null");
    } catch {
      out[k] = localStorage.getItem(k);
    }
  }
  // Built apps keep settings under a salted key the prefix scan never sees, and
  // a stale pre-salt copy may still sit under flame_settings.
  out[LEGACY_STORAGE_KEY] = readSettings();
  return JSON.stringify(out, null, 2);
}

export function importAll(json: string) {
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid file");
  for (const [k, v] of Object.entries(parsed)) {
    if (!k.startsWith(FLAME_PREFIX) || isDeviceKey(k)) continue;
    if (k === LEGACY_STORAGE_KEY) {
      // Raw flame_settings is never read once the salted key exists.
      if (v && typeof v === "object") writeSettings(v as Settings);
      continue;
    }
    localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

export function clearBrowsingData() {
  ["flame_bookmarks", "flame_recent", "flame_movie_favs"].forEach((k) =>
    localStorage.removeItem(k),
  );
}

export function resetAll() {
  const keys: string[] = [STORAGE_KEY];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    // A reset must not give this device a new identity: a banned or linked
    // device would otherwise clear its id here and come back as a stranger.
    if (k && k.startsWith(FLAME_PREFIX) && !isDeviceKey(k)) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
  // It still holds the wallpaper that was just removed.
  loaded = null;
}

if (typeof window !== "undefined") {
  const followPerfSetting = () => {
    try {
      setPerfSetting(readSettings().perfMode);
    } catch {
      // Unreadable settings leave the mode as it was.
    }
  };
  // A change from another tab or a cloud-save pull; this document's own edits
  // reach it through applySettings(). A no-op when nothing changed.
  onSettingsChange(followPerfSetting);
  window.addEventListener(CLOUD_SAVE_RESTORED, followPerfSetting);
  // Auto can flip on its own (the frame-rate probe finishes after load), and
  // glass is drawn from the setting, not from the mode.
  subscribePerfMode(() => {
    try {
      applyGlass(readSettings().glass);
    } catch {
      // Same as above.
    }
  });
}
