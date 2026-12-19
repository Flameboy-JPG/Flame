import { FERN_BRAND } from "./brand";

/**
 * One source of truth for the version strings shown in the UI.
 *
 * This used to be a hardcoded "v3.2.2" copy-pasted into the new tab overlay and
 * the Settings sidebar, which is the kind of thing that quietly drifts — bump
 * one, forget the other, and now two parts of the app disagree about what's
 * running.
 *
 * package.json is still "0.0.0", so the release number lives here rather than
 * being read from it. If you start bumping package.json properly, swap this for
 * that value and delete the constant.
 *
 * Fern counts its own releases, from 2.0: it is the second Fern, not Cherri's
 * 3.x under another name. Bump each when that site ships, and add the entry to
 * that site's list in src/pages/Changelog.tsx.
 */
export const APP_VERSION = FERN_BRAND ? "2.0" : "3.15.0";

/** Git short hash, injected by `define` in vite.config.ts. "dev" when built
 * without a git checkout; suffixed "-dirty" when the tree had uncommitted
 * changes at build time. */
export const BUILD_ID = __BUILD_ID__;
export const BUILD_TIME = __BUILD_TIME__;

/**
 * What to show users, e.g. "v3.2.2 · b2fe426". The hash is the part that
 * actually identifies a build — ask for this in bug reports, since "v3.2.2"
 * has covered every deploy for as long as it's been hardcoded.
 */
export const VERSION_LABEL = `v${APP_VERSION} · ${BUILD_ID}`;
