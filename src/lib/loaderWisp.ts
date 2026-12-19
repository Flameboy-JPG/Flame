/**
 * A loader copy (BUILD.md, "Loader") carries a wisp prober: its worker file run
 * as a SharedWorker (build/loader/shared.js). It asks each wisp server in the
 * profile to carry a real request from this device, in order, because a server
 * that works on one network is dropped on the next. This asks it for the
 * servers that work and passes each answer on to the loader worker too, so
 * the copy's own updates go through the same ones.
 *
 * Resolves with the working servers as soon as there is one, or with [] when
 * none works, this is not a loader copy, or the prober is not there in time.
 */

// How long the proxy may wait on it. Past this the pool's own pairing is used.
const WAIT_MS = 8000;

let pending: Promise<string[]> | null = null;

export function workingWisps(): Promise<string[]> {
  pending ??= new Promise((resolve) => {
    const file = window.__SW_FILE__;
    if (typeof SharedWorker !== "function" || !file) return resolve([]);
    let port: MessagePort;
    try {
      // The same name as the loader's page, so both reach the one prober.
      port = new SharedWorker(file, { name: "ld" }).port;
    } catch {
      return resolve([]);
    }
    const timer = window.setTimeout(() => resolve([]), WAIT_MS);
    port.onmessage = (e: MessageEvent) => {
      const d = e.data as { ld?: string; ok?: unknown; done?: boolean } | null;
      if (d?.ld !== "wisps" || !Array.isArray(d.ok)) return;
      const ok = d.ok.filter((u): u is string => typeof u === "string");
      if (ok.length) navigator.serviceWorker?.controller?.postMessage({ ld: "wisps", ok });
      if (ok.length || d.done) {
        window.clearTimeout(timer);
        resolve(ok);
      }
    };
    port.postMessage({ ld: "probe" });
  });
  return pending;
}
