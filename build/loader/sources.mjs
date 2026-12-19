// The small decisions of the loader worker that need no worker to test:
// which sources are worth trying, which document a navigation means, and what
// to call a file the worker hands back.

/**
 * Wisp addresses are written down reversed and base64'd, in the worker and in
 * the manifest, exactly as the app's bundle keeps its own (src/lib/wispUrl.ts):
 * one search of a public file for "wss://" would otherwise hand over every
 * host. It hides nothing from someone who reads the code.
 */
export const hide = (url) => btoa([...url].reverse().join(""));
const WISP = /^wss?:\/\//;
/**
 * `kind` is what the address must start with; anything else comes back empty.
 * Anything but a pattern there is ignored, so `list.map(show)`, which hands
 * over an index, still means wisp addresses.
 */
export function show(text, kind) {
  try {
    const url = [...atob(text)].reverse().join("");
    return (kind instanceof RegExp ? kind : WISP).test(url) ? url : "";
  } catch {
    return "";
  }
}

/** A base with the commit or branch filled in. */
export const fill = (template, ref) => template.replace("{ref}", ref);

/**
 * The sources that have not failed in the last `ttl` ms, in their order.
 * `down` maps a source to when it last failed. Asking a blocked host again on
 * every file would cost its timeout each time.
 */
export function usable(list, down, now, ttl) {
  return list.filter((source) => !(now - (down[source] ?? -Infinity) < ttl));
}

/** `promise`, or a rejection once `ms` have passed. */
export function timed(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), ms)))]).finally(() =>
    clearTimeout(timer),
  );
}

/**
 * The first source that delivers, tried in order. One at a time would cost a
 * network that drops a host's packets a full timeout per host before the first
 * one that answers; all at once would download a large file many times over.
 * So the next source is started when the one before fails, or has shown no
 * sign of life for `patience` ms.
 *
 * `attempt(source, alive, signal)` resolves with the result. It calls `alive()`
 * once the source has started answering, after which no other is started while
 * it goes on; `signal` aborts when another source has delivered.
 * Rejects when every source has failed.
 */
export function firstOf(sources, attempt, patience) {
  return new Promise((resolve, reject) => {
    const running = new Set();
    let next = 0;
    let answering = 0;
    let done = false;
    let timer;
    const start = () => {
      clearTimeout(timer);
      if (done) return;
      if (next >= sources.length) {
        if (!running.size) reject(new Error("no source left"));
        return;
      }
      const source = sources[next++];
      const ctl = new AbortController();
      let spoke = false;
      running.add(ctl);
      timer = setTimeout(start, patience);
      const alive = () => {
        if (spoke) return;
        spoke = true;
        answering++;
        clearTimeout(timer);
      };
      Promise.resolve()
        .then(() => attempt(source, alive, ctl.signal))
        .then(
          (value) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            running.delete(ctl);
            for (const other of running) other.abort();
            resolve(value);
          },
          () => {
            running.delete(ctl);
            if (spoke) answering--;
            // While another source is delivering, it is left to finish or fail.
            if (!answering) start();
          },
        );
    };
    start();
  });
}

/**
 * Which of the build's documents answers a navigation to `rel`, the path below
 * the worker's scope; null when it is not the entry. A bare directory is the
 * HTML one, as a host would serve it.
 */
export function docFor(rel, docs) {
  if (rel === "") return docs.includes("index.html") ? "index.html" : (docs[0] ?? null);
  return docs.includes(rel) ? rel : null;
}

/** What a wisp stream has to be opened to for a plain-HTTP URL. */
export function httpTarget(url) {
  const u = new URL(url);
  if (u.protocol !== "http:") throw new Error("not plain http");
  return { host: u.hostname, port: Number(u.port || 80), path: u.pathname + u.search, hostHeader: u.host };
}

const TYPES = {
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  html: "text/html; charset=utf-8",
  svg: "image/svg+xml",
  json: "application/json",
  wasm: "application/wasm",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
};

/**
 * A response the worker builds has no type of its own, and the mirrors cannot
 * be asked: jsDelivr serves HTML as text/plain on purpose. A script or a
 * stylesheet with the wrong type is refused by the page.
 */
export function typeOf(path) {
  return TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";
}
