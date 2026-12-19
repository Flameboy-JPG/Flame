import { controllerApiAssetPath, scramjetAssetPath } from "./config";

// The normal build used to carry both runtime scripts as <script> tags in
// index.html, which blocked the parser on every first paint for a feature most
// visits never touch. The proxy chunk's shims read the globals these scripts
// define while the module evaluates (and throw if they are missing), so every
// path that imports that chunk goes through here first. Dev, SVG and S3 builds
// still ship the tags, and the global check makes this a no-op for them.
let pending: Promise<void> | null = null;

function appendScript(src: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    // Injected scripts are async by default; false keeps them in append order
    // (the controller API needs the scramjet runtime to have run first).
    s.async = false;
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      // Coded here and not through faults.ts: this file is on the shell's start path.
      reject(new Error(`[CH-RT01] The proxy's files did not load. (${src.split("/").pop()})`));
    };
    document.head.appendChild(s);
  });
}

export function ensureProxyScripts(): Promise<void> {
  const g = globalThis as { $scramjet?: unknown; $scramjetController?: unknown };
  // Both: a half-loaded pair (one script 404ed) must retry, not look ready.
  if (g.$scramjet && g.$scramjetController) return Promise.resolve();
  if (!pending) {
    // A retry skips whichever script already ran: running one twice redeclares
    // its globals.
    pending = Promise.all([
      g.$scramjet ? null : appendScript(scramjetAssetPath()),
      g.$scramjetController ? null : appendScript(controllerApiAssetPath()),
    ]).then(
      () => undefined,
      (err) => {
        // Cleared so a later attempt (the proxy retry, reopening Settings)
        // loads again rather than replaying this failure forever.
        pending = null;
        throw err;
      },
    );
  }
  return pending;
}
