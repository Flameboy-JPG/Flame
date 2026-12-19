/**
 * Build a URL for a file in public/.
 *
 * A root-absolute "/elements/foo.png" only works when the app is served from
 * the root of its origin. The SVG build is not: it lives at a deep path on a
 * CDN (cdn.jsdelivr.net/gh/<user>/<repo>@<ref>/), so "/elements/foo.png"
 * resolves to the CDN root and 404s for every decoration on the page.
 *
 * Vite's BASE_URL is "/" for the normal build and "./" for the SVG build (the
 * build script sets VITE_BASE), so routing every public asset through this
 * keeps both correct without either knowing where it is deployed.
 */
export function assetUrl(path: string): string {
  const clean = path.replace(/^\/+/, "");
  // Set by build/s3-loader.js once the cdn mirror has proven it serves this
  // exact build. Images only: they cannot execute, so they are safe without an
  // integrity hash, and the decorations are most of what a bucket would
  // otherwise pay to serve. Anything parsed as code or data stays on the page's
  // own origin.
  const cdn = (globalThis as { __cherriAssets?: string }).__cherriAssets;
  if (cdn && CDN_IMAGE.test(clean)) return cdn + clean;
  const base = import.meta.env.BASE_URL || "/";
  return `${base.replace(/\/*$/, "/")}${clean}`;
}

const CDN_IMAGE = /\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/i;

/**
 * assetUrl(), resolved to a fully-qualified URL.
 *
 * Needed whenever the URL is handed to a *different* document than the one it
 * was built in — the about:blank cloak window is the case that matters, since
 * a relative "./favicon.svg" there resolves against about:blank and loads
 * nothing. Inside this document assetUrl() is enough; use this only when
 * crossing a document boundary.
 */
export function absoluteAssetUrl(path: string): string {
  return new URL(assetUrl(path), location.href).href;
}

const HASH_ROUTER = Boolean(import.meta.env.VITE_HASH_ROUTER);

/**
 * Build a URL for one of this app's own routes, for the places that leave
 * React Router behind: iframe `src`, `window.open()`, anything handed to
 * another document.
 *
 * `<Link to>` and `navigate()` do not need this — they go through the router,
 * which already knows whether it is a BrowserRouter or a HashRouter. A raw
 * "/embed?w=..." string does not: on the SVG build the router is a HashRouter
 * living at a deep CDN path, so that string resolves to the CDN root, 404s,
 * and the frame comes up blank.
 */
export function appUrl(path: string): string {
  const route = path.startsWith("/") ? path : `/${path}`;
  if (!HASH_ROUTER) return route;
  return `${location.origin}${location.pathname}#${route}`;
}

/** The query key that hands the shell (`/?w=`) or `/embed` the address to open. */
export const LAUNCH_KEY = "w";
// The key before LAUNCH_KEY: it sat on network scanners' list of redirect-style
// keys. Still read, so links copied or bookmarked before the change open.
const LEGACY_LAUNCH_KEY = "u";

export function launchQuery(target: string): string {
  return `${LAUNCH_KEY}=${encodeURIComponent(target)}`;
}

// `??`, not `||`: null means neither key is there at all, which is the check
// that decides whether the address still needs cleaning.
export function readLaunch(params: URLSearchParams): string | null {
  return params.get(LAUNCH_KEY) ?? params.get(LEGACY_LAUNCH_KEY);
}

/** Shaped for setSearchParams(clearLaunch, ...). */
export function clearLaunch(params: URLSearchParams): URLSearchParams {
  params.delete(LAUNCH_KEY);
  params.delete(LEGACY_LAUNCH_KEY);
  return params;
}

/**
 * The address that opens this app's front page, absolute, for a frame or tab
 * in another document (the about:blank and blob cloaks).
 *
 * Not `location.origin + "/"`: that is the site root, which is only the app on
 * the normal build. On the SVG build the app is one file at a deep path on a
 * CDN, so the root is the CDN's own homepage and the cloak came up showing
 * jsdelivr.net.
 */
export function entryUrlFor(loc: { origin: string; pathname: string }, hashRouter: boolean): string {
  return hashRouter ? `${loc.origin}${loc.pathname}` : `${loc.origin}/`;
}

export function appEntryUrl(): string {
  return entryUrlFor(location, HASH_ROUTER);
}

import { apiOrigin } from "./api-origin";

/**
 * Build a URL for media the BACKEND serves -- user uploads (pfps, banners,
 * chat images), which live on the server's disk and are never part of a build.
 *
 * Distinct from assetUrl(): those files ship with the bundle, these do not.
 * Stored values look like "/uploads/pfps/<id>.webp", which is correct only when
 * the page and the API share an origin. On the SVG build they must be pointed
 * at the API, and because these render as <img src> and CSS url() rather than
 * fetch(), the shim in main.tsx cannot rewrite them -- this has to be explicit.
 *
 * Reads the live apiOrigin() rather than the baked env so URLs follow the pool
 * probe if it moves the backend (see lib/api-origin.ts).
 *
 * Anything already absolute (http(s):, data:, blob:) is returned untouched, so
 * this is safe to wrap around values of unknown provenance.
 */
export function mediaUrl(raw: string | null | undefined): string {
  const url = String(raw ?? "");
  if (!url) return url;
  const base = apiOrigin();
  if (!base) return url;
  if (!url.startsWith("/")) return url;
  // Build-shipped files (favicon, elements/) follow the page, not the API.
  if (url.startsWith("/elements/") || url.startsWith("/favicon")) {
    return assetUrl(url);
  }
  return base + url;
}
