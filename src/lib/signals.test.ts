import { expect, test } from "bun:test";
import { base64url, packDevicePayload } from "./fingerprint";
import { classOf, collectSignals, hash8, hashComponents, tamperBits, type Nav, type Win } from "./signals";

const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const BRANDS = [{ brand: "Google Chrome" }, { brand: "Chromium" }, { brand: "Not=A?Brand" }];

// Values on the prototype behind getters, as a real Navigator has them. A bound
// function prints as "[native code]", which is what a browser getter prints.
function fakeNav(values: Nav, own: Record<string, unknown> = {}): Nav {
  const proto = {};
  for (const [k, v] of Object.entries({ webdriver: false, languages: ["en-US"], plugins: [], ...values }))
    Object.defineProperty(proto, k, { get: (() => v).bind(null), configurable: true });
  const nav = Object.create(proto);
  for (const [k, v] of Object.entries(own)) Object.defineProperty(nav, k, { value: v });
  return nav as Nav;
}

const desktop = (extra: Partial<Win> = {}): Win => ({
  chrome: {},
  outerWidth: 1280,
  outerHeight: 800,
  innerWidth: 1280,
  matchMedia: () => ({ matches: true }),
  ...extra,
});

const windows = () =>
  fakeNav({
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`,
    platform: "Win32",
    userAgentData: { brands: BRANDS, mobile: false, platform: "Windows" },
  });
const WIN_GPU = "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)";

test("component hashes ignore duration and key order", () => {
  const a = hashComponents({ math: { value: { acos: 1, tan: 2 }, duration: 3 }, fonts: { value: ["Arial"], duration: 40 } });
  const b = hashComponents({ fonts: { value: ["Arial"], duration: 1 }, math: { value: { tan: 2, acos: 1 }, duration: 900 } });
  expect(a).toEqual(b);
  expect(a.B.math).toMatch(/^[0-9a-f]{8}$/);
  expect(a.hm).toMatch(/^[0-9a-f]{16}$/);
  expect(hash8({ x: 1, y: [1, 2] })).toBe(hash8({ y: [1, 2], x: 1 }));
  expect(hash8("a")).not.toBe(hash8("b"));
});

test("components split into machine, browser and profile, with the canvas in three and constants dropped", () => {
  const out = hashComponents({
    fonts: { value: ["Arial"] },
    webGlBasics: { value: { rendererUnmasked: "x" } },
    canvas: { value: { winding: true, geometry: "data:g", text: "data:t" } },
    vendor: { value: "Google Inc." },
    userAgentData: { value: { brands: ["Chromium"] } },
    languages: { value: [["en-US"]] },
    timezone: { value: "Europe/London" },
    localStorage: { value: true },
    applePay: { value: -1 },
    somethingNew: { value: 1 },
  });
  expect(Object.keys(out.M).sort()).toEqual(["canvasGeometry", "canvasText", "canvasWinding", "fonts", "webGlBasics"]);
  expect(Object.keys(out.B).sort()).toEqual(["somethingNew", "userAgentData", "vendor"]);
  expect(Object.keys(out.U).sort()).toEqual(["languages", "timezone"]);
  expect(classOf("voices")).toBe("M");
  expect(classOf("kb")).toBe("U");
  expect(classOf("uach")).toBe("B");
  // A profile setting moves only the profile aggregate.
  const moved = hashComponents({
    fonts: { value: ["Arial"] },
    vendor: { value: "Google Inc." },
    languages: { value: [["de-DE"]] },
  });
  const base = hashComponents({ fonts: { value: ["Arial"] }, vendor: { value: "Google Inc." }, languages: { value: [["en-US"]] } });
  expect(moved.hm).toBe(base.hm);
  expect(moved.hb).toBe(base.hb);
  expect(moved.hp).not.toBe(base.hp);
});

test("components that errored are named in e and left out of the hashes", () => {
  const out = hashComponents({ audio: { error: new Error("blocked"), duration: 2 }, fonts: { value: [] } });
  expect(out.e).toEqual(["audio"]);
  expect(out.M.audio).toBeUndefined();
  expect(hashComponents(undefined)).toMatchObject({ e: [], hm: "", hb: "", hp: "" });
});

test("a clean Chrome on Windows, Mac and ChromeOS sets no tamper bit", () => {
  expect(tamperBits(windows(), desktop(), WIN_GPU)).toBe(0);
  const mac = fakeNav({
    userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}`,
    platform: "MacIntel",
    userAgentData: { brands: BRANDS, mobile: false, platform: "macOS" },
  });
  expect(tamperBits(mac, desktop(), "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)")).toBe(0);
  for (const platform of ["Linux x86_64", "Linux aarch64", "Linux armv7l"]) {
    const cros = fakeNav({
      userAgent: `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${CHROME}`,
      platform,
      userAgentData: { brands: BRANDS, mobile: false, platform: "Chrome OS" },
    });
    expect(tamperBits(cros, desktop(), "ANGLE (Intel, Mesa Intel(R) UHD Graphics 600 (GLK 2), OpenGL ES 3.2)")).toBe(0);
  }
});

test("phones and in-app browsers set no tamper bit either", () => {
  const android = fakeNav({
    userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36`,
    platform: "Linux armv81",
    userAgentData: { brands: BRANDS, mobile: true, platform: "Android" },
  });
  const coarse = { matchMedia: () => ({ matches: false }) };
  expect(tamperBits(android, desktop(coarse), "Adreno (TM) 640")).toBe(0);
  // Android WebView: no window.chrome, no outer window.
  const webview = fakeNav({
    userAgent: `Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/141.0.0.0 Mobile Safari/537.36`,
    platform: "Linux aarch64",
    userAgentData: { brands: [{ brand: "Android WebView" }, { brand: "Chromium" }], mobile: true, platform: "Android" },
  });
  expect(tamperBits(webview, { ...coarse, outerWidth: 0, outerHeight: 0 }, "Mali-G710")).toBe(0);
  const iphone = fakeNav({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
  });
  expect(tamperBits(iphone, { ...coarse, outerWidth: 0, outerHeight: 0 }, "Apple GPU")).toBe(0);
});

test("each tamper probe sets its own bit", () => {
  // b0: a Windows user agent on a Mac
  const spoofed = fakeNav({
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`,
    platform: "MacIntel",
    userAgentData: { brands: BRANDS, mobile: false, platform: "macOS" },
  });
  expect(tamperBits(spoofed, desktop(), "") & 1).toBe(1);
  // b1: Chrome's user agent without Chrome's window.chrome
  expect(tamperBits(windows(), desktop({ chrome: undefined }), WIN_GPU)).toBe(2);
  // b2: a getter replaced with a plain function, or an own property on navigator
  const patched = windows();
  Object.defineProperty(Object.getPrototypeOf(patched), "hardwareConcurrency", { get: () => 4 });
  expect(tamperBits(patched, desktop(), WIN_GPU)).toBe(4);
  const shadowed = fakeNav(
    { userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`, platform: "Win32", userAgentData: { brands: BRANDS, platform: "Windows" } },
    { platform: "Win32" },
  );
  expect(tamperBits(shadowed, desktop(), WIN_GPU)).toBe(4);
  // b3: webdriver
  const driven = fakeNav({
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME}`,
    platform: "Win32",
    webdriver: true,
    userAgentData: { brands: BRANDS, platform: "Windows" },
  });
  expect(tamperBits(driven, desktop(), WIN_GPU)).toBe(8);
  expect(tamperBits(windows(), desktop({ outerWidth: 0, outerHeight: 0 }), WIN_GPU)).toBe(8);
  // A view that is not on screen at all has no inner size either: not a bot.
  expect(tamperBits(windows(), desktop({ outerWidth: 0, outerHeight: 0, innerWidth: 0 }), WIN_GPU)).toBe(0);
  // b4: a software renderer, or Direct3D under a Mac user agent
  expect(tamperBits(windows(), desktop(), "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)")).toBe(16);
  // b6: a phone's user agent with a mouse that hovers (desktop device emulation)
  const emulated = fakeNav({
    userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36`,
    platform: "Linux armv81",
    userAgentData: { brands: BRANDS, mobile: true, platform: "Android" },
  });
  expect(tamperBits(emulated, desktop(), "Adreno (TM) 640")).toBe(64);
});

test("collection never rejects, even with nothing to collect from", async () => {
  const out = await collectSignals(Promise.reject(new Error("blocked")));
  expect(out.e).toContain("gpu");
  expect(typeof out.x).toBe("number");
  expect(out.tm).toBeGreaterThanOrEqual(0);
  const withComponents = await collectSignals(Promise.resolve({ visitorId: "v", components: { fonts: { value: ["Arial"] } } }));
  expect(withComponents.cm.fonts).toBe(hash8(["Arial"]));
  expect(withComponents.hm).toMatch(/^[0-9a-f]{16}$/);
});

const decode = (token: string) => {
  const bin = atob(token.replace(/-/g, "+").replace(/_/g, "/"));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
};

const base = {
  v: 2 as const,
  did: `0192a6c0-0000-7000-8000-000000000001.${"s".repeat(43)}`,
  lg: "a".repeat(64),
  hw: "0123456789abcdef0123456789abcdef",
  s: 15,
  ua: "u".repeat(300),
  ctx: { gpu: "g".repeat(80), tz: "Europe/London", scr: "1920x1080", fr: 0 as const, locale: "en-GB", net: "wifi/4g", ao: "https://example.com", lk: 6 },
  hm: "0".repeat(16),
  hb: "1".repeat(16),
  hp: "2".repeat(16),
  x: 0,
  e: [] as string[],
  f: { t0: 1200, t1: 5400, kd: 20, pc: 0, fc: 3, pm: 50, it: 1 as const },
  tm: 140,
};

test("base64url round-trips UTF-8 JSON with no padding or unsafe characters", () => {
  const value = { tz: "Amérique/São_Paulo", n: "�?>", list: [1, 2] };
  const token = base64url(JSON.stringify(value));
  expect(token).toMatch(/^[\w-]+$/);
  expect(decode(token)).toEqual(value);
});

test("the payload stays under 3 KB with 64 components, dropping profile then browser hashes first", () => {
  const cls = { cm: {} as Record<string, string>, cb: {} as Record<string, string>, cu: {} as Record<string, string> };
  const classes = ["cm", "cb", "cu"] as const;
  for (let i = 0; i < 64; i++) cls[classes[i % 3]][`componentNumber${i}`] = hash8(i);
  const token = packDevicePayload(base, cls);
  expect(token.length).toBeLessThanOrEqual(3072);
  const out = decode(token);
  expect(out.did).toBe(base.did);
  expect(out.f).toEqual(base.f);
  expect(Object.keys(out.c).some((k) => k in cls.cu)).toBe(false);
  expect(Object.keys(out.c).some((k) => k in cls.cm)).toBe(true);

  // Small enough as it is: nothing dropped.
  const small = decode(packDevicePayload(base, { cm: { fonts: "aaaaaaaa" }, cb: { vendor: "bbbbbbbb" }, cu: { languages: "cccccccc" } }));
  expect(small.c).toEqual({ fonts: "aaaaaaaa", vendor: "bbbbbbbb", languages: "cccccccc" });
  expect(small.ctx).toEqual(base.ctx);

  // Far too much: every hash and the extra context go, the ids stay.
  const huge = { cm: {} as Record<string, string>, cb: {}, cu: {} };
  for (let i = 0; i < 400; i++) huge.cm[`machineComponentNumber${i}`] = hash8(i);
  const last = packDevicePayload(base, huge);
  expect(last.length).toBeLessThanOrEqual(3072);
  expect(decode(last)).toMatchObject({ c: {}, ctx: { gpu: base.ctx.gpu, tz: base.ctx.tz, scr: base.ctx.scr, fr: 0 }, did: base.did, hm: base.hm });
});
