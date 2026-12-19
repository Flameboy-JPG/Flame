// The loader worker: the one script a copy of the portable build keeps for
// good. It finds the current build, fetches it from whatever it can still
// reach, and serves it at the copy's own address, so a copy never goes stale
// and never needs the files itself.
//
// Why a worker and not a script on the page: everything the app loads is a
// URL relative to its document or to this worker's scope. Answering those
// here means the app's bundle is used exactly as it was built.
//
// A build's own worker cannot be registered from a copy: it would have to be a
// file on the copy's host, under a name that changes every build, and its
// proxy prefix and globals are that build's alone. So this worker runs the
// build's worker script as a payload and passes events on to the listeners it
// registered.
import { accept, parse, sha256, verify } from "./manifest.mjs";
import { readResponse, requestBytes } from "./http.mjs";
import { docFor, fill, firstOf, hide, httpTarget, show, timed, typeOf, usable } from "./sources.mjs";
import { wispConnect } from "./wisp.mjs";

/* global __CONF__ */
// { keys, heads: { https, http, fresh }, bases: { https, http }, wisp }: what
// this copy starts from. A manifest can carry newer lists. Wisp addresses are
// stored hidden (sources.mjs).
const CONF = __CONF__;

const CACHE = "ld-1";
// How long a source that failed is left alone. The same 6 hours the S3 worker
// gives a mirror (build/s3-sw.js).
const DOWN_MS = 6 * 60 * 60 * 1000;
// A look for a newer build on every visit, but not on every tab of one: a
// minute apart at least.
const CHECK_MS = 60 * 1000;
// A check asked for by an open tab (a publish was announced) may come sooner,
// but not from every tab of a copy at once.
const CHECK_THROTTLE_MS = 10 * 1000;
// To the first byte of an answer. A blocked host usually hangs rather than
// refuses, and every file would wait this long on it.
const HEAD_MS = 6000;
// For a whole file, by either route. Long, because the bundle is megabytes on
// a school connection; finite, because a stalled download would otherwise
// hold its page for good.
const FILE_MS = 120000;
// How long a mirror may say nothing before the next one is asked as well.
const STAGGER_MS = 1500;
// How long the manifest is waited for over the socket before the mirrors are
// asked instead. A wisp server that is gone can take longer than this to give
// up on; it goes on failing in the background and is skipped next time.
const SOCKET_MS = 5000;
// How much longer the prompt manifest hosts are waited for once the socket has
// answered: long enough for our API on a school line, short enough that a
// hanging host does not hold up a first load.
const PROMPT_GRACE_MS = 1500;
// Optional edge-gate re-check interval (ms) for gated loader origins such as
// CloudFront (LOADER_GATE_HOURS=24). 0 disables re-gating on static mirrors.
const GATE_MS = Number(CONF.gateMs) || 0;

const scope = new URL(self.registration.scope);
const SELF = self.location.pathname.split("/").pop();
const key = (name) => new URL(`~ld/${name}`, scope).href;
const encoder = new TextEncoder();

/** Newest first, two at most: the build new tabs get, and the one older tabs are still on. */
let builds = [];
let down = {};
let checked = 0;
let gateAt = 0;
/** The wisp address from the app's Settings, hidden like the others; tried after them. */
let ownWisp = "";
/**
 * The servers the prober (shared.js) found carrying a request from this
 * device, hidden, in the order found. Tried before the rest: the profile's
 * order is a guess, this is a measurement.
 */
let probed = [];
/**
 * Which build each tab and proxied frame belongs to. Two builds' workers use
 * the same message keys, so a tab's messages must reach its own build's
 * listeners only: given the same MessagePort, each takes it over and the
 * other's requests are never answered. Saved, because the worker is stopped
 * and started many times while a tab stays open.
 */
let clientBuild = new Map();

const store = () => caches.open(CACHE);

let saving = null;
let unsaved = false;
let restored = false;
/** One write at a time; a change made during a write is written after it. */
function persist() {
  unsaved = true;
  // Not while the saved state is still being read back: a write now would
  // replace it with the half that has been read so far.
  if (!restored) return Promise.resolve();
  saving ??= (async () => {
    while (unsaved) {
      unsaved = false;
      const state = { builds: builds.map((b) => ({ text: b.text })), down, checked, gateAt, clients: [...clientBuild], ownWisp, probed };
      await (await store()).put(key("state"), new Response(JSON.stringify(state)));
    }
  })().finally(() => (saving = null));
  return saving;
}

function remember(clientId, seq) {
  if (!clientId || clientBuild.get(clientId) === seq) return;
  clientBuild.set(clientId, seq);
  persist().catch(() => {});
}

const ready = (async () => {
  try {
    const saved = await (await store()).match(key("state"));
    if (!saved) return;
    const state = await saved.json();
    down = state.down ?? {};
    checked = state.checked ?? 0;
    gateAt = state.gateAt ?? 0;
    ownWisp = state.ownWisp ?? "";
    probed = state.probed ?? [];
    // Tabs that have closed since are dropped here, which is what keeps the
    // list short.
    const open = new Set((await self.clients.matchAll({ includeUncontrolled: true })).map((c) => c.id));
    clientBuild = new Map((state.clients ?? []).filter(([id]) => open.has(id)));
    for (const b of state.builds ?? []) {
      try {
        const m = parse(b.text);
        builds.push({ m, text: b.text, payload: await payloadOf(m) });
      } catch {
        // A build whose files are gone from the cache and from every source
        // is dropped; prepare() will fetch a current one.
      }
    }
  } catch {
    // Cache Storage can be refused (private mode, quota). Start empty.
  } finally {
    // Also on the very first run, which returns early with nothing saved.
    restored = true;
    if (unsaved) persist().catch(() => {});
  }
})();

// ---- sources ---------------------------------------------------------------

const isWisp = (url) => typeof url === "string" && url.length < 300 && /^wss?:\/\/[^\s]+\/$/.test(url);

const merge = (first, second) => [...new Set([...(first ?? []), ...(second ?? [])])];

/** The manifest's lists ahead of the ones this copy was built with. */
function sourcesOf(m) {
  const s = m?.src ?? {};
  return {
    heads: {
      https: merge(s.heads?.https, CONF.heads.https),
      http: merge(s.heads?.http, CONF.heads.http),
      fresh: merge(s.heads?.fresh, CONF.heads.fresh),
    },
    bases: { https: merge(s.bases?.https, CONF.bases.https), http: merge(s.bases?.http, CONF.bases.http) },
    wisp: merge(merge(probed, merge(s.wisp, CONF.wisp)), ownWisp ? [ownWisp] : []).map(show).filter(Boolean),
  };
}

function markDown(source) {
  down[source] = Date.now();
  persist().catch(() => {});
}

/** Resolves at the response's head; `stop` is a second signal that ends it, body included. */
async function fetchTimed(url, init, stop) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), HEAD_MS);
  // Not AbortSignal.any: the oldest Chromebooks this runs on do not have it.
  stop?.addEventListener("abort", () => ctl.abort(), { once: true });
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

let tunnel = null;

/** One socket for every file in flight; a new one only when it has gone. */
function tunnelTo(url) {
  if (tunnel?.url === url) return tunnel.conn;
  tunnel?.conn.then((c) => c.close()).catch(() => {});
  const conn = wispConnect(url);
  tunnel = { url, conn };
  conn.catch(() => {
    if (tunnel?.conn === conn) tunnel = null;
  });
  return conn;
}

/** Closes the socket. A file that still needs it opens another. */
function hangUp() {
  tunnel?.conn.then((c) => c.close()).catch(() => {});
  tunnel = null;
}

/** The body of a plain-HTTP URL, fetched through the first wisp server that will carry it. */
async function viaWisp(url, wisps, ms = FILE_MS) {
  const target = httpTarget(url);
  let last = new Error("no wisp server");
  for (const wisp of usable(wisps, down, Date.now(), DOWN_MS)) {
    let conn;
    try {
      conn = await tunnelTo(wisp);
    } catch (e) {
      markDown(wisp);
      last = e;
      continue;
    }
    const stream = conn.open(target.host, target.port);
    try {
      stream.write(requestBytes(target.hostHeader, target.path));
      const res = await timed(readResponse(stream.read), ms);
      if (res.status !== 200) throw new Error(`http ${res.status}`);
      return res.body;
    } catch (e) {
      // A dead socket is the server's fault; anything else is the file's, and
      // the next server would get the same answer.
      if (/socket/.test(String(e?.message))) {
        if (tunnel?.url === wisp) tunnel = null;
        markDown(wisp);
        last = e;
        continue;
      }
      throw e;
    } finally {
      stream.close();
    }
  }
  throw last;
}

// ---- files -----------------------------------------------------------------

const inFlight = new Map();

/**
 * A file of build `m`, as a Response. From the cache if it is there; otherwise
 * from the first source whose bytes hash to what the manifest says.
 */
async function obtain(m, path) {
  const entry = m.files[path];
  if (!entry) throw new Error(`not in this build: ${path}`);
  const hash = entry[0];
  const at = key(`f/${encodeURIComponent(hash)}`);
  const cache = await store();
  const hit = await cache.match(at);
  const headers = { "content-type": typeOf(path) };
  if (hit) return new Response(hit.body, { headers });
  let job = inFlight.get(hash);
  if (!job) {
    job = download(m, path, hash).finally(() => inFlight.delete(hash));
    inFlight.set(hash, job);
  }
  const bytes = await job;
  // Stored without waiting: a full disk must not cost the page its file.
  cache.put(at, new Response(bytes)).catch(() => {});
  return new Response(bytes, { headers });
}

/** A file from one mirror, checked. Throws for anything else, having noted a mirror that is down. */
async function fromMirror(base, url, hash, alive, stop) {
  let res;
  try {
    res = await fetchTimed(url, { mode: "cors", credentials: "omit" }, stop);
  } catch (e) {
    // Stopped because another mirror delivered is not this one's failure.
    if (!stop.aborted) markDown(base);
    throw e;
  }
  if (!res.ok) {
    // A mirror that is up but lacks the file (not synced yet) is not down.
    if (res.status >= 500) markDown(base);
    throw new Error(`http ${res.status}`);
  }
  alive();
  const bytes = new Uint8Array(await timed(res.arrayBuffer(), FILE_MS));
  // Checked here and not with fetch's `integrity`: that holds the response
  // back until the whole body is in, so the timeout meant for a host that
  // says nothing also cut off the bundle on a slow line, on every mirror.
  if ((await sha256(bytes)) !== hash) {
    markDown(base);
    throw new Error("wrong bytes");
  }
  return bytes;
}

async function download(m, path, hash) {
  const src = sourcesOf(m);
  try {
    return await firstOf(
      usable(src.bases.https, down, Date.now(), DOWN_MS),
      (base, alive, stop) => fromMirror(base, fill(base, m.ref) + m.dir + path, hash, alive, stop),
      STAGGER_MS,
    );
  } catch {
    // no mirror has it: through the socket next
  }
  for (const base of src.bases.http) {
    try {
      const bytes = await viaWisp(fill(base, m.ref) + m.dir + path, src.wisp);
      // Plain HTTP through someone else's server: nothing vouches for these
      // bytes but this comparison.
      if ((await sha256(bytes)) === hash) return bytes;
    } catch {
      // the next source
    }
  }
  // A full copy (a fork) that carries this very build.
  try {
    const res = await fetch(new URL(m.dir + path, scope), { cache: "no-store" });
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if ((await sha256(bytes)) === hash) return bytes;
    }
  } catch {
    // nothing left
  }
  throw new Error(`unreachable: ${path}`);
}

// ---- the manifest ----------------------------------------------------------

/** `{ m, text }` from a signed envelope, or a thrown reason. */
async function open(envelope) {
  const { s, m: text } = JSON.parse(envelope);
  if (typeof s !== "string" || typeof text !== "string") throw new Error("not an envelope");
  if (!(await verify(encoder.encode(text), s, CONF.keys))) throw new Error("bad signature");
  return { m: parse(text), text };
}

/** The highest sequence wins; a manifest in a format this worker cannot read has none and comes last. */
const newer = (a, b) => (b.m.seq ?? 0) - (a.m.seq ?? 0);

const best = (found) => found.filter(Boolean).sort(newer)[0] ?? null;

/** One mirror's manifest, or null. */
async function ask(head) {
  try {
    const res = await fetchTimed(`${head}m.json`, { cache: "no-store", mode: "cors", credentials: "omit" });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await open(await timed(res.text(), HEAD_MS));
  } catch {
    return null;
  }
}

/**
 * The newest verified manifest the sources give, or null.
 *
 * Over the socket and from the prompt hosts at once (`heads.fresh`: our API
 * first, then GitHub's raw host and githack), the newest of what answers in
 * time taken. The wisp server is one of ours and the app needs it anyway; our
 * API has a publish within seconds.
 *
 * Then the rest of the mirrors. jsDelivr's hosts and the mirrors of them
 * come last because they are the wrong thing to ask what is new: after a
 * publish they went on serving the manifest of several builds before for
 * hours, purge or not. They are still worth having, since an old manifest is
 * a build that works. Within a round every mirror is waited for and the
 * highest sequence taken, and none is ever written off the way a file source
 * is: a check is one small request each.
 */
async function newest() {
  const src = sourcesOf(builds[0]?.m);
  const text = new TextDecoder();
  const tunneled = Promise.all(
    src.heads.http.map((head) =>
      viaWisp(`${head}m.json`, src.wisp, SOCKET_MS)
        .then((bytes) => open(text.decode(bytes)))
        .catch(() => null),
    ),
  ).then(best);
  // Every visit asks, and a socket left open is one held on our own server
  // for as long as the browser keeps this worker around.
  tunneled.finally(() => inFlight.size || hangUp());
  // The prompt hosts alongside the socket rather than only once it fails: our
  // own API has a publish within seconds (server/routes/release.ts), while
  // what the socket reaches can lag by minutes. Whatever has answered when the
  // socket's time is up is weighed together, the newest taken; a host that
  // hangs (a blocked one usually does) is not waited for past that.
  const answers = [];
  const prompt = Promise.all(
    src.heads.fresh.map((head) => ask(head).then((found) => found && answers.push(found))),
  );
  const direct = await timed(tunneled, SOCKET_MS).catch(() => null);
  // A socket that answered quickly still gives our API a moment to be heard;
  // one that failed leaves the prompt hosts the whole window.
  await timed(prompt, direct ? PROMPT_GRACE_MS : SOCKET_MS).catch(() => null);
  const first = best([direct, ...answers]);
  if (first) return first;
  const found = best(await Promise.all(src.heads.https.filter((head) => !src.heads.fresh.includes(head)).map(ask)));
  if (found) return found;
  try {
    const res = await fetch(new URL("m.json", scope), { cache: "no-store" });
    if (res.ok) return await open(await res.text());
  } catch {
    // a thin copy has none
  }
  return null;
}

async function pool(items, width, work) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

let preparing = null;

/**
 * Makes sure there is a build to serve and that it is the newest one any
 * source offers. Resolves true when a new build was taken. Throws only when
 * there is nothing to serve at all.
 */
function prepare(report) {
  if (!preparing)
    preparing = (async () => {
      await ready;
      checked = Date.now();
      const found = await newest();
      const verdict = found ? accept(found.m, builds[0]?.m.seq ?? 0) : "none";
      if (verdict !== "ok") {
        if (builds[0]) return false;
        throw new Error(verdict === "format" ? "outdated" : "unreachable");
      }
      const { m, text } = found;
      let done = 0;
      await pool(m.boot, 4, async (path) => {
        await obtain(m, path);
        report?.({ done: ++done, total: m.boot.length });
      });
      if (GATE_MS && !builds.length && !gateAt) gateAt = Date.now();
      builds = [{ m, text, payload: await payloadOf(m) }, ...builds].slice(0, 2);
      await persist();
      prune().catch(() => {});
      warmed = null;
      return true;
    })().finally(() => (preparing = null));
  return preparing;
}

let warmed = null;

/**
 * Fetches the rest of the newest build that a copy needs to stand alone: the
 * proxy's files, the fonts, the catalogs. Without them a copy whose sources
 * have all gone still opens, but whatever it had not used yet is missing.
 * The picture folders are left to be fetched as they are looked at: they are
 * most of a build's size and none of what makes it work.
 */
function warm() {
  const m = builds[0]?.m;
  if (!m?.warm?.length) return Promise.resolve();
  warmed ??= pool(m.warm, 2, (path) => obtain(m, path).then(() => {}, () => {})).then(() => {});
  return warmed;
}

/** Drops cached files neither kept build lists. */
async function prune() {
  const keep = new Set([key("state")]);
  for (const b of builds) for (const entry of Object.values(b.m.files)) keep.add(key(`f/${encodeURIComponent(entry[0])}`));
  const cache = await store();
  for (const req of await cache.keys()) if (!keep.has(req.url)) await cache.delete(req);
}

// ---- the build's own worker ------------------------------------------------

/**
 * Runs a build's worker script and returns the listeners it registered, by
 * event type. The script believes it is the worker: it calls addEventListener
 * at its top level, and those calls are what is collected. Its install and
 * activate listeners are never run; this worker is already both.
 */
async function payloadOf(m) {
  const code = await (await obtain(m, m.sw)).text();
  const got = {};
  self.addEventListener = (type, listener) => (got[type] ??= []).push(listener);
  try {
    // A function body and not eval: two builds' scripts each declare the same
    // top-level helpers, and this keeps them apart.
    new Function(code).call(self);
  } finally {
    // The method itself lives on the prototype; removing the shadow restores it.
    delete self.addEventListener;
  }
  return got;
}

/**
 * Offers a fetch to a payload's listeners. They are called after this worker
 * has already answered the browser with a promise, so respondWith is collected
 * here instead: the real one can only be called while the event is dispatched.
 */
function offer(listeners, e) {
  let answer = null;
  const event = {
    type: "fetch",
    request: e.request,
    clientId: e.clientId,
    resultingClientId: e.resultingClientId,
    replacesClientId: e.replacesClientId,
    preloadResponse: e.preloadResponse,
    handled: e.handled,
    respondWith: (response) => (answer = Promise.resolve(response)),
    waitUntil: () => {},
  };
  for (const listener of listeners ?? []) {
    try {
      listener.call(self, event);
    } catch {
      // A build's listener that throws must not take the request with it.
    }
    if (answer) return answer;
  }
  return null;
}

/** The same for events with nothing to answer: only waitUntil has to be stood in for. */
function pass(listeners, e, extra) {
  const waits = [];
  const event = Object.assign(Object.create(null), extra, { type: e.type, waitUntil: (p) => waits.push(p) });
  for (const listener of listeners ?? []) listener.call(self, event);
  return Promise.all(waits);
}

// ---- events ----------------------------------------------------------------

self.addEventListener("install", (e) => {
  self.skipWaiting();
  // Chrome's ServiceWorkerAutoPreload sends a parallel network request on
  // navigation while a stopped worker boots (a billed hit on CloudFront/S3 for
  // a page this worker serves from Cache Storage). Routing entry navigations
  // directly to fetch-event turns that off; /api/* goes straight to network.
  if (e.addRoutes && self.URLPattern) {
    const esc = (p) => p.replace(/[:*?+(){}\\]/g, "\\$&");
    const base = esc(scope.pathname);
    e.waitUntil(
      e
        .addRoutes([
          { condition: { urlPattern: new URLPattern({ pathname: `${base}api/*` }) }, source: "network" },
          { condition: { urlPattern: new URLPattern({ pathname: base }), requestMode: "navigate" }, source: "fetch-event" },
          { condition: { urlPattern: new URLPattern({ pathname: `${base}index.html` }), requestMode: "navigate" }, source: "fetch-event" },
          { condition: { urlPattern: new URLPattern({ pathname: `${base}index.svg` }), requestMode: "navigate" }, source: "fetch-event" },
        ])
        .catch(() => {}),
    );
  }
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

/** The path below the scope, or null for anything this worker has no say over. */
function relOf(url) {
  const u = new URL(url);
  if (u.origin !== scope.origin || !u.pathname.startsWith(scope.pathname)) return null;
  return u.pathname.slice(scope.pathname.length);
}

const buildOf = (clientId) => builds.find((b) => b.m.seq === clientBuild.get(clientId)) ?? null;

function buildFor(e, rel) {
  const given = buildOf(e.clientId);
  if (given?.m.files[rel]) return given;
  // After a restart the map is empty. Per-build paths belong to one build
  // only, and for the shared ones the newest copy is the right one.
  return builds.find((b) => b.m.files[rel]) ?? null;
}

// A build's document registers its worker again on every load. With the copy's
// host gone that call fails, although this worker is installed and has just
// served the page, and the app takes the failure to mean it has no worker and
// leaves its proxy off. So the document this worker serves starts with this:
// a failed registration falls back to the one that already exists.
const KEEP =
  "(function(){var s=navigator.serviceWorker;if(!s)return;var r=s.register.bind(s);" +
  "s.register=function(u,o){return r(u,o).catch(function(e){return s.getRegistration().then(function(g){if(g&&g.active)return g;throw e})})}})();";

async function documentFor(e, doc) {
  const build = builds[0];
  const text = await (await obtain(build.m, doc)).text();
  remember(e.resultingClientId, build.m.seq);
  // The one thing in a build's document that is about the copy and not the
  // build: which worker the page should expect to be controlled by.
  const named = text.split(JSON.stringify(build.m.sw)).join(JSON.stringify(SELF));
  // The SVG document is XML, where a bare && is not allowed outside CDATA.
  const tag = doc.endsWith(".svg") ? `<script>/*<![CDATA[*/${KEEP}/*]]>*/</script>` : `<script>${KEEP}</script>`;
  const body = named.replace("<head>", () => `<head>${tag}`);
  return new Response(body, { headers: { "content-type": typeOf(doc), "cache-control": "no-store" } });
}

async function handle(e, rel) {
  await ready;
  const req = e.request;
  if (req.mode === "navigate" && builds[0]) {
    const doc = docFor(rel, builds[0].m.docs);
    if (doc) {
      if (GATE_MS && Date.now() - gateAt >= GATE_MS) {
        try {
          const probe = await fetchTimed(req.url, {
            cache: "no-store",
            credentials: "same-origin",
            headers: { accept: req.headers.get("accept") || "text/html,application/xhtml+xml,*/*;q=0.8" },
          });
          if (probe.ok) {
            const body = await timed(probe.text(), HEAD_MS);
            // A gated origin serves the loader document (naming this worker)
            // only after the edge check passes; anything else is the check
            // screen or decoy page and must be shown directly.
            if (!body.includes(SELF)) {
              const headers = new Headers(probe.headers);
              headers.set("cache-control", "private, no-store");
              return new Response(body, { status: probe.status, headers });
            }
            gateAt = Date.now();
            persist().catch(() => {});
          }
        } catch {
          // Fail open on timeout/offline, matching the edge gate itself.
        }
      }
      try {
        const res = await documentFor(e, doc);
        // Allowed this late because the answer above is still pending.
        e.waitUntil(Date.now() - checked > CHECK_MS ? refresh().then(warm) : warm());
        return res;
      } catch {
        // Fall through to the network: the static page will start over.
      }
    }
  }
  // The asking tab's own build first. A request with no build yet (the first
  // load of a proxied frame) goes to whichever build's proxy knows its prefix,
  // and the frame then belongs to that build.
  const own = buildOf(e.clientId);
  for (const b of own ? [own, ...builds.filter((x) => x !== own)] : builds) {
    const answer = offer(b.payload?.fetch, e);
    if (answer) {
      remember(e.resultingClientId, b.m.seq);
      return answer;
    }
  }
  if (req.method === "GET") {
    const build = buildFor(e, rel);
    if (build) {
      try {
        return await obtain(build.m, rel);
      } catch {
        return new Response(null, { status: 504 });
      }
    }
  }
  return fetch(req);
}

self.addEventListener("fetch", (e) => {
  const rel = relOf(e.request.url);
  if (rel == null) return;
  e.respondWith(handle(e, rel));
});

/** Tells open tabs a newer build is in; they offer a reload (src/lib/updateCheck.ts). */
async function announce(except) {
  for (const client of await self.clients.matchAll({ type: "window" })) if (client.id !== except) client.postMessage({ ld: "update" });
}

/** Looks for a newer build without holding anything up. */
function refresh() {
  return prepare()
    // Saved either way: the time of the check is what keeps the next tab from
    // asking again.
    .then((taken) => (taken ? announce() : persist()))
    .catch(() => {});
}

self.addEventListener("message", (e) => {
  const data = e.data;
  if (data && data.ld === "prepare") {
    const to = e.source;
    e.waitUntil(
      prepare((progress) => to.postMessage({ ld: "progress", ...progress })).then(
        (taken) => {
          to.postMessage({ ld: "ready" });
          // The asking page reloads by itself; the others are still on the
          // build before.
          return Promise.all([taken ? announce(to.id) : null, warm()]);
        },
        (err) => to.postMessage({ ld: "failed", why: String(err?.message ?? err) }),
      ),
    );
    return;
  }
  if (data && data.ld === "check") {
    // A tab heard over chat's socket that a build was published. Any page of
    // this origin can send this; at worst it is a manifest check early, and
    // never two within the throttle.
    if (Date.now() - checked > CHECK_THROTTLE_MS) e.waitUntil(refresh().then(warm));
    return;
  }
  if (data && data.ld === "wisp") {
    // Any page of this origin can send this, a proxied one included. It only
    // adds a way to fetch bytes that are checked against the manifest anyway.
    const url = isWisp(data.url) ? hide(data.url) : "";
    if (url && url !== ownWisp) {
      ownWisp = url;
      e.waitUntil(persist());
    }
    return;
  }
  if (data && data.ld === "wisps") {
    // The prober's answer, relayed by the page or the app. The same trust as
    // "wisp" above.
    const list = (Array.isArray(data.ok) ? data.ok : []).filter(isWisp).slice(0, 16);
    const next = list.map(hide);
    // After the saved state is read back, which would otherwise replace this.
    e.waitUntil(
      ready.then(() => {
        if (next.join() === probed.join()) return;
        probed = next;
        // Working now outranks having failed hours ago.
        for (const url of list) delete down[url];
        return persist();
      }),
    );
    return;
  }
  e.waitUntil(
    ready.then(() => {
      // To the sender's build alone (see clientBuild). A sender nobody has
      // seen navigate is told to every build, which is right while there is
      // one and the best guess when there are two.
      const own = buildOf(e.source?.id);
      const event = { data: e.data, ports: e.ports, source: e.source, origin: e.origin, lastEventId: e.lastEventId };
      return Promise.all((own ? [own] : builds).map((b) => pass(b.payload?.message, e, event)));
    }),
  );
});

self.addEventListener("push", (e) => e.waitUntil(ready.then(() => pass(builds[0]?.payload?.push, e, { data: e.data }))));
self.addEventListener("notificationclick", (e) =>
  e.waitUntil(ready.then(() => pass(builds[0]?.payload?.notificationclick, e, { notification: e.notification, action: e.action }))),
);
