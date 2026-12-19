// The device signature behind payload `d`: FingerprintJS's components hashed
// one by one, a few signals it does not collect, and the tamper bits. Pinned
// to the library's plain chunk in vite.config.ts: it is loaded only where the
// library is, and the obfuscator's string decoder would sit on every property
// read below. It imports only types and deviceId, which the entry has loaded.
import { bootKeyCount, frameKind, within } from "./deviceId";

export type FpComponent = { value?: unknown; error?: unknown; duration?: number };
export type FpResult = { visitorId?: string; components?: Record<string, FpComponent> };
type Rec = Record<string, string>;

export interface Ctx {
  gpu?: string;
  tz?: string;
  locale?: string;
  scr?: string;
  dpr?: number;
  cores?: number;
  mem?: number;
  net?: string;
  fr?: 0 | 1 | 2;
  ao?: string;
  qb?: number;
  ub?: number;
  jh?: number;
  lk?: number;
  plat?: string;
  mob?: 0 | 1;
}

/** Component hashes by class (machine, browser, profile), so the payload cap
 * can drop the least telling first; the aggregates cover FingerprintJS's own
 * components only, because the extras depend on timing. */
export interface Collected {
  ctx: Ctx;
  cm: Rec;
  cb: Rec;
  cu: Rec;
  hm: string;
  hb: string;
  hp: string;
  x: number;
  e: string[];
  tm: number;
}

type UaData = {
  brands?: { brand: string }[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<unknown>;
};
export type Nav = {
  userAgent?: string;
  platform?: string;
  languages?: readonly string[];
  language?: string;
  webdriver?: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  userAgentData?: UaData;
  connection?: { effectiveType?: string; type?: string };
  keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> };
  storage?: { estimate?: () => Promise<{ quota?: number; usage?: number }> };
};
export type Win = {
  chrome?: unknown;
  outerWidth?: number;
  outerHeight?: number;
  innerWidth?: number;
  matchMedia?: (query: string) => { matches: boolean };
  Function?: FunctionConstructor;
};

// Machine: the same for every profile of this browser on this machine, and
// changes only with the hardware, the OS or a driver. Profile: what a person
// sets or installs. Anything else, and anything a later library version adds,
// counts as browser until it is placed here.
const MACHINE = new Set([
  "fonts",
  "fontPreferences",
  "audio",
  "audioBaseLatency",
  "screenFrame",
  "screenResolution",
  "colorDepth",
  "colorGamut",
  "hdr",
  "monochrome",
  "deviceMemory",
  "hardwareConcurrency",
  "architecture",
  "platform",
  "osCpu",
  "touchSupport",
  "webGlBasics",
  "webGlExtensions",
  "canvasWinding",
  "canvasGeometry",
  "canvasText",
  "voices",
]);
const PROFILE = new Set([
  "languages",
  "timezone",
  "dateTimeLocale",
  "domBlockers",
  "invertedColors",
  "forcedColors",
  "contrast",
  "reducedMotion",
  "reducedTransparency",
  "cookiesEnabled",
  "intl",
  "kb",
]);
// The same on every browser that can run the app, so they tell nothing apart.
const CONSTANT = new Set([
  "sessionStorage",
  "localStorage",
  "indexedDB",
  "openDatabase",
  "cpuClass",
  "applePay",
  "privateClickMeasurement",
]);

export const classOf = (name: string): "M" | "B" | "U" => (MACHINE.has(name) ? "M" : PROFILE.has(name) ? "U" : "B");

// Inlined from stableHash.ts rather than imported: that module lives in the
// entry's obfuscated chunk, and this one has to stay plain and standalone.
function canon(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
    .join(",")}}`;
}

export function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export const hash8 = (v: unknown): string => hash64(canon(v)).slice(0, 8);

const aggregate = (rec: Rec, keys: Set<string>): string => {
  const names = Object.keys(rec)
    .filter((k) => keys.has(k))
    .sort();
  return names.length ? hash64(names.map((k) => `${k}:${rec[k]}`).join(",")) : "";
};

/** Splits FingerprintJS's components into per-class hash maps and the three
 * aggregates. Pure: durations and key order do not change the result. */
export function hashComponents(components: Record<string, FpComponent> | undefined) {
  const out: Record<"M" | "B" | "U", Rec> = { M: {}, B: {}, U: {} };
  const e: string[] = [];
  const own = new Set<string>();
  const put = (name: string, value: unknown) => {
    out[classOf(name)][name] = hash8(value);
    own.add(name);
  };
  for (const [name, comp] of Object.entries(components ?? {})) {
    if (CONSTANT.has(name)) continue;
    if (!comp || "error" in comp) {
      e.push(name);
      continue;
    }
    const v = comp.value as { winding?: unknown; geometry?: unknown; text?: unknown } | undefined;
    // One hash for the canvas would change with any of its three drawings;
    // apart, a text drawing that moves with a font install leaves the GPU's two.
    if (name === "canvas" && v && typeof v === "object") {
      put("canvasWinding", v.winding);
      put("canvasGeometry", v.geometry);
      put("canvasText", v.text);
    } else put(name, comp.value);
  }
  return {
    ...out,
    e,
    hm: aggregate(out.M, own),
    hb: aggregate(out.B, own),
    hp: aggregate(out.U, own),
  };
}

export function osFamily(s: string): string {
  if (/CrOS|Chrom(e|ium) ?OS/i.test(s)) return "cros";
  if (/Android/i.test(s)) return "android";
  if (/iPhone|iPad|iPod|iOS/.test(s)) return "ios";
  if (/Win/.test(s)) return "win";
  if (/Mac/.test(s)) return "mac";
  if (/Linux|X11/.test(s)) return "linux";
  return "";
}

// Pairs that are one machine told two ways: a Chromebook's navigator.platform
// is "Linux x86_64" or "Linux aarch64" under a CrOS user agent, Android's is
// "Linux armv8l", Chrome's desktop mode on Android sends a Linux user agent,
// and an iPad in desktop mode says Macintosh with platform "MacIntel".
const SAME_OS = new Set(["android|linux", "cros|linux", "ios|mac"]);
const agree = (a: string, b: string) => !a || !b || a === b || SAME_OS.has(a < b ? `${a}|${b}` : `${b}|${a}`);

// Chromium builds that have no window.chrome without anything being wrong.
const NO_CHROME_OBJECT = /\bwv\b|SamsungBrowser|Electron|HuaweiBrowser|MiuiBrowser|UCBrowser|HeyTapBrowser|FBAN|FBAV|Instagram/;
const PATCHABLE = ["userAgent", "platform", "languages", "hardwareConcurrency", "deviceMemory", "webdriver", "plugins"];

function tzMismatch(): boolean {
  const tz = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!tz || tz === "Etc/Unknown") return false;
  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const parts: Record<string, number> = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(now))
    parts[p.type] = Number(p.value);
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((local - now.getTime()) / 60_000) !== -now.getTimezoneOffset();
}

/** The tamper bits of payload `x`. Each one only adds to a score on the
 * server, and each is written to stay quiet on a real browser: the combinations
 * a real device produces are listed above rather than guessed at. */
export function tamperBits(nav: Nav, win: Win, gpu = ""): number {
  let x = 0;
  const bit = (n: number, test: () => boolean) => {
    try {
      if (test()) x |= 1 << n;
    } catch {
      // a probe that throws proves nothing either way
    }
  };
  const ua = nav.userAgent ?? "";
  const os = osFamily(ua);
  const uad = nav.userAgentData;
  const iosOrWebView = os === "ios" || /\bwv\b/.test(ua);

  bit(0, () => {
    const plat = osFamily(nav.platform ?? "");
    const hinted = osFamily(uad?.platform ?? "");
    return !agree(os, plat) || !agree(os, hinted) || !agree(plat, hinted);
  });
  bit(1, () => {
    const brands = uad?.brands ?? [];
    if (brands.length && !brands.some((b) => /Chromium/.test(b.brand))) return true;
    return /Chrome\/\d/.test(ua) && !NO_CHROME_OBJECT.test(ua) && !win.chrome;
  });
  bit(2, () => {
    const toString = (win.Function ?? Function).prototype.toString;
    const native = (f: unknown) => typeof f === "function" && toString.call(f).includes("[native code]");
    if (!native(toString) || "prototype" in toString) return true;
    const proto = Object.getPrototypeOf(nav) as object | null;
    return PATCHABLE.some((p) => {
      if (Object.prototype.hasOwnProperty.call(nav, p)) return true;
      const d = proto ? Object.getOwnPropertyDescriptor(proto, p) : undefined;
      return !!d && (d.get ? !native(d.get) : "value" in d);
    });
  });
  bit(3, () => {
    if (nav.webdriver === true) return true;
    if (Array.isArray(nav.languages) && nav.languages.length === 0) return true;
    // WebViews (Android's, and WKWebView under every iOS in-app browser) report
    // no outer window at all, and an embedded view that is not on screen
    // reports no inner one either. Headless Chrome has a viewport and no window.
    return !iosOrWebView && win.outerWidth === 0 && win.outerHeight === 0 && (win.innerWidth ?? 0) > 0;
  });
  bit(4, () => {
    if (/SwiftShader|llvmpipe/i.test(gpu)) return true;
    // virgl names the host's GPU: a Linux VM on an Apple Silicon Mac says "Apple".
    if (/\bApple\b/.test(gpu) && !/virgl/i.test(gpu) && os && os !== "mac" && os !== "ios") return true;
    return /Direct3D|D3D1\d/.test(gpu) && !!os && os !== "win";
  });
  bit(5, tzMismatch);
  bit(6, () => {
    const mm = (q: string) => !!win.matchMedia?.(q).matches;
    return /iPhone|iPod|Android.+Mobile/.test(ua) && mm("(pointer: fine)") && mm("(hover: hover)");
  });
  return x;
}

const safe = <T,>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};
const log2 = (n: number | undefined, unit = 1) => (typeof n === "number" && n >= 0 ? Math.round(Math.log2(1 + n / unit)) : undefined);

function glRenderer(fp: FpResult | null): string {
  const basics = fp?.components?.webGlBasics?.value as { rendererUnmasked?: unknown } | undefined;
  if (typeof basics?.rendererUnmasked === "string" && basics.rendererUnmasked) return basics.rendererUnmasked;
  // The library's own WebGL probe failed. createElementNS, because the SVG
  // build runs as an XML document, where createElement("canvas") is not a canvas.
  const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas") as HTMLCanvasElement;
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext("webgl");
  if (!gl) return "";
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const out = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return out;
}

function voices(): Promise<string[]> {
  const synth = globalThis.speechSynthesis;
  if (!synth) return Promise.resolve([]);
  const list = () => synth.getVoices().map((v) => `${v.name}|${v.lang}|${v.localService ? 1 : 0}`).sort();
  const now = list();
  if (now.length) return Promise.resolve(now);
  // Chrome fills the list asynchronously after the first call.
  return new Promise((resolve) => {
    const done = () => {
      synth.removeEventListener("voiceschanged", done);
      resolve(list());
    };
    synth.addEventListener("voiceschanged", done);
    setTimeout(done, 400);
  });
}

function intlSample(): unknown {
  const when = new Date(Date.UTC(2020, 0, 2, 3, 4, 5));
  return [
    Intl.DateTimeFormat().resolvedOptions(),
    Intl.NumberFormat().resolvedOptions(),
    new Intl.NumberFormat().format(1234567.891),
    when.toLocaleString(),
    when.toLocaleDateString(undefined, { dateStyle: "full" }),
  ];
}

const UACH = ["fullVersionList", "formFactors", "wow64", "platformVersion", "architecture", "bitness", "model"];

/** Everything in `d` except the ids, the user agent and the form trace. Never
 * rejects; a signal that fails is named in `e` and left out. */
export async function collectSignals(fp: Promise<FpResult | null>): Promise<Collected> {
  const nav = navigator as unknown as Nav;
  const uad = nav.userAgentData;
  const extraErrors: string[] = [];
  const extra = (name: string, ms: number, get: () => unknown): Promise<[string, unknown]> =>
    within(Promise.resolve().then(get), ms, undefined)
      .catch(() => {
        extraErrors.push(name);
        return undefined;
      })
      .then((v) => [name, v]);

  const [res, estimate, ...extras] = await Promise.all([
    fp.catch(() => null),
    within(Promise.resolve().then(() => nav.storage?.estimate?.()), 500, undefined).catch(() => undefined),
    extra("uach", 500, () => uad?.getHighEntropyValues?.(UACH)),
    extra("voices", 450, voices),
    extra("kb", 300, () => nav.keyboard?.getLayoutMap?.().then((m) => [...m.entries()].sort())),
    extra("intl", 500, intlSample),
  ]);

  // Only the work from here: the waits above are idle time, and the library's
  // own run is timed where it is started.
  const started = performance.now();
  const hashed = hashComponents(res?.components);
  for (const [name, v] of extras) {
    // An empty voice list is a list that has not loaded yet, not a signal.
    if (v === undefined || (Array.isArray(v) && !v.length)) continue;
    hashed[classOf(name)][name] = hash8(v);
  }

  const gpu = safe(() => glRenderer(res)) ?? "";
  if (!gpu) extraErrors.push("gpu");
  const ctx: Ctx = {
    gpu: gpu.slice(0, 80) || undefined,
    tz: safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone)?.slice(0, 64),
    locale: nav.language?.slice(0, 35),
    scr: safe(() => `${screen.width}x${screen.height}`),
    dpr: safe(() => Math.round(devicePixelRatio * 100) / 100),
    cores: nav.hardwareConcurrency,
    mem: nav.deviceMemory,
    net: [nav.connection?.type, nav.connection?.effectiveType].filter(Boolean).join("/").slice(0, 20) || undefined,
    fr: frameKind(),
    ao: safe(() => location.ancestorOrigins?.[0])?.slice(0, 100),
    qb: log2(estimate?.quota, 2 ** 20),
    ub: log2(estimate?.usage, 2 ** 10),
    jh: log2((performance as { memory?: { jsHeapSizeLimit?: number } }).memory?.jsHeapSizeLimit, 2 ** 20),
    lk: log2(bootKeyCount),
    plat: uad?.platform?.slice(0, 32),
    mob: uad ? (uad.mobile ? 1 : 0) : undefined,
  };

  return {
    ctx,
    cm: hashed.M,
    cb: hashed.B,
    cu: hashed.U,
    hm: hashed.hm,
    hb: hashed.hb,
    hp: hashed.hp,
    x: tamperBits(nav, globalThis as unknown as Win, gpu),
    e: [...hashed.e, ...extraErrors],
    tm: Math.round(performance.now() - started),
  };
}
