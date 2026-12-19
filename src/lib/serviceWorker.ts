/**
 * Wait until this page is actually *controlled* by the service worker.
 *
 * Every proxy entry point used to do:
 *
 *     const registration = await navigator.serviceWorker.ready;
 *     const sw = navigator.serviceWorker.controller ?? registration.active!;
 *
 * `ready` only guarantees the registration has an **active** worker — it says
 * nothing about whether *this document* is being intercepted by it. On a first
 * visit, and on any load where the worker updates, `controller` is null at that
 * moment, so the `?? registration.active` fallback quietly handed back a worker
 * that wasn't intercepting anything. Scramjet then built its frame, the iframe
 * requested `/~/sj/<url>`, nothing intercepted it, and the request went to the
 * real network — where Fastify has no such route and answers 404. Reloading
 * "fixed" it because by the second load the worker was already in control.
 *
 * sw.js does call clients.claim() on activate, but that is asynchronous and
 * races `ready`; claim is what eventually resolves the wait below rather than
 * something that makes the wait unnecessary.
 */

/** How long to wait for control before giving up and using whatever we have.
 *
 * Was 10s, which observation showed is too short: the worker script competes
 * with a multi-megabyte app bundle for the main thread and has been seen not
 * even starting to evaluate until ~10s in, so the fallback fired moments before
 * the worker would have taken control — the worst possible outcome, since the
 * fallback is the path that 404s.
 *
 * Waiting longer costs nothing now that the shell renders without waiting for
 * this (see the init effect in App.tsx): the only thing gated on it is the
 * proxied frame, which cannot work before the worker is in control anyway. */
const CONTROL_TIMEOUT_MS = 45_000;

declare global {
  interface Window {
    /** Set in index.html. Resolves to the registration, or null if it failed. */
    __swRegistration?: Promise<ServiceWorkerRegistration | null>;
    /** Set in index.html, rewritten by postbuild to this build's worker file. */
    __SW_FILE__?: string;
  }
}

export interface ControlledWorker {
  worker: ServiceWorker;
  registration: ServiceWorkerRegistration;
}

/**
 * Both halves together, because callers need `registration.scope` to build the
 * proxy prefix. Returning it here is what keeps them from reaching for
 * `navigator.serviceWorker.ready` themselves — awaiting that directly hangs
 * forever when registration failed, which defeats the check below.
 */
export async function controlledServiceWorker(): Promise<ControlledWorker> {
  if (!("serviceWorker" in navigator))
    throw new Error("This browser has no service worker support.");

  // Checked before touching `ready`, which stays pending forever when
  // registration failed rather than rejecting. A blocked or 404ing /sw.js
  // otherwise presents as a page that simply never finishes loading.
  if (window.__swRegistration && (await window.__swRegistration) === null)
    throw new Error(
      "The proxy service worker failed to register. It may have been blocked by a browser extension, or /sw.js may not be reachable. Try a hard reload.",
    );

  const registration = await navigator.serviceWorker.ready;

  // Every deploy renames the worker file, so after pulling a fresh build on a
  // CDN the page can still be controlled by the PREVIOUS build's worker while
  // ours installs. Handing that worker to scramjet boots the proxy against a
  // controller whose paths/ids belong to another bundle — requests come back
  // 404 or worse. Only accept a controller running THIS build's script.
  const expectedFile = expectedSwFile();
  const currentControls = (): ServiceWorker | null => {
    const c = navigator.serviceWorker.controller;
    if (!c) return null;
    if (!expectedFile) return c;
    try {
      const base = new URL(c.scriptURL, location.href).pathname.split("/").pop();
      return base === expectedFile ? c : null;
    } catch {
      return null;
    }
  };

  // Already controlled by the right worker — the common case on every load
  // after the first.
  const immediate = currentControls();
  if (immediate) return { worker: immediate, registration };

  // Not controlled yet (or still controlled by a stale worker): wait for
  // clients.claim() to land. `controllerchange` is the only reliable signal
  // for this; there is no promise form of it.
  const claimed = await new Promise<ServiceWorker | null>((resolve) => {
    let settled = false;
    const finish = (value: ServiceWorker | null) => {
      if (settled) return;
      settled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
      clearTimeout(timer);
      resolve(value);
    };
    const onChange = () => finish(currentControls());
    const timer = setTimeout(() => finish(null), CONTROL_TIMEOUT_MS);
    navigator.serviceWorker.addEventListener("controllerchange", onChange);

    // The worker may have taken control between the check above and the
    // listener being attached, in which case no event is ever fired.
    const again = currentControls();
    if (again) finish(again);
  });

  if (claimed) return { worker: claimed, registration };

  // Timed out. Fall back to the active worker rather than failing outright —
  // it may still work, and a 404 is a better failure than a page that never
  // loads at all. Logged because this is the state that produced the original
  // intermittent 404s.
  console.warn(
    "[sw] page not controlled after %dms; proxying may 404 until reload",
    CONTROL_TIMEOUT_MS,
  );
  const active = registration.active;
  if (!active) throw new Error("Service worker registration has no active worker.");
  return { worker: active, registration };
}

/** Basename of this build's worker script, baked into index.html by postbuild. */
function expectedSwFile(): string | null {
  const f = window.__SW_FILE__;
  if (!f) return null;
  return f.split("/").pop() ?? null;
}
