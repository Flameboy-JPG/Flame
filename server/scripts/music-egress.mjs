import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Standalone Node localhost forwarder for the configured track streamer API
// (MUSIC_EGRESS_UPSTREAM) that rotates outbound connections across host-owned
// egress IPs (MUSIC_EGRESS_IPS) and downloads each track in ONE single GET into
// a local disk cache while streaming ranges progressively.
//
// Why single-GET progressive caching:
//   - The upstream enforces per-IP request rate limits.
//   - Proxying a 40 MB FLAC in 1 MiB Range chunks sends ~41 upstream requests per
//     song play and trips 429 across all egress IPs within seconds.
//   - Downloading once per track into disk (streaming first bytes to the caller
//     immediately) cuts upstream traffic to 1 GET per unique song and 0 for every
//     seek, replay, or subsequent listener, with constant ~64 KB RAM per download.
//
// Why Node: Bun ignores localAddress in fetch/node:https/node:tls.

const TRACK_ID_RE = /^\d{1,24}$/;
const COVER_FILE_RE = /^[A-Za-z0-9._-]{1,128}\.(?:jpg|jpeg|png|webp)$/i;
const SEARCH_TIMEOUT_MS = 10_000;
const COVER_TIMEOUT_MS = 10_000;
const STREAM_HEADER_TIMEOUT_MS = 15_000;
const STREAM_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_REST_MS = 60_000;
const READ_CHUNK_BYTES = 256 * 1024;
const TOUCH_AFTER_MS = 60 * 60_000;
const SEARCH_CACHE_TTL_MS = 10 * 60_000;
const SEARCH_CACHE_MAX = 5_000;

const FORWARD_AUDIO_HEADERS = [
  "content-range",
  "content-length",
  "accept-ranges",
  "etag",
  "last-modified",
  "cache-control",
];

/** Parses Retry-After (seconds or HTTP-date) into ms, clamped to [5s, 5m]. */
export function retryAfterMs(headers, fallbackMs = DEFAULT_REST_MS, now = Date.now) {
  const raw = String(headers?.["retry-after"] ?? "").trim();
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  let ms = Number.isFinite(secs) ? secs * 1000 : NaN;
  if (!Number.isFinite(ms)) {
    const at = Date.parse(raw);
    if (Number.isFinite(at)) ms = at - now();
  }
  if (!Number.isFinite(ms) || ms <= 0) return fallbackMs;
  return Math.max(5_000, Math.min(300_000, Math.round(ms)));
}

/** Filters upstream audio response headers and promotes application/octet-stream
 * to audio/flac so browser <audio> elements play the stream cleanly. */
export function audioResponseHeaders(upstreamHeaders) {
  const out = {};
  for (const name of FORWARD_AUDIO_HEADERS) {
    const v = upstreamHeaders?.[name];
    if (v !== undefined) out[name] = v;
  }
  const rawType = String(upstreamHeaders?.["content-type"] ?? "");
  const mediaType = rawType.split(";")[0].trim().toLowerCase();
  out["content-type"] = mediaType && mediaType !== "application/octet-stream" ? rawType : "audio/flac";
  return out;
}

/** Round-robin egress address pool with per-address rest windows on 429/403/5xx. */
export function createEgressPool(addresses, { isHttps = true, now = Date.now, log = () => {} } = {}) {
  const AgentCtor = isHttps ? https.Agent : http.Agent;
  const slots = addresses.map((address) => ({
    address,
    agent: new AgentCtor({ keepAlive: true, maxSockets: 64, localAddress: address }),
    requests: 0,
  }));
  const restUntil = new Map();
  let turn = 0;

  const resting = (slot) => (restUntil.get(slot) ?? 0) > now();

  return {
    size: slots.length,

    pick() {
      if (!slots.length) return { address: "", agent: undefined, requests: 0 };
      const start = turn % slots.length;
      turn = (turn + 1) % slots.length;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[(start + i) % slots.length];
        if (!resting(slot)) {
          slot.requests++;
          return slot;
        }
      }
      return null;
    },

    rest(slot, ms, why) {
      if (!slot?.address) return;
      const until = now() + ms;
      if ((restUntil.get(slot) ?? 0) < until) {
        restUntil.set(slot, until);
        log("rest", slot.address, `${Math.round(ms / 1000)}s`, why);
      }
    },

    stats() {
      const t = now();
      let restingCount = 0;
      const counts = {};
      for (const s of slots) {
        if ((restUntil.get(s) ?? 0) > t) restingCount++;
        counts[s.address] = (counts[s.address] ?? 0) + s.requests;
      }
      return { addresses: slots.length, resting: restingCount, counts };
    },

    destroy() {
      for (const s of slots) s.agent.destroy();
    },
  };
}

function sendJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** Parses `bytes=a-b` or `bytes=a-` against a known total length. */
function parseRange(header, total) {
  if (typeof header !== "string" || !header.trim()) {
    return { start: 0, end: total - 1, partial: false };
  }
  const m = /^bytes=(\d+)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) {
    return null;
  }
  return { start, end, partial: true };
}

/** Opens one upstream GET request via a specific egress slot. Resolves as soon
 * as response headers arrive (body is not buffered). */
function openUpstream(targetUrl, { headers, agent, timeoutMs }) {
  const mod = targetUrl.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      targetUrl,
      { method: "GET", headers, agent, timeout: timeoutMs },
      (upRes) => resolve({ upReq: req, upRes }),
    );
    req.on("timeout", () => req.destroy(new Error("upstream timeout")));
    req.on("error", reject);
    req.end();
  });
}

function writeWithBackpressure(res, buf) {
  if (res.destroyed || res.writableEnded) return Promise.resolve(false);
  if (res.write(buf)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onDrain = () => {
      res.off("close", onClose);
      resolve(true);
    };
    const onClose = () => {
      res.off("drain", onDrain);
      resolve(false);
    };
    res.once("drain", onDrain);
    res.once("close", onClose);
  });
}

export function createMusicEgressServer({
  upstream = "",
  addresses = [],
  cacheDir = path.resolve(process.cwd(), "server/data/monochrome-cache"),
  log = (...parts) => console.log(new Date().toISOString(), "[music-egress]", ...parts),
} = {}) {
  const upstreamBase = upstream.trim().replace(/\/+$/, "");
  if (!upstreamBase) {
    throw new Error("MUSIC_EGRESS_UPSTREAM must be set");
  }
  const isHttps = upstreamBase.startsWith("https:");
  const pool = createEgressPool(addresses, { isHttps, log });
  fs.mkdirSync(cacheDir, { recursive: true });

  const jsonCache = new Map();
  const inFlightJson = new Map();
  const inFlightDownloads = new Map();
  let tmpSeq = 0;
  let cacheHits = 0;
  let cacheMisses = 0;

  /** Proxies a read-only JSON endpoint through the egress pool with 10-minute
   * in-memory caching and in-flight request coalescing. */
  async function proxyCachedJson(res, cacheKey, target) {
    const hit = jsonCache.get(cacheKey);
    if (hit && hit.exp > Date.now()) {
      res.writeHead(200, {
        "content-type": hit.contentType,
        "content-length": hit.body.length,
      });
      res.end(hit.body);
      return;
    }

    let job = inFlightJson.get(cacheKey);
    if (!job) {
      job = (async () => {
        const got = await requestUpstream(target, {
          headers: { accept: "application/json" },
          timeoutMs: SEARCH_TIMEOUT_MS,
        });
        if (got.kind === "resting") return { status: 503, error: "All egress addresses are resting" };
        if (got.kind === "failed") return { status: 502, error: "Upstream catalog request failed" };

        const chunks = [];
        for await (const c of got.upRes) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const body = Buffer.concat(chunks);
        const contentType = got.upRes.headers["content-type"] || "application/json";
        if (got.status === 200 && body.length > 0) {
          if (jsonCache.size >= SEARCH_CACHE_MAX) {
            jsonCache.delete(jsonCache.keys().next().value);
          }
          jsonCache.set(cacheKey, { body, contentType, exp: Date.now() + SEARCH_CACHE_TTL_MS });
        }
        return { status: got.status, contentType, body };
      })().finally(() => inFlightJson.delete(cacheKey));
      inFlightJson.set(cacheKey, job);
    }

    const result = await job;
    if (result.error) return sendJson(res, result.status, { error: result.error });
    res.writeHead(result.status, {
      "content-type": result.contentType,
      "content-length": result.body.length,
    });
    res.end(result.body);
  }

  async function requestUpstream(targetUrl, { headers, timeoutMs }) {
    const attempts = Math.min(Math.max(pool.size, 1), 3);
    for (let attempt = 0; attempt < attempts; attempt++) {
      const slot = pool.pick();
      if (!slot) {
        log("all addresses resting", targetUrl.pathname);
        return { kind: "resting" };
      }
      let opened;
      try {
        opened = await openUpstream(targetUrl, { headers, agent: slot.agent, timeoutMs });
      } catch (err) {
        pool.rest(slot, DEFAULT_REST_MS, String(err?.message ?? err).slice(0, 80));
        continue;
      }
      const { upReq, upRes } = opened;
      const status = upRes.statusCode ?? 502;
      if (status === 429) {
        upRes.resume();
        pool.rest(slot, retryAfterMs(upRes.headers, DEFAULT_REST_MS), "http 429");
        continue;
      }
      if (status === 403 || status >= 500) {
        upRes.resume();
        pool.rest(slot, DEFAULT_REST_MS, `http ${status}`);
        continue;
      }
      return { kind: "ok", upReq, upRes, slot, status };
    }
    return { kind: "failed" };
  }

  /** Starts (or joins) ONE single un-ranged upstream GET for `id`, writing the
   * track progressively to disk so callers can read byte ranges as they arrive
   * and all future reads/seeks hit local disk with 0 upstream requests. */
  async function startTrackDownload(id) {
    const existing = inFlightDownloads.get(id);
    if (existing) return existing;

    const job = (async () => {
      const target = new URL(`${upstreamBase}/track/${id}`);
      const got = await requestUpstream(target, {
        headers: {},
        timeoutMs: STREAM_HEADER_TIMEOUT_MS,
      });
      if (got.kind === "resting") return { kind: "error", status: 503, message: "All egress addresses are resting" };
      if (got.kind === "failed") return { kind: "error", status: 502, message: "Upstream request failed across egress addresses" };

      const { upReq, upRes, status } = got;
      if (status !== 200) {
        upRes.resume();
        return { kind: "error", status, message: `Upstream returned ${status}` };
      }

      const hdrs = audioResponseHeaders(upRes.headers);
      const total = Number(hdrs["content-length"]);
      if (!Number.isSafeInteger(total) || total <= 0) {
        upRes.resume();
        return { kind: "error", status: 502, message: "Upstream missing content-length" };
      }

      const finalPath = path.join(cacheDir, `${id}.flac`);
      const tmpPath = path.join(cacheDir, `${id}.flac.tmp.${process.pid}.${++tmpSeq}`);
      const writeFd = await fsp.open(tmpPath, "w");

      const dl = {
        kind: "downloading",
        id,
        path: tmpPath,
        finalPath,
        total,
        contentType: hdrs["content-type"],
        written: 0,
        done: false,
        error: null,
        waiters: new Set(),
        wake() {
          for (const fn of dl.waiters) fn();
          dl.waiters.clear();
        },
        wait() {
          if (dl.done) return Promise.resolve();
          return new Promise((resolve) => dl.waiters.add(resolve));
        },
      };

      // Pump the single upstream response straight to disk in the background so
      // clients can start reading byte 0 immediately without waiting for the
      // full 40 MB file.
      (async () => {
        let idleTimer = null;
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            upReq.destroy(new Error("upstream body idle timeout"));
          }, STREAM_IDLE_TIMEOUT_MS);
        };
        resetIdle();
        try {
          for await (const chunk of upRes) {
            resetIdle();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (buf.length === 0) continue;
            await writeFd.write(buf);
            dl.written += buf.length;
            dl.wake();
          }
          if (dl.written !== total) {
            throw new Error(`truncated download (${dl.written}/${total})`);
          }
          await writeFd.close();
          await fsp.rename(tmpPath, finalPath);
          dl.path = finalPath;
          dl.done = true;
          dl.wake();
        } catch (err) {
          dl.error = err;
          dl.done = true;
          await writeFd.close().catch(() => {});
          await fsp.unlink(tmpPath).catch(() => {});
          dl.wake();
          log("download failed", `id=${id}`, String(err?.message ?? err).slice(0, 100));
        } finally {
          if (idleTimer) clearTimeout(idleTimer);
          inFlightDownloads.delete(id);
        }
      })();

      return dl;
    })();

    inFlightDownloads.set(id, job);
    const result = await job;
    if (result.kind !== "downloading") {
      inFlightDownloads.delete(id);
    }
    return result;
  }

  async function serveCompleteFile(req, res, filePath, st) {
    if (Date.now() - st.atimeMs >= TOUCH_AFTER_MS) {
      fsp.utimes(filePath, new Date(), st.mtime).catch(() => {});
    }
    const range = parseRange(req.headers.range, st.size);
    if (!range) {
      res.writeHead(416, { "content-range": `bytes */${st.size}` });
      res.end();
      return;
    }
    const headers = {
      "content-type": "audio/flac",
      "accept-ranges": "bytes",
      "content-length": String(range.end - range.start + 1),
      "cache-control": "public, max-age=31536000, immutable",
    };
    if (range.partial) {
      headers["content-range"] = `bytes ${range.start}-${range.end}/${st.size}`;
    }
    res.writeHead(range.partial ? 206 : 200, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { start: range.start, end: range.end });
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.writableEnded) res.destroy();
    });
    stream.pipe(res);
  }

  async function serveInFlightDownload(req, res, dl) {
    const range = parseRange(req.headers.range, dl.total);
    if (!range) {
      res.writeHead(416, { "content-range": `bytes */${dl.total}` });
      res.end();
      return;
    }

    let readFd;
    try {
      readFd = await fsp.open(dl.path, "r");
    } catch {
      try {
        readFd = await fsp.open(dl.finalPath, "r");
      } catch {
        return sendJson(res, 502, { error: "Download buffer unavailable" });
      }
    }

    let clientClosed = false;
    res.on("close", () => {
      clientClosed = true;
    });

    const headers = {
      "content-type": dl.contentType || "audio/flac",
      "accept-ranges": "bytes",
      "content-length": String(range.end - range.start + 1),
      "cache-control": "public, max-age=31536000, immutable",
    };
    if (range.partial) {
      headers["content-range"] = `bytes ${range.start}-${range.end}/${dl.total}`;
    }
    res.writeHead(range.partial ? 206 : 200, headers);
    if (req.method === "HEAD") {
      await readFd.close().catch(() => {});
      res.end();
      return;
    }

    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    let pos = range.start;
    try {
      while (pos <= range.end && !clientClosed && !res.destroyed) {
        if (dl.written <= pos) {
          if (dl.done) break;
          await dl.wait();
          continue;
        }
        const want = Math.min(buf.length, range.end - pos + 1, dl.written - pos);
        const { bytesRead } = await readFd.read(buf, 0, want, pos);
        if (bytesRead <= 0) {
          if (dl.done) break;
          await dl.wait();
          continue;
        }
        const ok = await writeWithBackpressure(res, buf.subarray(0, bytesRead));
        if (!ok) break;
        pos += bytesRead;
      }
      if (pos > range.end && !res.destroyed && !res.writableEnded) {
        res.end();
      } else if (!res.destroyed && !res.writableEnded) {
        res.destroy();
      }
    } finally {
      await readFd.close().catch(() => {});
    }
  }

  const server = http.createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, { error: "Method not allowed" });
    }
    let parsed;
    try {
      parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return sendJson(res, 400, { error: "Malformed request URL" });
    }

    if (parsed.pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        ...pool.stats(),
        cacheHits,
        cacheMisses,
        inFlight: inFlightDownloads.size,
      });
    }

    if (
      parsed.pathname === "/search" ||
      parsed.pathname === "/search/tracks" ||
      parsed.pathname === "/search/releases" ||
      parsed.pathname === "/search/artists"
    ) {
      const q = (parsed.searchParams.get("q") ?? "").trim().slice(0, 200);
      if (!q) return sendJson(res, 400, { error: "Missing q" });
      const target = new URL(`${upstreamBase}${parsed.pathname}`);
      target.searchParams.set("q", q);
      let limitKey = "";
      if (parsed.pathname !== "/search" || parsed.searchParams.has("limit")) {
        const rawLimit = Number(parsed.searchParams.get("limit"));
        const defaultLimit = parsed.pathname === "/search/tracks" ? 6 : 20;
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(30, Math.floor(rawLimit))) : defaultLimit;
        target.searchParams.set("limit", String(limit));
        limitKey = `|${limit}`;
      }
      const cacheKey = `${parsed.pathname}|${q.toLowerCase()}${limitKey}`;
      await proxyCachedJson(res, cacheKey, target);
      return;
    }

    const catalogIdMatch = /^\/(artists|releases)\/(\d{1,24})$/.exec(parsed.pathname);
    if (catalogIdMatch && TRACK_ID_RE.test(catalogIdMatch[2])) {
      const kind = catalogIdMatch[1];
      const id = catalogIdMatch[2];
      const target = new URL(`${upstreamBase}/${kind}/${id}`);
      await proxyCachedJson(res, `/${kind}/${id}`, target);
      return;
    }

    const trackMatch = /^\/track\/(\d{1,24})$/.exec(parsed.pathname);
    if (trackMatch && TRACK_ID_RE.test(trackMatch[1])) {
      const id = trackMatch[1];
      const finalPath = path.join(cacheDir, `${id}.flac`);
      const st = await fsp.stat(finalPath).catch(() => null);
      if (st && st.isFile() && st.size > 0) {
        cacheHits++;
        await serveCompleteFile(req, res, finalPath, st);
        return;
      }

      cacheMisses++;
      const dl = await startTrackDownload(id);
      if (dl.kind === "error") {
        return sendJson(res, dl.status, { error: dl.message });
      }
      await serveInFlightDownload(req, res, dl);
      return;
    }

    const coverMatch = /^\/proxy\/mi\/([^/]+)$/.exec(parsed.pathname);
    if (coverMatch && COVER_FILE_RE.test(coverMatch[1]) && !coverMatch[1].includes("..")) {
      const target = new URL(`${upstreamBase}/proxy/mi/${coverMatch[1]}`);
      const got = await requestUpstream(target, {
        headers: { accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
        timeoutMs: COVER_TIMEOUT_MS,
      });
      if (got.kind === "resting") return sendJson(res, 503, { error: "All egress addresses are resting" });
      if (got.kind === "failed") return sendJson(res, 502, { error: "Upstream cover fetch failed" });
      const outHeaders = {
        "content-type": got.upRes.headers["content-type"] || "image/jpeg",
        "cache-control": "public, max-age=604800, immutable",
      };
      if (got.upRes.headers["content-length"]) outHeaders["content-length"] = got.upRes.headers["content-length"];
      res.writeHead(got.status, outHeaders);
      res.on("close", () => {
        got.upReq.destroy();
        got.upRes.destroy();
      });
      got.upRes.pipe(res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  server.on("close", () => pool.destroy());
  return { server, pool };
}

const selfPath = fileURLToPath(import.meta.url);
if ([process.argv[1], process.env.pm_exec_path].some((p) => p && path.resolve(p) === selfPath)) {
  try {
    process.loadEnvFile?.();
  } catch {
    // No .env in cwd; rely on process environment.
  }
  const port = Number(process.env.MUSIC_EGRESS_PORT) || 7011;
  const upstream = (process.env.MUSIC_EGRESS_UPSTREAM || "").trim();
  if (!upstream) {
    console.error("[music-egress] MUSIC_EGRESS_UPSTREAM is required in environment / .env");
    process.exit(1);
  }
  const cacheDir = (process.env.MUSIC_EGRESS_CACHE_DIR || "").trim() || path.resolve(process.cwd(), "server/data/monochrome-cache");
  const addresses = [
    ...new Set(
      (process.env.MUSIC_EGRESS_IPS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const { server } = createMusicEgressServer({ upstream, addresses, cacheDir });
  server.listen(port, "127.0.0.1", () => {
    console.log(
      new Date().toISOString(),
      "[music-egress]",
      `listening on 127.0.0.1:${port}`,
      `upstream=${upstream}`,
      `addresses=${addresses.length}`,
      `cacheDir=${cacheDir}`,
    );
  });
}
