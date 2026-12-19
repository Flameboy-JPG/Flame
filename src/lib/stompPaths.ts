// Where the second engine's files are served from, and under which names. Read
// by the engine (stompEngine.ts) in the browser and by vite.config.ts at build
// time, so the two cannot disagree: this file is pure, no DOM and no imports.
//
// Neutral folder names: the first is the engine's service worker scope, so
// every proxied address starts with it. Fixed, not per build like the other
// engine's prefix, because a worker's scope has to be the same on every visit.

/** The STomp package's dist/, and its service worker's scope. */
export const STOMP_DIR = "/e2/";
/** The epoxy build STomp pins (third_party/stomp-epoxy). */
export const STOMP_EPOXY_DIR = "/e2x/";
/** The page a proxied document that failed to load is answered with. */
export const STOMP_ERROR_PAGE = "err.html";

/**
 * Files served under another name than the package's: flag-guard fails a build
 * on a file named for the word the package gave this one (docs/traffic-filters.md,
 * NAME_RULES). The engine is told the new name through its `assets` option.
 */
export const STOMP_RENAMES: Readonly<Record<string, string>> = { "transportWorker.js": "tw.js" };

/** The `assets` option that goes with STOMP_RENAMES. */
export const STOMP_ASSETS = { transportWorker: "tw.js" } as const;

/** The name a served file has on disk in the package, for a request for `served`. */
export function sourceName(served: string): string {
  for (const [from, to] of Object.entries(STOMP_RENAMES)) if (served === to) return from;
  return served;
}

/** The name a package file is served under. */
export const servedName = (original: string): string => STOMP_RENAMES[original] ?? original;

/** Source maps (30 MB), type declarations and the pin's own record stay out. */
export function shipped(relative: string): boolean {
  const parts = relative.split(/[\\/]/);
  return !relative.endsWith(".map") && !parts.includes("types") && parts[parts.length - 1] !== "source.json";
}
