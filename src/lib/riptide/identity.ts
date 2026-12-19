

import { readSettings, patchSettings, type IdentityMode } from "../settings";
import { asNative, installNativeToString, define } from "./membrane/nativize";
import { navigatorRoot, screenRoot } from "./membrane/roots";
import { installFontSpoof } from "./membrane/fontSpoof";

export type { IdentityMode };

export interface IdentityProfile {
  label: string;
  ua: string;
  uaBrands: { brand: string; version: string }[];
  uaFullVersion: string;
  platform: string;
  uaPlatform: string;

  mobile?: boolean;
  vendor: string;
  language: string;
  languages: string[];
  hardwareConcurrency: number;
  deviceMemory: number;
  timezone: string;
  
  timezoneOffsetMin: number;
  screen: {
    width: number;
    height: number;
    availWidth: number;
    availHeight: number;
    colorDepth: number;
    pixelDepth: number;
    devicePixelRatio: number;
  };
  webgl: { vendor: string; renderer: string };
  
  fonts: string[];
}

const WINDOWS_FONTS = [
  "Arial",
  "Arial Black",
  "Calibri",
  "Cambria",
  "Cambria Math",
  "Comic Sans MS",
  "Consolas",
  "Courier New",
  "Georgia",
  "Impact",
  "Lucida Console",
  "Lucida Sans Unicode",
  "Microsoft Sans Serif",
  "MS Gothic",
  "MS PGothic",
  "MS Sans Serif",
  "MS Serif",
  "Palatino Linotype",
  "Segoe Print",
  "Segoe Script",
  "Segoe UI",
  "Segoe UI Light",
  "Segoe UI Semibold",
  "Segoe UI Symbol",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
  "Wingdings",
];

const MACOS_FONTS = [
  "American Typewriter",
  "Andale Mono",
  "Apple Color Emoji",
  "Apple SD Gothic Neo",
  "Arial",
  "Arial Black",
  "Comic Sans MS",
  "Courier",
  "Courier New",
  "Geneva",
  "Georgia",
  "Helvetica",
  "Helvetica Neue",
  "Impact",
  "Lucida Grande",
  "Menlo",
  "Monaco",
  "Optima",
  "Palatino",
  "Papyrus",
  "Tahoma",
  "Times",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
];


export const PROFILE_POOL: IdentityProfile[] = [
  {
    label: "Chrome 131 · Windows 11 · 1080p",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    uaBrands: [
      { brand: "Google Chrome", version: "131" },
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ],
    uaFullVersion: "131.0.6778.86",
    platform: "Win32",
    uaPlatform: "Windows",
    vendor: "Google Inc.",
    language: "en-US",
    languages: ["en-US", "en"],
    hardwareConcurrency: 8,
    deviceMemory: 8,
    timezone: "America/New_York",
    timezoneOffsetMin: 300, 
    screen: {
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1032,
      colorDepth: 24,
      pixelDepth: 24,
      devicePixelRatio: 1,
    },
    webgl: {
      vendor: "Google Inc. (NVIDIA)",
      renderer:
        "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    },
    fonts: WINDOWS_FONTS,
  },
  {
    label: "Chrome 131 · macOS · Retina",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    uaBrands: [
      { brand: "Google Chrome", version: "131" },
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ],
    uaFullVersion: "131.0.6778.86",
    platform: "MacIntel",
    uaPlatform: "macOS",
    vendor: "Google Inc.",
    language: "en-US",
    languages: ["en-US", "en"],
    hardwareConcurrency: 10,
    deviceMemory: 8,
    timezone: "America/Los_Angeles",
    timezoneOffsetMin: 480, 
    screen: {
      width: 1512,
      height: 982,
      availWidth: 1512,
      availHeight: 944,
      colorDepth: 30,
      pixelDepth: 30,
      devicePixelRatio: 2,
    },
    webgl: {
      vendor: "Google Inc. (Apple)",
      renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)",
    },
    fonts: MACOS_FONTS,
  },
];


export type UAPresetGroup = "Desktop" | "Mobile" | "TV" | "Console" | "Other";


export interface UAPreset {
  id: string;
  label: string;
  group: UAPresetGroup;
  ua: string;


  brands?: { brand: string; version: string }[];
  fullVersion?: string;

  platform?: string;
  uaPlatform?: string;
  vendor?: string;
  mobile?: boolean;
}

const CHROME = (v: string) => [
  { brand: "Google Chrome", version: v },
  { brand: "Chromium", version: v },
  { brand: "Not_A Brand", version: "24" },
];


export const UA_PRESETS: UAPreset[] = [
  {
    id: "chrome-win",
    label: "Chrome · Windows",
    group: "Desktop",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    brands: CHROME("131"),
    fullVersion: "131.0.6778.86",
    platform: "Win32",
    uaPlatform: "Windows",
    vendor: "Google Inc.",
  },
  {
    id: "chrome-mac",
    label: "Chrome · macOS",
    group: "Desktop",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    brands: CHROME("131"),
    fullVersion: "131.0.6778.86",
    platform: "MacIntel",
    uaPlatform: "macOS",
    vendor: "Google Inc.",
  },
  {
    id: "safari-mac",
    label: "Safari · macOS",
    group: "Desktop",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
    platform: "MacIntel",
    vendor: "Apple Computer, Inc.",
  },
  {
    id: "firefox-win",
    label: "Firefox · Windows",
    group: "Desktop",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
    platform: "Win32",
    vendor: "",
  },
  {
    id: "edge-win",
    label: "Edge · Windows",
    group: "Desktop",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    brands: [
      { brand: "Microsoft Edge", version: "131" },
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ],
    fullVersion: "131.0.2903.86",
    platform: "Win32",
    uaPlatform: "Windows",
    vendor: "Google Inc.",
  },

  {
    id: "iphone",
    label: "Safari · iPhone",
    group: "Mobile",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
    vendor: "Apple Computer, Inc.",
    mobile: true,
  },
  {
    id: "ipad",
    label: "Safari · iPad",
    group: "Mobile",
    ua: "Mozilla/5.0 (iPad; CPU OS 17_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    platform: "iPad",
    vendor: "Apple Computer, Inc.",
    mobile: true,
  },
  {
    id: "android",
    label: "Chrome · Android",
    group: "Mobile",
    ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    brands: CHROME("131"),
    fullVersion: "131.0.6778.81",
    platform: "Linux armv81",
    uaPlatform: "Android",
    vendor: "Google Inc.",
    mobile: true,
  },

  {
    id: "google-tv",
    label: "Google TV / Chromecast",
    group: "TV",
    ua: "Mozilla/5.0 (Linux; Android 12; Chromecast) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 CrKey/1.56.500000",
    brands: CHROME("120"),
    fullVersion: "120.0.6099.230",
    platform: "Linux armv8l",
    uaPlatform: "Android",
    vendor: "Google Inc.",
  },
  {
    // Unlocks youtube.com/tv (the leanback app). YouTube parses the make,
    // model and year straight out of this string, so keep it intact — the
    // ",gzip(gfe)" Google's frontend appends is deliberately not included.
    id: "cobalt-tv",
    label: "YouTube TV (Cobalt)",
    group: "TV",
    ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Cobalt/25.lts.10.1032802-gold (unlike Gecko) v8/8.8.278.8-jit gles Starboard/16, SmartTV_2023/1.0 (VIZIO, MT5691, Wired)",
    platform: "Linux x86_64",
    vendor: "Google Inc.",
  },
  {
    id: "tizen-tv",
    label: "Samsung TV (Tizen)",
    group: "TV",
    ua: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36",
    platform: "Linux armv8l",
    vendor: "Google Inc.",
  },
  {
    id: "webos-tv",
    label: "LG TV (webOS)",
    group: "TV",
    ua: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.31 Safari/537.36 WebAppManager",
    platform: "Linux armv7l",
    vendor: "Google Inc.",
  },
  {
    id: "fire-tv",
    label: "Amazon Fire TV",
    group: "TV",
    ua: "Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/107.0.5304.91 Safari/537.36",
    platform: "Linux armv8l",
    uaPlatform: "Android",
    vendor: "Google Inc.",
  },
  {
    id: "apple-tv",
    label: "Apple TV (tvOS)",
    group: "TV",
    ua: "Mozilla/5.0 (Apple TV; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
    platform: "MacIntel",
    vendor: "Apple Computer, Inc.",
  },

  {
    id: "ps5",
    label: "PlayStation 5",
    group: "Console",
    ua: "Mozilla/5.0 (PlayStation; PlayStation 5/2.26) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0 Safari/605.1.15",
    platform: "PlayStation 5",
    vendor: "Apple Computer, Inc.",
  },
  {
    id: "xbox",
    label: "Xbox Series X",
    group: "Console",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    brands: [
      { brand: "Microsoft Edge", version: "131" },
      { brand: "Chromium", version: "131" },
      { brand: "Not_A Brand", version: "24" },
    ],
    fullVersion: "131.0.2903.86",
    platform: "Win32",
    uaPlatform: "Windows",
    vendor: "Google Inc.",
  },
  {
    id: "switch",
    label: "Nintendo Switch",
    group: "Console",
    ua: "Mozilla/5.0 (Nintendo Switch; WifiWebAuthApplet) AppleWebKit/609.4 (KHTML, like Gecko) NF/6.0.2.21.3 NintendoBrowser/5.1.0.22433",
    platform: "Nintendo Switch",
    vendor: "",
  },

  {
    id: "googlebot",
    label: "Googlebot",
    group: "Other",
    ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    platform: "Linux x86_64",
    vendor: "",
  },
  {
    id: "bingbot",
    label: "Bingbot",
    group: "Other",
    ua: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    platform: "Linux x86_64",
    vendor: "",
  },
];

export const UA_PRESET_GROUPS: UAPresetGroup[] = [
  "Desktop",
  "Mobile",
  "TV",
  "Console",
  "Other",
];


export function getUserAgentOverride(): string {
  return readSettings().userAgent.trim();
}

export function setUserAgentOverride(ua: string): void {
  patchSettings({ userAgent: ua.trim() });

  active = null;
}


export function hasUserAgentOverride(): boolean {
  return getUserAgentOverride() !== "";
}


function withUserAgent(base: IdentityProfile, ua: string): IdentityProfile {
  const preset = UA_PRESETS.find((p) => p.ua === ua);
  return {
    ...base,
    label: `${base.label} · UA: ${preset?.label ?? "custom"}`,
    ua,



    uaBrands: preset?.brands ?? [],
    uaFullVersion: preset?.fullVersion ?? "",
    platform: preset?.platform ?? base.platform,
    uaPlatform: preset?.uaPlatform ?? base.uaPlatform,
    vendor: preset?.vendor ?? base.vendor,
    mobile: preset?.mobile ?? false,
  };
}


let active: IdentityProfile | null = null;
let activeMode: IdentityMode | null = null;
let activeUa: string | null = null;

export function getMode(): IdentityMode {
  return readSettings().identityMode;
}

export function setMode(m: IdentityMode): void {
  patchSettings({ identityMode: m });
}


export function captureRealProfile(win: Window = window): IdentityProfile {
  const nav = win.navigator;
  const uaData = (nav as Navigator & {
    userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string };
  }).userAgentData;

  let vendor = "";
  let renderer = "";
  try {
    const c = win.document.createElement("canvas");
    const gl = (c.getContext("webgl") ||
      c.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
    if (gl && dbg) {
      vendor = gl.getParameter(UNMASKED_VENDOR_WEBGL) as string;
      renderer = gl.getParameter(UNMASKED_RENDERER_WEBGL) as string;
    }
  } catch {
    
  }

  return {
    label: "Real browser (mirror)",
    ua: nav.userAgent,
    uaBrands: uaData?.brands?.map((b) => ({ ...b })) ?? [],
    uaFullVersion: "",
    platform: nav.platform,
    uaPlatform: uaData?.platform ?? "",
    vendor: nav.vendor,
    language: nav.language,
    languages: [...nav.languages],
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemory:
      (nav as Navigator & { deviceMemory?: number }).deviceMemory ?? 8,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timezoneOffsetMin: new Date().getTimezoneOffset(),
    screen: {
      width: win.screen.width,
      height: win.screen.height,
      availWidth: win.screen.availWidth,
      availHeight: win.screen.availHeight,
      colorDepth: win.screen.colorDepth,
      pixelDepth: win.screen.pixelDepth,
      devicePixelRatio: win.devicePixelRatio,
    },
    webgl: { vendor, renderer },
    
    
    fonts: [],
  };
}


export function getActiveProfile(): IdentityProfile {
  const m = getMode();
  const ua = getUserAgentOverride();
  if (!active || activeMode !== m || activeUa !== ua) {
    activeMode = m;
    activeUa = ua;
    const base =
      m === "mirror"
        ? captureRealProfile()
        : PROFILE_POOL[Math.floor(Math.random() * PROFILE_POOL.length)];
    active = ua ? withUserAgent(base, ua) : base;
  }
  return active;
}


export function setActiveProfile(p: IdentityProfile): void {
  active = p;
  activeMode = getMode();
  activeUa = getUserAgentOverride();
}


const UNMASKED_VENDOR_WEBGL = 0x9245;
const UNMASKED_RENDERER_WEBGL = 0x9246;




const MEMBRANE_KEY = "riptide_membrane";

// Membrane is on by default now — Riptide's virtualization is the standard
// Scramjet identity layer. Only an explicit "0" turns it off; missing key
// (fresh user) reads as enabled.
export function isMembraneEnabled(): boolean {
  try {
    return localStorage.getItem(MEMBRANE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setMembraneEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(MEMBRANE_KEY);
    else localStorage.setItem(MEMBRANE_KEY, "0");
  } catch {

  }
}


export function applyIdentity(win: Window, p: IdentityProfile): void {
  const nav = win.navigator;

  
  installNativeToString(win);

  
  
  
  const navTarget = isMembraneEnabled() ? Object.getPrototypeOf(nav) : nav;
  for (const [key, getter] of Object.entries(navigatorRoot(p)))
    define(navTarget, key, getter);
  
  
  
  

  
  try {
    const uaData = {
      brands: p.uaBrands.map((b) => ({ ...b })),
      mobile: p.mobile ?? false,
      platform: p.uaPlatform,
      getHighEntropyValues: async () => ({
        brands: p.uaBrands.map((b) => ({ ...b })),
        mobile: false,
        platform: p.uaPlatform,
        platformVersion: "10.0.0",
        architecture: "x86",
        bitness: "64",
        uaFullVersion: p.uaFullVersion,
        fullVersionList: p.uaBrands.map((b) => ({
          brand: b.brand,
          version: p.uaFullVersion,
        })),
      }),
      toJSON: () => ({
        brands: p.uaBrands,
        mobile: false,
        platform: p.uaPlatform,
      }),
    };
    define(navTarget, "userAgentData", () => uaData);
  } catch {
    
  }

  
  
  const scrTarget = isMembraneEnabled()
    ? Object.getPrototypeOf(win.screen)
    : win.screen;
  for (const [key, getter] of Object.entries(screenRoot(p)))
    define(scrTarget, key, getter);
  define(win, "devicePixelRatio", () => p.screen.devicePixelRatio);

  
  
  const w = win as unknown as { Date: typeof Date; Intl: typeof Intl };
  try {
    w.Date.prototype.getTimezoneOffset = asNative(function () {
      return p.timezoneOffsetMin;
    }, "function getTimezoneOffset() { [native code] }");
  } catch {
    
  }
  try {
    
    
    const proto = w.Intl.DateTimeFormat.prototype;
    const origResolved = proto.resolvedOptions;
    proto.resolvedOptions = asNative(function (this: Intl.DateTimeFormat) {
      const r = origResolved.call(this);
      r.timeZone = p.timezone;
      return r;
    }, "function resolvedOptions() { [native code] }");
  } catch {
    
  }

  
  for (const ctor of [
    (win as unknown as { WebGLRenderingContext?: { prototype: WebGLRenderingContext } })
      .WebGLRenderingContext,
    (win as unknown as { WebGL2RenderingContext?: { prototype: WebGL2RenderingContext } })
      .WebGL2RenderingContext,
  ]) {
    if (!ctor) continue;
    try {
      const proto = ctor.prototype as { getParameter: (n: number) => unknown };
      const orig = proto.getParameter;
      proto.getParameter = asNative(function (this: unknown, param: number) {
        if (param === UNMASKED_VENDOR_WEBGL) return p.webgl.vendor;
        if (param === UNMASKED_RENDERER_WEBGL) return p.webgl.renderer;
        return orig.call(this, param);
      }, "function getParameter() { [native code] }");
    } catch {
      
    }
  }

  
  
  
  
  // A mirrored profile carries no font list (we never enumerate the real one),
  // and spoofing against an empty list would answer "no" for every font —
  // itself a giveaway. Only spoof when we have a list to spoof with.
  if (p.fonts.length) installFontSpoof(win, p.fonts);
}

export interface IdentityFieldReport {
  field: string;
  expected: unknown;
  actual: unknown;
  ok: boolean;
}


export function probeIdentity(
  win: Window,
  p: IdentityProfile,
): IdentityFieldReport[] {
  const out: IdentityFieldReport[] = [];
  const eq = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const row = (field: string, expected: unknown, read: () => unknown) => {
    let actual: unknown;
    try {
      actual = read();
    } catch (e) {
      actual = `<<threw: ${e instanceof Error ? e.message : "?"}>>`;
    }
    out.push({ field, expected, actual, ok: eq(expected, actual) });
  };

  const nav = win.navigator;
  row("navigator.userAgent", p.ua, () => nav.userAgent);
  row("navigator.platform", p.platform, () => nav.platform);
  row("navigator.vendor", p.vendor, () => nav.vendor);
  row("navigator.language", p.language, () => nav.language);
  row("navigator.languages", p.languages, () => [...nav.languages]);
  row("navigator.hardwareConcurrency", p.hardwareConcurrency, () => nav.hardwareConcurrency);
  row("navigator.deviceMemory", p.deviceMemory, () =>
    (nav as Navigator & { deviceMemory?: number }).deviceMemory);
  row("navigator.webdriver", false, () => nav.webdriver);
  
  
  row("'webdriver' in navigator", true, () => "webdriver" in nav);
  row("screen.width", p.screen.width, () => win.screen.width);
  row("screen.height", p.screen.height, () => win.screen.height);
  row("devicePixelRatio", p.screen.devicePixelRatio, () => win.devicePixelRatio);
  row("Intl timeZone", p.timezone, () =>
    new (win as unknown as { Intl: typeof Intl }).Intl.DateTimeFormat().resolvedOptions().timeZone);
  row("getTimezoneOffset", p.timezoneOffsetMin, () =>
    new (win as unknown as { Date: typeof Date }).Date().getTimezoneOffset());
  row("webgl.renderer", p.webgl.renderer, () => {
    const c = win.document.createElement("canvas");
    const gl = (c.getContext("webgl") ||
      c.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    return gl?.getParameter(UNMASKED_RENDERER_WEBGL);
  });

  
  
  
  row("userAgent getter looks native", true, () => {
    const d =
      Object.getOwnPropertyDescriptor(nav, "userAgent") ??
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(nav), "userAgent");
    const frameToString = (win as unknown as { Function: FunctionConstructor })
      .Function.prototype.toString;
    const s = d?.get ? frameToString.call(d.get) : "";
    return s.includes("[native code]");
  });

  
  
  
  row("UA survives prototype-getter bypass", p.ua, () => {
    const d = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(nav),
      "userAgent",
    );
    return d?.get ? d.get.call(nav) : "<<no prototype getter>>";
  });

  return out;
}
