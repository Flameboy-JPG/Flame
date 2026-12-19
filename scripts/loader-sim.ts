// A local stand-in for everything a loader copy talks to, so each fallback can
// be forced and watched without touching a real mirror or wisp server.
//
//   bun run preview:loader [--pub DIR] [--copy DIR]
//
//   :4710  the copy: a host that has only the loader's page and worker
//   :4711  the mirror, shaped like jsDelivr: /gh/sim/app@<ref>/<path>, CORS open; and a second
//          mirror of the same files at /gh/alt/app@<ref>/<path>, which the stale mode leaves
//          up to date but slow to answer
//   :4712  a plain-HTTP source, shaped like githack: /sim/app/<ref>/<path>
//   :4713  a wisp v1 server (TCP only), which is how :4712 is reached
//   :4714  a second one that no control touches: "the server the user typed into Settings"
//
// --pub holds one directory per published build, named by its ref, and a HEAD
// file naming the one "main" means. --copy is what :4710 serves.
//
// Controls, on :4711:
//   /__sim/mode?mirror=ok|down|hang|tamper|badsig|stale|slow|first&http=ok|down|tamper|badsig&wisp=ok|down&copy=ok|down|single
//                             copy=down: the copy's host is gone (nothing listens on :4710)
//                             copy=single: the copy is its page and nothing else, no worker file
//                             stale: main is still the build before the last /__sim/head, and
//                             the second mirror, which has the new one, takes 3 s to say so
//                             slow: a large file starts at once and takes 9 s to finish
//                             first: the first mirror is down, the second is not
//   /__sim/head?ref=<ref>     point main at another build ("publish")
//   /__sim/copy?ref=<ref>     make the copy a full fork of that build; no ref = the thin copy again
//   /__sim/stats              requests seen per server since the last reset
//   /__sim/reset              modes back to ok, counters to zero
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { CLOSE, CONNECT, CONTINUE, DATA, packet, parsePacket } from "../build/loader/wisp.mjs";
import { typeOf } from "../build/loader/sources.mjs";
import { arg } from "./loader-conf.ts";

const root = resolve(import.meta.dir, "..");
const pub = resolve(root, arg("pub") || "test/snap/loader/pub");
const copy = resolve(root, arg("copy") || "test/snap/loader/copy");
const PORT = { copy: 4710, mirror: 4711, http: 4712, wisp: 4713, own: 4714 };

const mode = { mirror: "ok", http: "ok", wisp: "ok", copy: "ok" };
/** What :4710 serves: --copy, or a whole published build when a fork is being played. */
let copyDir = copy;
let stats = { copy: 0, mirror: 0, http: 0, wisp: 0, own: 0, streams: 0, log: [] as string[] };
const seen = (who: keyof typeof PORT, what: string) => {
  stats[who]++;
  if (stats.log.length < 2000) stats.log.push(`${who} ${what}`);
};
const head = () => readFileSync(join(pub, "HEAD"), "utf8").trim();
/** What main meant before the last publish: what a mirror that has not caught up still serves. */
let before = "";
const never = () => new Promise<Response>(() => {});

/** A file below `dir`, or null. Paths that climb out of it get nothing. */
function fileIn(dir: string, rel: string) {
  const path = normalize(join(dir, rel));
  if (!path.startsWith(dir) || !existsSync(path)) return null;
  const f = Bun.file(path);
  return f.size >= 0 && !path.endsWith("/") ? f : null;
}

/** A published file, with what the current mode does to it. */
async function published(ref: string, rel: string, how: string, headers: Record<string, string>) {
  if (how === "down") return new Response("down", { status: 503, headers });
  if (how === "hang") return never();
  const f = fileIn(join(pub, ref === "main" ? head() : ref), rel);
  if (!f || !(await f.exists())) return new Response("not found", { status: 404, headers });
  let bytes = new Uint8Array(await f.arrayBuffer());
  const manifest = rel === "m.json";
  // tamper: every file is one byte off, the manifest is left alone, so only
  // the hashes can catch it. badsig: the manifest itself is altered.
  if ((how === "tamper" && !manifest) || (how === "badsig" && manifest)) {
    bytes = bytes.slice();
    const at = manifest ? bytes.length - 3 : Math.floor(bytes.length / 2);
    bytes[at] = bytes[at] === 48 ? 49 : 48;
  }
  const type = { "content-type": typeOf(rel), "cache-control": "no-store", ...headers };
  // A megabyte and more on a slow line: the answer begins straight away and
  // the rest follows well after any wait for a first byte has run out.
  if (how === "slow" && bytes.length > 1_000_000) {
    const half = bytes.length >> 1;
    const body = new ReadableStream({
      async start(ctl) {
        ctl.enqueue(bytes.subarray(0, half));
        await Bun.sleep(9000);
        ctl.enqueue(bytes.subarray(half));
        ctl.close();
      },
    });
    return new Response(body, { headers: { ...type, "content-length": String(bytes.length) } });
  }
  return new Response(bytes, { headers: type });
}

// Stopped outright for copy=down: a deleted object still answers, and what
// has to be survived is a host that does not.
const copyHost = () =>
  Bun.serve({
    port: PORT.copy,
    async fetch(req) {
      const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, "") || "index.html";
      seen("copy", `${rel} [${mode.copy}]`);
      if (mode.copy === "single" && !/^index\.(svg|html)$/.test(rel)) return new Response("not found", { status: 404 });
      const f = fileIn(copyDir, rel);
      if (!f || !(await f.exists())) return new Response("not found", { status: 404 });
      return new Response(f, { headers: { "content-type": typeOf(rel), "cache-control": "no-store" } });
    },
  });
let copyServer: ReturnType<typeof copyHost> | null = copyHost();
function setCopy(up: boolean) {
  if (up && !copyServer) copyServer = copyHost();
  if (!up && copyServer) {
    copyServer.stop(true);
    copyServer = null;
  }
}

const CORS = { "access-control-allow-origin": "*" };
Bun.serve({
  port: PORT.mirror,
  async fetch(req) {
    const url = new URL(req.url);
    const json = (body: unknown) => Response.json(body, { headers: CORS });
    if (url.pathname === "/__sim/mode") {
      for (const who of ["mirror", "http", "wisp", "copy"] as const) if (url.searchParams.has(who)) mode[who] = url.searchParams.get(who)!;
      setCopy(mode.copy !== "down");
      return json(mode);
    }
    if (url.pathname === "/__sim/head") {
      const ref = url.searchParams.get("ref") ?? "";
      if (!existsSync(join(pub, ref, "m.json"))) return new Response("no such build", { status: 400 });
      if (existsSync(join(pub, "HEAD")) && head() !== ref) before = head();
      writeFileSync(join(pub, "HEAD"), `${ref}\n`);
      return json({ head: ref });
    }
    if (url.pathname === "/__sim/copy") {
      const ref = url.searchParams.get("ref");
      if (ref && !existsSync(join(pub, ref, "m.json"))) return new Response("no such build", { status: 400 });
      copyDir = ref ? join(pub, ref) : copy;
      return json({ copy: ref ?? "thin" });
    }
    if (url.pathname === "/__sim/stats") return json({ mode, head: head(), ...stats });
    if (url.pathname === "/__sim/reset") {
      copyDir = copy;
      mode.mirror = mode.http = mode.wisp = mode.copy = "ok";
      setCopy(true);
      before = "";
      stats = { copy: 0, mirror: 0, http: 0, wisp: 0, own: 0, streams: 0, log: [] };
      return json(mode);
    }
    const m = /^\/gh\/(sim|alt)\/app@([^/]+)\/(.*)$/.exec(decodeURIComponent(url.pathname));
    if (!m) return new Response("not found", { status: 404, headers: CORS });
    const fresh = m[1] === "alt" && mode.mirror === "stale";
    const how = mode.mirror === "first" ? (m[1] === "alt" ? "ok" : "down") : fresh ? "ok" : mode.mirror;
    // The mirror that has caught up is the slower one to answer, as githack is.
    if (fresh && m[3] === "m.json") await Bun.sleep(3000);
    seen("mirror", `${m[1]} ${m[2]} ${m[3]} [${how}]`);
    if (how === "stale") return published(m[2] === "main" && before ? before : m[2], m[3], "ok", CORS);
    return published(m[2], m[3], how, CORS);
  },
});

Bun.serve({
  port: PORT.http,
  async fetch(req) {
    const m = /^\/sim\/app\/([^/]+)\/(.*)$/.exec(decodeURIComponent(new URL(req.url).pathname));
    if (!m) return new Response("not found", { status: 404 });
    seen("http", `${m[1]} ${m[2]} [${mode.http}]`);
    return published(m[1], m[2], mode.http, {});
  },
});

// Wisp v1, as much of it as a browser client needs: the opening CONTINUE, TCP
// streams, and a CONTINUE back for every DATA so the client never runs out of
// credit. No UDP, no v2 handshake.
type Stream = { socket: Promise<import("bun").Socket | null>; closed: boolean };
const credit = () => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, 128, true);
  return b;
};
const wispServer = (who: "wisp" | "own") => Bun.serve<{ streams: Map<number, Stream> }, never>({
  port: PORT[who],
  fetch(req, server) {
    if (who === "wisp" && mode.wisp === "down") return new Response("down", { status: 503 });
    return server.upgrade(req, { data: { streams: new Map() } }) ? undefined : new Response("wisp", { status: 426 });
  },
  websocket: {
    open(ws) {
      seen(who, "socket");
      ws.send(packet(CONTINUE, 0, credit()));
    },
    message(ws, message) {
      if (typeof message === "string") return;
      const p = parsePacket(message.buffer.slice(message.byteOffset, message.byteOffset + message.byteLength));
      if (!p) return;
      const { streams } = ws.data;
      const end = (id: number, why: number) => {
        const s = streams.get(id);
        if (!s || s.closed) return;
        s.closed = true;
        streams.delete(id);
        ws.send(packet(CLOSE, id, new Uint8Array([why])));
      };
      if (p.type === CONNECT) {
        const kind = p.payload[0];
        const port = new DataView(p.payload.buffer, p.payload.byteOffset).getUint16(1, true);
        const hostname = new TextDecoder().decode(p.payload.subarray(3));
        stats.streams++;
        seen(who, `connect ${hostname}:${port}`);
        const id = p.stream;
        const stream: Stream = { closed: false, socket: Promise.resolve(null) };
        streams.set(id, stream);
        if (kind !== 1) return end(id, 0x41);
        stream.socket = Bun.connect({
          hostname,
          port,
          socket: {
            data: (_s, bytes) => void (!stream.closed && ws.send(packet(DATA, id, bytes))),
            close: () => end(id, 0x02),
            error: () => end(id, 0x03),
            connectError: () => end(id, 0x42),
          },
        }).catch(() => (end(id, 0x42), null));
      } else if (p.type === DATA) {
        const bytes = p.payload.slice();
        const s = streams.get(p.stream);
        if (!s) return;
        // Chained on the connect, so data sent before it finished is not lost
        // and stays in order.
        s.socket = s.socket.then((socket) => {
          socket?.write(bytes);
          if (!s.closed) ws.send(packet(CONTINUE, p.stream, credit()));
          return socket;
        });
      } else if (p.type === CLOSE) {
        const s = streams.get(p.stream);
        if (!s) return;
        s.closed = true;
        streams.delete(p.stream);
        s.socket.then((socket) => socket?.end());
      }
    },
    close(ws) {
      for (const s of ws.data.streams.values()) {
        s.closed = true;
        s.socket.then((socket) => socket?.end());
      }
    },
  },
});
wispServer("wisp");
wispServer("own");

console.log(`loader-sim: copy http://localhost:${PORT.copy}/index.svg  mirror :${PORT.mirror}  http :${PORT.http}  wisp ws://localhost:${PORT.wisp}/`);
console.log(`  published builds in ${pub.replace(`${root}/`, "")} (main = ${existsSync(join(pub, "HEAD")) ? head() : "nothing yet"}), copy from ${copy.replace(`${root}/`, "")}`);
