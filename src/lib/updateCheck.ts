import { BUILD_ID } from "./version";
import { confirmDialog } from "./dialog";
import { canAutoReload, updateAction } from "./updateAction";
import { NAME } from "./brand";
import { onSettingsChange, readSettings } from "./settings";
import { subscribeNotify, type NotifyLink } from "./notifyBus";
import { getSessionToken } from "./session";
import { allowLeave } from "./shellNavigate";

/**
 * A static copy of the app (a fork of the mirror repo, a file on someone's own
 * host, an old cached tab) never learns that the official build moved on. The
 * mirror publishes version.json next to index.svg; this asks for it and, when
 * the id differs from the one this bundle was built with, offers the way out.
 *
 * Only builds made with VITE_UPDATE_BASE set check at all (the main mirror
 * build, see build-svg.ts): the S3 build has its own loader and a different
 * artifact, so it would always look out of date.
 */
const BASE = import.meta.env.VITE_UPDATE_BASE as string | undefined;

// Once per tab: the answer is the same until the next deploy, and a reload
// that is still served the old cached index.svg would otherwise ask again
// immediately.
const ASKED_KEY = "cherri_update_asked";
// Loop guard so an auto-reload or forced reload can never spin if a stale CDN
// or cache serves the same document back.
const RELOAD_GUARD_KEY = "cherri_upd_reload";
const HIDDEN_RELOAD_MS = 60_000;
const RELEASE_SPREAD_MS = 30_000;
const FORCE_SPREAD_MS = 5_000;

function safeReload(): void {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY));
    if (!canAutoReload(last)) return;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch {
    // no storage: still reload when the user explicitly clicked Reload
  }
  allowLeave();
  location.reload();
}

const askReload = () =>
  confirmDialog({ title: "Update available", message: `A newer version of ${NAME} is out. Reload to get it?`, confirmText: "Reload", cancelText: "Later" });

let forceShown = false;
async function promptForcedReload(reason?: string): Promise<void> {
  if (forceShown) return;
  forceShown = true;
  const note = reason ? ` ${reason}` : "";
  await confirmDialog({
    title: "Update required",
    message: `A required update for ${NAME} is ready.${note} Reload now to continue.`,
    confirmText: "Reload now",
    cancelText: null,
    locked: true,
  });
  safeReload();
}

let hiddenReloadArmed = false;
let hiddenTimer: number | null = null;

/** Reloads silently once the user leaves the tab in the background for a minute
 * after an update is ready, so tabs that clicked "Later" still rotate cleanly
 * without interrupting active browsing or games. */
function armHiddenReload(): void {
  if (hiddenReloadArmed || typeof document === "undefined") return;
  hiddenReloadArmed = true;
  const sync = () => {
    if (document.visibilityState === "hidden") {
      hiddenTimer ??= window.setTimeout(() => {
        hiddenTimer = null;
        if (document.visibilityState === "hidden") safeReload();
      }, HIDDEN_RELOAD_MS);
    } else if (hiddenTimer !== null) {
      window.clearTimeout(hiddenTimer);
      hiddenTimer = null;
    }
  };
  document.addEventListener("visibilitychange", sync);
  sync();
}

type ReleaseFrame = { type?: string; force?: boolean; reason?: string };

function subscribeRelease(onRelease: (frame: ReleaseFrame) => void): void {
  let link: NotifyLink | null = null;
  const listen = () => {
    link?.close();
    link = null;
    const token = getSessionToken();
    if (!token) return;
    link = subscribeNotify(token, {
      onFrame: (raw) => {
        const frame = raw as ReleaseFrame | null;
        if (frame?.type !== "release") return;
        onRelease(frame);
      },
    });
  };
  listen();
  window.addEventListener("cherri:session", listen);
}

/**
 * A loader mirror (BUILD.md, "Loader"): the page is served by the loader
 * worker, which finds new builds by itself and says so. A reload is all it
 * takes, because the worker answers the next navigation with the new build.
 * The worker is also told the wisp address from Settings, so it can fetch an
 * update through a server the user knows works when the built-in ones do not.
 */
function startLoaderLink(): void {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  let updateReady = false;
  let pendingForce: { reason?: string } | null = null;

  sw.addEventListener("message", async (e) => {
    if ((e.data as { ld?: string } | null)?.ld !== "update") return;
    updateReady = true;
    armHiddenReload();
    if (pendingForce) {
      await promptForcedReload(pendingForce.reason);
      return;
    }
    if (sessionStorage.getItem(ASKED_KEY)) return;
    sessionStorage.setItem(ASKED_KEY, "1");
    if (await askReload()) safeReload();
  });
  let told = "";
  const tell = () => {
    const wisp = readSettings().wisp;
    if (!wisp || wisp === told || !sw.controller) return;
    told = wisp;
    sw.controller.postMessage({ ld: "wisp", url: wisp });
  };
  tell();
  onSettingsChange(tell);

  // The server announces a publish over chat's socket the moment it has the
  // manifest (server/routes/release.ts), so an open tab need not wait for its
  // next visit to hear of it. Spread out: every signed-in tab gets the frame
  // at once, and each check is a round of manifest requests.
  subscribeRelease((frame) => {
    if (frame.force) {
      pendingForce = { reason: typeof frame.reason === "string" ? frame.reason : undefined };
      if (updateReady) {
        void promptForcedReload(pendingForce.reason);
        return;
      }
      window.setTimeout(() => sw.controller?.postMessage({ ld: "check" }), Math.random() * FORCE_SPREAD_MS);
      return;
    }
    window.setTimeout(() => sw.controller?.postMessage({ ld: "check" }), Math.random() * RELEASE_SPREAD_MS);
  });
}

export function startUpdateCheck(): void {
  if (import.meta.env.VITE_LOADER) return startLoaderLink();
  // On main sites (cherrion.top, fern.best, BYOD), honor owner-triggered
  // force-reload broadcasts without nagging on mirror-only publishes.
  subscribeRelease((frame) => {
    if (!frame.force) return;
    armHiddenReload();
    void promptForcedReload(typeof frame.reason === "string" ? frame.reason : undefined);
  });
  if (!BASE) return;
  // Let the app and DialogHost mount first; a dialog with no host falls back to
  // window.confirm.
  window.setTimeout(async () => {
    try {
      if (sessionStorage.getItem(ASKED_KEY)) return;
      const res = await fetch(`${BASE}version.json`, { cache: "no-store" });
      if (!res.ok) return;
      const latest = ((await res.json()) as { id?: unknown }).id;
      const action = updateAction(BUILD_ID, latest, location.href, BASE);
      if (action === "none") return;
      sessionStorage.setItem(ASKED_KEY, "1");
      if (action === "reload") {
        armHiddenReload();
        if (await askReload()) safeReload();
        return;
      }
      if (await confirmDialog({
        title: "This copy is out of date",
        message: `You're on an old or unofficial copy of ${NAME}. The official link is always current. Your save is stored per link, so you may need to sign in again there.`,
        confirmText: "Open official link",
        cancelText: "Stay here",
      })) {
        allowLeave();
        location.href = `${BASE}index.svg${location.hash}`;
      }
    } catch {
      // offline or blocked: nothing to say
    }
  }, 8000);
}
