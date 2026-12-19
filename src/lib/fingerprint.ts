import { ensureDid, readDidSync, whenIdle, within } from "./deviceId";
import type { FormSnapshot } from "./formTrace";
import type { Collected, Ctx, FpResult } from "./signals";

export interface DeviceIds {
  /** What the server keys devices and device bans on. */
  fingerprint: string;
  /** The unsalted library id, so the server can carry a ban placed on it. */
  hardware: string;
}

let cached: DeviceIds | null = null;
let inflight: Promise<DeviceIds> | null = null;

// A random id minted once per browser profile. The library's visitor id is a
// hash of what the browser exposes, and a fleet of identical, identically
// managed school laptops exposes the same thing on every one of them: on prod
// one visitor id sat on 263 accounts across 495 IPs. Its own key rather than
// a setting: a settings reset or import must not hand a device a new identity.
const INSTALL_KEY = "cherri_device";
// Read before this page can mint one: a fingerprint salted with an install id
// made a moment ago is new on every cleared browser, and names nothing.
const hadInstall = (() => {
  try {
    return !!localStorage.getItem(INSTALL_KEY);
  } catch {
    return false;
  }
})();

function installId(): string {
  try {
    const have = localStorage.getItem(INSTALL_KEY);
    if (have) return have;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(INSTALL_KEY, id);
    return id;
  } catch {
    return "";
  }
}

function fallback(): string {
  try {
    const parts = [
      navigator.userAgent,
      navigator.language,
      screen.width,
      screen.height,
      screen.colorDepth,
      new Date().getTimezoneOffset(),
      navigator.hardwareConcurrency,
      (navigator as { deviceMemory?: number }).deviceMemory,
    ].join("|");
    let h = 0x811c9dc5;
    for (let i = 0; i < parts.length; i++) {
      h ^= parts.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `fb_${(h >>> 0).toString(36)}`;
  } catch {
    return "";
  }
}

let fp: Promise<FpResult | null> | null = null;
let fpMs = 0;

// One run per page, shared by the hardware id and the signals: the library's
// collection (canvas, fonts, audio, WebGL) is the slow part on a Chromebook.
function fingerprintOnce(): Promise<FpResult | null> {
  fp ??= (async () => {
    // Imported here, not at the top: a static import puts the library on every
    // chat and login open, but it is only needed when a fingerprint is computed.
    const { default: FingerprintJS } = await import("@fingerprintjs/fingerprintjs");
    const started = performance.now();
    // Monitoring off: it is a request to the library's CDN from every visitor,
    // and school filters log it.
    const agent = await FingerprintJS.load({ monitoring: false });
    const result = (await agent.get()) as FpResult;
    fpMs = performance.now() - started;
    return result;
  })().catch(() => {
    // Blocked by a privacy extension or unsupported browser. Not memoised, so
    // a chunk that failed to load on a bad connection is tried again.
    fp = null;
    return null;
  });
  return fp;
}

async function hardwareId(): Promise<string> {
  const result = await fingerprintOnce();
  // Without the library the coarse fallback still gives moderation something
  // stable per device.
  return result?.visitorId || fallback();
}

/** The hardware id salted with the install id, hashed so staff can tell two
 * devices apart by the prefix they are shown. Without storage, or without
 * WebCrypto (plain http), it degrades to the unsalted id rather than to
 * nothing. */
export async function saltFingerprint(hardware: string, install: string): Promise<string> {
  if (!hardware || !install) return hardware;
  try {
    const bytes = new TextEncoder().encode(`${hardware}:${install}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return hardware;
  }
}

async function compute(): Promise<DeviceIds> {
  const hardware = await hardwareId();
  return { hardware, fingerprint: await saltFingerprint(hardware, installId()) };
}

export function getDeviceIds(): Promise<DeviceIds> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = compute().then((value) => {
      cached = value.fingerprint ? value : null;
      inflight = null;
      return value;
    });
  }
  return inflight;
}

export function getFingerprint(): Promise<string> {
  return getDeviceIds().then((ids) => ids.fingerprint);
}

let signals: Promise<Collected | null> | null = null;

function collected(): Promise<Collected | null> {
  signals ??= import("./signals")
    .then((m) => m.collectSignals(fingerprintOnce()))
    .catch(() => {
      signals = null;
      return null;
    });
  return signals;
}

/** Payload `d`: see the anti-abuse contract. Base64url JSON, at most 3 KB. */
export interface DevicePayloadV2 {
  v: 2;
  did: string;
  lg: string;
  hw: string;
  s: number;
  ua: string;
  ctx: Ctx;
  c: Record<string, string>;
  hm: string;
  hb: string;
  hp: string;
  x: number;
  e: string[];
  f?: FormSnapshot;
  tm: number;
}

const MAX_TOKEN = 3072;
// Kept when the payload is cut down to fit: the context the server compares
// with the network (time zone) and the screen and GPU it links machines on.
const CORE_CTX = new Set(["gpu", "tz", "scr", "fr"]);

export function base64url(text: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Encodes `p` with `c` built from the class maps, dropping what tells the
 * least until it fits: profile hashes, then browser hashes, then the context
 * beyond the core, then every hash (the aggregates stay). */
export function packDevicePayload(p: Omit<DevicePayloadV2, "c">, byClass: { cm: Record<string, string>; cb: Record<string, string>; cu: Record<string, string> }): string {
  const { cm, cb, cu } = byClass;
  const core = Object.fromEntries(Object.entries(p.ctx).filter(([k]) => CORE_CTX.has(k))) as Ctx;
  const steps: Partial<DevicePayloadV2>[] = [
    { c: { ...cm, ...cb, ...cu } },
    { c: { ...cm, ...cb } },
    { c: cm },
    { c: cm, ctx: core },
    { c: {}, ctx: core },
  ];
  let out = "";
  for (const step of steps) {
    out = base64url(JSON.stringify({ ...p, ...step }));
    if (out.length <= MAX_TOKEN) break;
  }
  return out;
}

/** Payload `d` for a device report. Never rejects, and waits at most `waitMs`
 * for anything still being collected, sending what is ready. */
export async function getDeviceToken({ form, waitMs = 1_500 }: { form?: FormSnapshot; waitMs?: number } = {}): Promise<string> {
  try {
    const started = performance.now();
    const ready = <T,>(p: Promise<T>) => within<T | null>(p, waitMs, null).catch(() => null);
    const [dev, ids, sig] = await Promise.all([ready(ensureDid()), ready(getDeviceIds()), ready(collected())]);
    const lg = ids?.fingerprint ?? "";
    return packDevicePayload(
      {
        v: 2,
        did: dev?.did || readDidSync(),
        lg: hadInstall && /^[0-9a-f]{64}$/.test(lg) ? lg : "",
        hw: ids?.hardware ?? "",
        s: dev?.mask ?? 0,
        ua: navigator.userAgent.slice(0, 300),
        ctx: sig?.ctx ?? {},
        hm: sig?.hm ?? "",
        hb: sig?.hb ?? "",
        hp: sig?.hp ?? "",
        x: sig?.x ?? 0,
        // "signals" means the collector had not finished, not that it failed.
        e: (sig ? sig.e : ["signals"]).slice(0, 16).map((n) => n.slice(0, 24)),
        ...(form ? { f: form } : {}),
        // What collecting cost this page: the library's run plus the hashing.
        tm: sig ? Math.round(fpMs + sig.tm) : Math.round(performance.now() - started),
      },
      sig ?? { cm: {}, cb: {}, cu: {} },
    );
  } catch {
    return "";
  }
}

/** Starts the slow parts at idle, so a submit later finds them done. */
export function primeDeviceToken(): void {
  whenIdle(() => {
    void ensureDid();
    void collected();
  });
}

/** The body fields of a device report: the legacy pair, still read by the
 * server until the cutover, and `d`. Never rejects. */
export async function deviceFields(
  form?: FormSnapshot,
  waitMs = 1_500,
): Promise<{ fingerprint: string; hardware: string; d: string }> {
  const [ids, d] = await Promise.all([
    within<DeviceIds | null>(getDeviceIds(), waitMs, null).catch(() => null),
    getDeviceToken({ form, waitMs }),
  ]);
  return { fingerprint: ids?.fingerprint ?? "", hardware: ids?.hardware ?? "", d };
}
