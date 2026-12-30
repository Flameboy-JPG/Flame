import { workingWisps } from "./loaderWisp";
import { decodeWispUrl, wispForBackend } from "./wispUrl";

declare const __API_POOL__: string[];
declare const __API_URL__: string;
declare const __PORTABLE__: boolean;
declare const __WISP_POOL__: string[];

// Guarded like the others below: bun test has no build defines, and the device
// id module that imports this file is loaded by tests on its own.
const POOL: string[] =
  typeof __API_POOL__ !== "undefined" && Array.isArray(__API_POOL__) ? __API_POOL__ : [];
// Same order as POOL, encoded like the single wisp URL; an entry with no wisp
// of its own is an empty string so the two stay aligned.
const WISP_POOL: string[] = (
  typeof __WISP_POOL__ !== "undefined" && Array.isArray(__WISP_POOL__) ? __WISP_POOL__ : []
).map(decodeWispUrl);
const CACHE_KEY = "flame_api_base";

function cachedBase(): string {
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    return cached && POOL.includes(cached) ? cached : "";
  } catch {
    return "";
  }
}

// The base baked at build time (pool[0] for pooled builds). A previous probe's
// localStorage result seeds it so early media URLs don't point at a host the
// probe is about to reject — resolveApiBase() refines it once /api/ping answers.
//
// The cached result comes first. With the baked one first it was never used
// in a pooled build, so someone whose filter blocks pool[0] sent the first
// requests of every visit there (the session check among them, which left the
// shell signed out) until the probe moved them to the mirror it had already
// found last time.
let base: string = cachedBase() || ((typeof __API_URL__ === "string" && __API_URL__) || (typeof location !== "undefined" && location.hostname === "flameboy-jpg.github.io" ? "https://flame-api.sharvesh-vijayanand.workers.dev" : ""));

/** True when this build has any backend override to apply (baked base or pool). */
export function hasApiBase(): boolean {
  return Boolean(base) || POOL.length > 0;
}

async function reachable(candidate: string): Promise<boolean> {
  try {
    const res = await fetch(`${candidate}/api/ping`, {
      cache: "no-store",
      mode: "cors",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return false;
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

// How long the preferred mirror may trail the fastest one and still be kept.
const KEEP_PREFERRED_MS = 500;

/**
 * Probes every candidate at once and resolves with one that answered, or ""
 * when none did. One at a time, each mirror the filter black-holes cost its
 * whole 4 s timeout before the next was even tried.
 *
 * `preferred` (the mirror already in use) wins if it answers at all within
 * KEEP_PREFERRED_MS of the fastest. Uploaded media is addressed by this
 * origin, so letting whichever mirror is a few milliseconds ahead win would
 * change every avatar and image URL from one visit to the next and miss the
 * HTTP cache each time.
 */
export async function firstReachable(candidates: string[], preferred = ""): Promise<string> {
  const probes = candidates.map((c) =>
    reachable(c).then((ok) => (ok ? c : Promise.reject(new Error("unreachable")))),
  );
  const first = await Promise.any(probes).catch(() => "");
  const kept = probes[candidates.indexOf(preferred)];
  if (!first || first === preferred || !kept) return first;
  return Promise.race([
    kept.catch(() => first),
    new Promise<string>((resolve) => setTimeout(() => resolve(first), KEEP_PREFERRED_MS)),
  ]);
}

let probe: Promise<string> | null = null;

/** Picks a pool domain whose /api/ping answers — i.e. one the filter hasn't blocked. */
export function resolveApiBase(): Promise<string> {
  const portable = typeof __PORTABLE__ === "boolean" ? __PORTABLE__ : false;
  if (!portable || POOL.length === 0) return Promise.resolve(base);

  probe ??= (async () => {
    const candidate = await firstReachable(POOL, cachedBase() || base);
    if (!candidate) return base;
    base = candidate;
    try {
      localStorage.setItem(CACHE_KEY, candidate);
    } catch {
      /* private mode / storage disabled — probe just won't be cached */
    }
    return candidate;
  })();

  return probe;
}

// Wisps reported working by the loader SharedWorker (girlspreples.org/wi/, etc.)
// so wispAuth knows they are ours and attaches an Ahki ticket to them.
const probedWisps = new Set<string>();

/** The wisp URL for the proxy: the Settings value, moved to the pool entry the
 * probe chose when it is one of the pool's own. Waits for the probe, because a
 * web tab can be opened before it has answered. */
export async function wispFor(setting: string): Promise<string> {
  const paired = wispForBackend(setting, await resolveApiBase(), POOL, WISP_POOL);
  // On a loader copy the prober has tried the servers from this device; its
  // first working one beats the pairing's guess. An address typed in Settings
  // is still the user's choice and is kept.
  if (!import.meta.env.VITE_LOADER || (setting && !WISP_POOL.includes(setting))) return paired;
  const ok = await workingWisps();
  for (const u of ok) probedWisps.add(u);
  return ok[0] || paired;
}

/** True when `url` is one of our managed wisp endpoints (same-origin /socket/,
 * a baked pool wisp, or a loader-probed wisp), and therefore safe to receive
 * an Ahki Wisp ticket. Custom third-party URLs typed in Settings return false. */
export function isManagedWispUrl(url: string): boolean {
  if (!url) return false;
  if (WISP_POOL.includes(url) || probedWisps.has(url)) return true;
  try {
    const u = new URL(url);
    if (typeof location !== "undefined" && u.host === location.host && /^\/socket(?:\/|$)/.test(u.pathname)) {
      return true;
    }
    return WISP_POOL.some((p) => {
      try {
        return new URL(p).host === u.host;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** The current API origin. Live: changes when the pool probe picks a backend. */
export function apiOrigin(): string {
  return base;
}
