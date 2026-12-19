// The static page of a copy. It is never the app.
//
// With the loader worker beside it, it starts that worker, waits for it to
// have a build, and reloads, at which point the worker answers this same
// address with the build's own document. A returning visitor never sees it
// again.
//
// Alone, as a copy of one file, it cannot have a worker: the browser only
// takes one from a JavaScript file at the page's own address, and nothing
// fetched from elsewhere or over a socket can stand in for that file. So it
// shows the app from a host that does hold both files, inside itself.
import { readResponse, requestBytes } from "./http.mjs";
import { verify } from "./manifest.mjs";
import { firstOf, httpTarget, show, timed } from "./sources.mjs";
import { wispConnect } from "./wisp.mjs";

/* global __CONF__ */
// { sw, entry, keys, homes, heads: { http, fresh }, wisp }. Every address is
// stored hidden (sources.mjs): this script is in the page's markup.
const conf = __CONF__;
const WEB = /^https?:\/\//;
// How long a host may say nothing before the next one is asked as well, and
// how long any one answer is waited for.
const PATIENCE = 1500;
const ANSWER_MS = 6000;
// When this copy was last found to have no worker file. For a day after, the
// file is not asked for again: on a bucket every miss is a billed request.
const ALONE = "__ld1";
const DAY = 24 * 60 * 60 * 1000;

const note = document.currentScript.previousElementSibling;
const say = (text) => {
  note.textContent = text;
};
const framed = self !== top;
// On the address this page sends a visitor to as a last resort, so that two
// hosts that both cannot run a worker do not pass them back and forth.
const sent = /[?&]ld=0(&|$)/.test(location.search);
const stored = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const unhide = (list) => (list ?? []).map((address) => show(address, WEB)).filter(Boolean);

// ---- with no worker here -----------------------------------------------------

const go = (home) => location.replace(`${home}${conf.entry}?ld=0${location.hash}`);

function embed(home) {
  // Not createElement: this may be the SVG document, where that makes an
  // element in no namespace, which is not a frame.
  const frame = document.createElementNS("http://www.w3.org/1999/xhtml", "iframe");
  frame.setAttribute("allow", "fullscreen; autoplay; clipboard-read; clipboard-write; microphone; camera; display-capture; encrypted-media; picture-in-picture; gamepad; screen-wake-lock");
  frame.src = home + conf.entry + location.hash;
  // The framed page says so when it is refused a worker as well: some
  // browsers give none to a page inside another site's. Going to that host is
  // what is left, since at the top of a tab it gets one.
  addEventListener("message", (e) => {
    if (e.source === frame.contentWindow && e.data && e.data.ld === "nosw") go(home);
  });
  note.parentNode.appendChild(frame);
  say("");
}

/** Resolves with `home` when the app's page is there. */
const probe = (home, _alive, stop) =>
  timed(fetch(home + conf.entry, { cache: "no-store", credentials: "omit", signal: stop }), ANSWER_MS).then((res) => {
    if (!res.ok) throw new Error("not there");
    return home;
  });

/** The homes a signed manifest lists, read from an envelope. */
async function homesIn(envelope) {
  const { s, m } = JSON.parse(envelope);
  if (!(await verify(new TextEncoder().encode(m), s, conf.keys))) throw new Error("bad signature");
  return (JSON.parse(m).src?.homes ?? []).filter((home) => typeof home === "string" && WEB.test(home) && home.endsWith("/"));
}

/**
 * The current list of homes, for when none of the ones this page was made with
 * answers: over the socket first, as the worker does, then from the mirrors
 * that follow the branch. Signed, so it does not matter who hands it over.
 */
async function learn() {
  for (const wisp of (conf.wisp ?? []).map((address) => show(address)).filter(Boolean)) {
    let conn;
    try {
      conn = await wispConnect(wisp, { timeout: ANSWER_MS });
      for (const head of unhide(conf.heads.http)) {
        const target = httpTarget(`${head}m.json`);
        const stream = conn.open(target.host, target.port);
        try {
          stream.write(requestBytes(target.hostHeader, target.path));
          const res = await timed(readResponse(stream.read), ANSWER_MS);
          if (res.status === 200) return await homesIn(new TextDecoder().decode(res.body));
        } catch {
          // the next source
        } finally {
          stream.close();
        }
      }
    } catch {
      // the next server
    } finally {
      conn?.close();
    }
  }
  for (const head of unhide(conf.heads.fresh)) {
    try {
      const res = await timed(fetch(`${head}m.json`, { cache: "no-store", credentials: "omit" }), ANSWER_MS);
      if (res.ok) return await homesIn(await res.text());
    } catch {
      // the next source
    }
  }
  return [];
}

/** Shows the app from a host that holds both files: in a frame when a worker can run there, by going there when not. */
function elsewhere(inside) {
  say("Connecting…");
  const here = (home) => location.href.indexOf(home) === 0;
  const known = unhide(conf.homes).filter((home) => !here(home));
  const pick = (homes) => firstOf(homes, probe, PATIENCE);
  pick(known)
    .catch(() => learn().then((more) => pick(more.filter((home) => !here(home) && !known.includes(home)))))
    .then(
      (home) => (inside ? embed(home) : go(home)),
      () => say("Couldn't reach the app from here. Check your connection, then reload."),
    );
}

function without(why) {
  if (framed) {
    // The page around this one put it here, and knows where else to go.
    parent.postMessage({ ld: "nosw" }, "*");
    return say(why);
  }
  if (sent) return say(why);
  // A page inside an insecure one is given no worker either: there it has to
  // be a move, not a frame.
  elsewhere(!!navigator.serviceWorker && self.isSecureContext);
}

// ---- with the worker -----------------------------------------------------------

/**
 * Starts the wisp prober (shared.js, in the worker's own file) and hands each
 * answer to the worker, so a first load that has to go through wisp starts
 * with a server that works on this device. Best effort: the worker goes down
 * its own list without it.
 */
function startProber(worker) {
  if (typeof SharedWorker !== "function") return;
  try {
    const port = new SharedWorker(conf.sw, { name: "ld" }).port;
    port.onmessage = (e) => {
      if (e.data && e.data.ld === "wisps" && e.data.ok.length) worker.postMessage({ ld: "wisps", ok: e.data.ok });
    };
    port.postMessage({ ld: "probe" });
  } catch {
    // refused (some private windows): nothing to hand over
  }
}

/**
 * Resolves with this copy's own worker once it is the active one. Not
 * `serviceWorker.ready`: a copy put where another site used to be finds that
 * site's worker still active, `ready` resolves with it at once, and "prepare"
 * goes to a worker that never answers.
 */
function ours(reg) {
  const mine = new URL(conf.sw, location.href).href;
  if (reg.active && reg.active.scriptURL === mine) return reg.active;
  const next = reg.installing || reg.waiting;
  if (!next) return navigator.serviceWorker.ready.then((r) => r.active);
  return new Promise((resolve, reject) => {
    next.addEventListener("statechange", () => {
      if (next.state === "activated") resolve(next);
      else if (next.state === "redundant") reject(new Error("worker"));
    });
  });
}

function start() {
  // A reload that lands back here means the worker did not answer the
  // navigation. Three in half a minute is a loop, not a slow start.
  const KEY = "__ld";
  let seen = [];
  try {
    seen = JSON.parse(sessionStorage.getItem(KEY) || "[]").filter((t) => Date.now() - t < 30000);
  } catch {
    seen = [];
  }

  navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data || {};
    if (d.ld === "progress") say(`Loading ${d.done} of ${d.total}`);
    else if (d.ld === "ready") {
      if (seen.length >= 3) return say("This didn't start. Reload to try again.");
      seen.push(Date.now());
      try {
        sessionStorage.setItem(KEY, JSON.stringify(seen));
      } catch {
        // storage is off: the worst case is one more reload
      }
      location.reload();
    } else if (d.ld === "failed")
      say(d.why === "outdated" ? "This copy is too old to update itself." : "Couldn't reach the app from here. Check your connection, then reload.");
  });
  navigator.serviceWorker
    .register(conf.sw)
    .then(ours)
    .then(
      (worker) => {
        say("Connecting…");
        startProber(worker);
        worker.postMessage({ ld: "prepare" });
      },
      () => {
        if (!framed) {
          try {
            localStorage.setItem(ALONE, String(Date.now()));
          } catch {
            // storage is off: the file is asked for again next time
          }
        }
        without("The loader couldn't start here.");
      },
    );
}

if (!navigator.serviceWorker) without("This browser has service workers turned off, so this can't run here.");
else if (!framed && !sent && Date.now() - Number(stored(ALONE)) < DAY) elsewhere(true);
else start();
