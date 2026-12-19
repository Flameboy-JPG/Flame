// The wisp prober, run as a SharedWorker. It lives in the loader worker's own
// file (scripts/loader-pack.ts puts both in it and picks by global scope), so
// a copy is still two files and the prober is at the one address a copy is
// sure to serve from its own origin.
//
// Shared rather than per tab: every tab of a copy gets the one answer, and a
// tab opened while the list is being worked through joins it instead of
// opening a socket to every server again.
//
// Messages, on the port: a client sends { ld: "probe" }; the worker answers
// { ld: "wisps", ok, done } now with what it already knows, and again after
// each server it asks. `ok` is the working servers in the profile's order.
import { probeList } from "./probe.mjs";
import { show } from "./sources.mjs";

/* global __CONF__ */
// The same conf as the loader worker: the wisp list (hidden, sources.mjs) and
// the plain-HTTP heads, one of which is the request every server must carry.
const CONF = __CONF__;
// How long an answer stands before the next client to ask starts the list
// again. A device moves between networks; a tab does not reload often.
const FRESH_MS = 10 * 60 * 1000;

const WISPS = CONF.wisp.map((w) => show(w)).filter(Boolean);
const TEST = `${CONF.heads.http[0]}m.json`;

// A closed tab's port is never announced, so this only grows. Posting to a
// dead port is a no-op, and the worker ends with its last tab.
const ports = new Set();
let state = null;
let running = false;

function send(port) {
  if (state) port.postMessage({ ld: "wisps", ok: state.ok, done: state.done });
}

function run() {
  if (running || (state?.done && Date.now() - state.at < FRESH_MS)) return;
  running = true;
  probeList(WISPS, TEST, (s) => {
    state = { ...s, at: Date.now() };
    for (const port of ports) send(port);
  }).finally(() => {
    running = false;
  });
}

self.addEventListener("connect", (e) => {
  const port = e.ports[0];
  ports.add(port);
  port.onmessage = (m) => {
    if (m.data?.ld !== "probe") return;
    send(port);
    run();
  };
});
