import { useSyncExternalStore } from "react";

/**
 * Performance mode: the same app with the expensive extras left off. It is for
 * Chromebooks and other weak hardware, where backdrop blurs, springs, canvases
 * and frequent polls are what make a tab feel slow.
 *
 * The `perfMode` setting is "auto" (the default), "on" or "off". Auto turns it
 * on when the device looks weak, by the first of these that holds:
 *   - navigator.deviceMemory <= 4 (GB). Chromium only, and rounded down to a
 *     power of two by the browser, so 4 means "4 GB or a bit more".
 *   - navigator.hardwareConcurrency <= 4 logical cores. The one signal Safari
 *     and Firefox give; it also flags dual-core machines, which is the point.
 *   - the person asked for less data: the Save-Data client hint or the
 *     `prefers-reduced-data` media query. Not a weak device as such, but the
 *     same people want the lighter page.
 *   - a frame-rate probe: a short requestAnimationFrame run once the page is
 *     idle, slow when the median frame takes over 40ms (under 25fps). The
 *     static signals cannot see a throttled CPU, a busy machine or a software
 *     renderer; this can. Its verdict is kept for a week in `cherri_dev_perf`
 *     (a `cherri_dev*` key, so it stays on this device: cloud save and export
 *     skip it) so only a first visit pays for it.
 * Every signal is a reason to turn it on and none is a reason to turn it off,
 * which is why "off" exists.
 *
 * What it changes is applied in four places: the stylesheet below (backdrop
 * blur and ambient CSS animation), glass mode (applyGlass in settings.ts), the
 * reduced-motion answer motion gives (see installMotionShim), and the
 * components that ask `usePerfMode()` / `isPerfMode()` or scale a poll with
 * `pollMs()`.
 */

export type PerfSetting = "auto" | "on" | "off";

export const PERF_SETTINGS: readonly PerfSetting[] = ["auto", "on", "off"];

export const normalizePerfSetting = (v: unknown): PerfSetting =>
  v === "on" || v === "off" ? v : "auto";

/** What the browser says about the device. Anything it does not say is absent. */
export interface DeviceSignals {
  cores?: number;
  memory?: number;
  saveData?: boolean;
  slowFrames?: boolean;
}

export const WEAK_MAX_CORES = 4;
export const WEAK_MAX_MEMORY_GB = 4;
// A frame this slow is under 25fps. The median, not the mean: the first frames
// after a page load are always long, and one long frame must not decide it.
export const SLOW_FRAME_MS = 40;
export const PROBE_MIN_FRAMES = 20;
const PROBE_MAX_FRAMES = 60;
const PROBE_MAX_MS = 3000;
// How long a probe verdict is trusted before the device is looked at again.
const PROBE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PROBE_KEY = "cherri_dev_perf";
/** Polls run this many times as far apart in performance mode. */
export const PERF_POLL_FACTOR = 2;

/** Why the device counts as weak, or null when nothing says so. */
export function weakReason(s: DeviceSignals): string | null {
  const num = (n: number | undefined): n is number => typeof n === "number" && n > 0;
  if (num(s.memory) && s.memory <= WEAK_MAX_MEMORY_GB) return "low memory";
  if (num(s.cores) && s.cores <= WEAK_MAX_CORES) return "few processor cores";
  if (s.saveData) return "data saver is on";
  if (s.slowFrames) return "slow frame rate";
  return null;
}

export function resolvePerfMode(setting: PerfSetting, signals: DeviceSignals): boolean {
  if (setting === "on") return true;
  if (setting === "off") return false;
  return weakReason(signals) !== null;
}

/** Slow when the median of the frame times is over SLOW_FRAME_MS. Too few
 * frames is no verdict, which reads as not slow. */
export function isSlowFrames(deltas: readonly number[]): boolean {
  if (deltas.length < PROBE_MIN_FRAMES) return false;
  const sorted = [...deltas].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] > SLOW_FRAME_MS;
}

/** A poll interval stretched for performance mode. */
export const scalePoll = (ms: number, on: boolean): number => (on ? ms * PERF_POLL_FACTOR : ms);

type Nav = {
  hardwareConcurrency?: number;
  deviceMemory?: number;
  connection?: { saveData?: boolean };
};

function readStaticSignals(): DeviceSignals {
  if (typeof navigator === "undefined") return {};
  const n = navigator as Nav;
  let reducedData = false;
  try {
    reducedData = window.matchMedia?.("(prefers-reduced-data: reduce)").matches === true;
  } catch {
    // An engine that rejects the query does not know the preference.
  }
  return {
    cores: n.hardwareConcurrency,
    memory: n.deviceMemory,
    saveData: n.connection?.saveData === true || reducedData,
  };
}

// --- State ---------------------------------------------------------------

let setting: PerfSetting = "auto";
let signals: DeviceSignals | null = null;
let on = false;
const listeners = new Set<() => void>();

function currentSignals(): DeviceSignals {
  if (!signals) signals = { ...readStaticSignals(), slowFrames: readProbe() };
  return signals;
}

/** Whether performance mode is on right now. Cheap: a variable read. */
export const isPerfMode = (): boolean => on;

/** Why auto turned it on ("low memory"), or null when it is off or was asked for. */
export function perfReason(): string | null {
  return setting === "auto" && on ? weakReason(currentSignals()) : null;
}

export function subscribePerfMode(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** A component that draws differently in performance mode re-renders when it flips. */
export const usePerfMode = (): boolean => useSyncExternalStore(subscribePerfMode, isPerfMode, () => false);

/** `ms` for a poll, stretched in performance mode. Read it when the timer is
 * set; a timer already running keeps its interval until it is set again. */
export const pollMs = (ms: number): number => scalePoll(ms, on);

/** Called by settings.ts with the stored setting, at boot and on every change. */
export function setPerfSetting(next: PerfSetting): void {
  const first = !started;
  setting = next;
  if (first) start();
  recompute();
  if (next === "auto") scheduleProbe();
}

function recompute(): void {
  const now = resolvePerfMode(setting, currentSignals());
  if (now === on) return;
  on = now;
  syncDom();
  fireMotionChange();
  listeners.forEach((fn) => fn());
}

// --- Probe ---------------------------------------------------------------

function readProbe(): boolean {
  try {
    const v = JSON.parse(localStorage.getItem(PROBE_KEY) ?? "null");
    return !!v && v.slow === true && typeof v.at === "number" && Date.now() - v.at < PROBE_TTL_MS;
  } catch {
    return false;
  }
}

function probeIsFresh(): boolean {
  try {
    const v = JSON.parse(localStorage.getItem(PROBE_KEY) ?? "null");
    return !!v && typeof v.at === "number" && Date.now() - v.at < PROBE_TTL_MS;
  } catch {
    return false;
  }
}

let probing = false;

/** Measure the frame rate once the page has settled, unless the static signals
 * already decided or a recent verdict is stored. A hidden tab runs no frames,
 * so a probe that sees one stops and the next load tries again. */
function scheduleProbe(): void {
  if (probing || typeof window === "undefined" || !window.requestAnimationFrame) return;
  if (weakReason({ ...currentSignals(), slowFrames: false }) || probeIsFresh()) return;
  probing = true;
  const run = () => {
    if (document.visibilityState !== "visible") {
      probing = false;
      return;
    }
    const deltas: number[] = [];
    const t0 = performance.now();
    let last = 0;
    const stop = () => {
      document.removeEventListener("visibilitychange", onHide);
      probing = false;
    };
    const onHide = () => {
      if (document.visibilityState !== "visible") {
        cancelAnimationFrame(raf);
        stop();
      }
    };
    let raf = 0;
    const frame = (t: number) => {
      if (last) deltas.push(t - last);
      last = t;
      if (deltas.length < PROBE_MAX_FRAMES && performance.now() - t0 < PROBE_MAX_MS) {
        raf = requestAnimationFrame(frame);
        return;
      }
      stop();
      const slow = isSlowFrames(deltas);
      try {
        localStorage.setItem(PROBE_KEY, JSON.stringify({ slow, at: Date.now() }));
      } catch {
        // No storage: it is measured again next load.
      }
      signals = { ...currentSignals(), slowFrames: slow };
      recompute();
    };
    document.addEventListener("visibilitychange", onHide);
    raf = requestAnimationFrame(frame);
  };
  // Past the load, when the main thread is free of boot work: measured during
  // it, every machine looks slow.
  const idle = () => setTimeout(run, 4000);
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}

// --- Page effects --------------------------------------------------------

// Plain selectors on purpose. The app lives in a closed shadow root and the
// <html> flag below is outside it, so nothing here may be qualified by it; this
// sheet is added to the shadow root itself (attachPerfStyle) and exists only
// while the mode is on.
//
// The floating panels draw `bg-(--bg-base)/80` over a backdrop blur; with the
// blur gone that much see-through is unreadable, so they go solid. A modal
// scrim (bg-black/..) keeps its tint.
const PERF_CSS = [
  "*,*::before,*::after{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}",
  '[class*="backdrop-blur"][class*="bg-(--bg-base)"]{background-color:var(--bg-base)!important}',
  '.shimmer{animation:none!important;background:none!important;-webkit-text-fill-color:currentColor!important}',
  ".animate-ping,.animate-bounce{animation:none!important}",
  // A blurred, drifting copy of the cover behind the full player.
  '[class*="albumDrift"]{display:none!important}',
].join("");

let styleHost: ShadowRoot | HTMLElement | null = null;
let styleEl: HTMLStyleElement | null = null;

/** Where the sheet goes. main.tsx calls it once the app root exists: before
 * that the root is not known, and a sheet put in <head> would not reach the
 * shadow tree. Without a shadow root the sheet is the document's. */
export function attachPerfStyle(container: ShadowRoot | HTMLElement): void {
  styleHost = container instanceof ShadowRoot ? container : document.head;
  syncDom();
}

function syncDom(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  // For anything outside the shadow root, and a hook for a custom property
  // reader: it inherits across the shadow boundary, an attribute does not.
  if (on) {
    root.dataset.perf = "";
    root.style.setProperty("--perf", "1");
  } else {
    delete root.dataset.perf;
    root.style.removeProperty("--perf");
  }
  if (!styleHost) return;
  if (on && !styleEl) {
    styleEl = document.createElement("style");
    styleEl.textContent = PERF_CSS;
    styleHost.append(styleEl);
  } else if (!on && styleEl) {
    styleEl.remove();
    styleEl = null;
  }
}

// --- Reduced motion ------------------------------------------------------

// motion reads the reduced-motion preference once, from
// matchMedia("(prefers-reduced-motion)"), into a module global that
// useReducedMotion, <MotionConfig reducedMotion="user"> and every spring read.
// It exports no way to set it, and the many components that already check it
// (Starfield, snow, the Fern effects) are exactly what performance mode wants
// still. So in this mode the query answers "reduce": the same query, one
// answer. A component that has already mounted keeps what it read; anything
// that mounts afterwards sees the new answer.
const REDUCED_QUERY = /prefers-reduced-motion/;
const motionListeners = new Set<EventListenerOrEventListenerObject>();
let shimmed = false;

function installMotionShim(): void {
  if (shimmed || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  shimmed = true;
  const real = window.matchMedia.bind(window);
  window.matchMedia = (query: string): MediaQueryList => {
    const mql = real(query);
    if (!REDUCED_QUERY.test(query)) return mql;
    return new Proxy(mql, {
      get(target, prop) {
        if (prop === "matches") return on ? !/no-preference/.test(query) : target.matches;
        if (prop === "addEventListener")
          return (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
            if (type === "change") motionListeners.add(fn);
            target.addEventListener(type, fn, opts);
          };
        if (prop === "removeEventListener")
          return (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
            if (type === "change") motionListeners.delete(fn);
            target.removeEventListener(type, fn, opts);
          };
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  };
}

function fireMotionChange(): void {
  if (!motionListeners.size) return;
  const event = new Event("change");
  motionListeners.forEach((fn) => {
    try {
      if (typeof fn === "function") fn(event);
      else fn.handleEvent(event);
    } catch {
      // One listener's failure must not keep the rest from hearing it.
    }
  });
}

let started = false;
function start(): void {
  started = true;
  installMotionShim();
}
