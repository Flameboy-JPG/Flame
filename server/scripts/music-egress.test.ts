import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  audioResponseHeaders,
  createEgressPool,
  createMusicEgressServer,
  retryAfterMs,
} from "./music-egress.mjs";

describe("music-egress helpers", () => {
  test("retryAfterMs parses numeric and HTTP-date values with clamping", () => {
    expect(retryAfterMs({}, 60_000)).toBe(60_000);
    expect(retryAfterMs({ "retry-after": "2" }, 60_000)).toBe(5_000);
    expect(retryAfterMs({ "retry-after": "45" }, 60_000)).toBe(45_000);
    expect(retryAfterMs({ "retry-after": "900" }, 60_000)).toBe(300_000);
    const now = () => Date.UTC(2026, 10, 29, 7, 0, 0);
    expect(retryAfterMs({ "retry-after": "Sun, 29 Nov 2026 07:01:30 GMT" }, 60_000, now)).toBe(90_000);
  });

  test("audioResponseHeaders promotes application/octet-stream to audio/flac", () => {
    const out = audioResponseHeaders({
      "content-type": "application/octet-stream",
      "content-range": "bytes 0-15/4000",
      "content-length": "16",
      "accept-ranges": "bytes",
      "x-ignored": "no",
    });
    expect(out).toEqual({
      "content-type": "audio/flac",
      "content-range": "bytes 0-15/4000",
      "content-length": "16",
      "accept-ranges": "bytes",
    });
    expect(audioResponseHeaders({ "content-type": "audio/mp4" })["content-type"]).toBe("audio/mp4");
  });

  test("createEgressPool rotates round-robin and rests failed addresses", () => {
    let t = 1_000;
    const pool = createEgressPool(["10.0.0.1", "10.0.0.2", "10.0.0.3"], {
      isHttps: false,
      now: () => t,
    });
    try {
      const a = pool.pick()!;
      const b = pool.pick()!;
      const c = pool.pick()!;
      expect([a.address, b.address, c.address]).toEqual(["10.0.0.1", "10.0.0.2", "10.0.0.3"]);

      pool.rest(b, 30_000, "http 429");
      expect(pool.stats()).toEqual({
        addresses: 3,
        resting: 1,
        counts: { "10.0.0.1": 1, "10.0.0.2": 1, "10.0.0.3": 1 },
      });

      const d = pool.pick()!;
      const e = pool.pick()!;
      expect([d.address, e.address]).toEqual(["10.0.0.1", "10.0.0.3"]);

      t += 31_000;
      expect(pool.stats().resting).toBe(0);
    } finally {
      pool.destroy();
    }
  });
});

describe("createMusicEgressServer", () => {
  let upstream: http.Server;
  let proxy: http.Server;
  let proxyBase = "";
  let cacheDir = "";
  let failOnce = false;
  let upstreamTrackHits = 0;
  let upstreamSearchHits = 0;
  let upstreamCatalogHits = 0;
  const payload = Buffer.concat([Buffer.from("fLaC"), Buffer.alloc(64 * 1024, 0xab)]);

  beforeAll(async () => {
    cacheDir = await fsp.mkdtemp(path.join(os.tmpdir(), "music-egress-test-"));
    upstream = http.createServer((req, res) => {
      if (failOnce) {
        failOnce = false;
        res.writeHead(429, { "retry-after": "30" });
        res.end("slow down");
        return;
      }
      if (req.url?.startsWith("/search/tracks")) {
        upstreamSearchHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ tracks: [{ trackId: "154014286732070912" }] }));
        return;
      }
      if (req.url?.startsWith("/search/releases")) {
        upstreamCatalogHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ releases: [{ releaseId: "155084592875835392", title: "DOA" }] }));
        return;
      }
      if (req.url?.startsWith("/search/artists")) {
        upstreamCatalogHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ artists: [{ artistId: "153247029261242368", name: "ericdoa" }] }));
        return;
      }
      if (req.url === "/artists/153247029261242368") {
        upstreamCatalogHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ artistId: "153247029261242368", name: "ericdoa", releases: [] }));
        return;
      }
      if (req.url === "/releases/155084592875835392") {
        upstreamCatalogHits++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ releaseId: "155084592875835392", title: "DOA", tracks: [] }));
        return;
      }
      if (req.url === "/track/154014286732070912") {
        upstreamTrackHits++;
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(payload.length),
          "accept-ranges": "bytes",
        });
        // Drip in two chunks to exercise progressive streaming.
        const mid = Math.floor(payload.length / 2);
        res.write(payload.subarray(0, mid));
        setTimeout(() => res.end(payload.subarray(mid)), 20);
        return;
      }
      if (req.url === "/proxy/mi/cover-1.jpg") {
        res.writeHead(200, { "content-type": "image/jpeg", "content-length": "4" });
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const upAddr = upstream.address() as { port: number };

    const built = createMusicEgressServer({
      upstream: `http://127.0.0.1:${upAddr.port}`,
      addresses: ["127.0.0.1", "127.0.0.1"],
      cacheDir,
      log: () => {},
    });
    proxy = built.server;
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    const pAddr = proxy.address() as { port: number };
    proxyBase = `http://127.0.0.1:${pAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => proxy.close(() => r()));
    await new Promise<void>((r) => upstream.close(() => r()));
    await fsp.rm(cacheDir, { recursive: true, force: true });
  });

  test("caches searches, downloads each track in ONE upstream GET across many ranges, retries 429, and rejects unknown paths", async () => {
    failOnce = true;
    const s1 = await fetch(`${proxyBase}/search/tracks?q=blinding+lights&limit=2`);
    expect(s1.status).toBe(200);
    expect(await s1.json()).toEqual({ tracks: [{ trackId: "154014286732070912" }] });
    const s2 = await fetch(`${proxyBase}/search/tracks?q=blinding+lights&limit=2`);
    expect(s2.status).toBe(200);
    expect(upstreamSearchHits).toBe(1);

    // Concurrent small probe + full read + subsequent range read must produce ONE upstream GET total.
    const [probe, full] = await Promise.all([
      fetch(`${proxyBase}/track/154014286732070912`, { headers: { range: "bytes=0-3" } }),
      fetch(`${proxyBase}/track/154014286732070912`),
    ]);
    expect(probe.status).toBe(206);
    expect(probe.headers.get("content-type")).toBe("audio/flac");
    expect(probe.headers.get("content-range")).toBe(`bytes 0-3/${payload.length}`);
    expect(await probe.text()).toBe("fLaC");

    expect(full.status).toBe(200);
    expect(Buffer.compare(Buffer.from(await full.arrayBuffer()), payload)).toBe(0);

    // Second request after download finishes comes straight from disk cache.
    const tail = await fetch(`${proxyBase}/track/154014286732070912`, {
      headers: { range: `bytes=${payload.length - 16}-` },
    });
    expect(tail.status).toBe(206);
    expect(Buffer.compare(Buffer.from(await tail.arrayBuffer()), payload.subarray(payload.length - 16))).toBe(0);
    expect(upstreamTrackHits).toBe(1);

    expect((await fetch(`${proxyBase}/track/not-a-number`)).status).toBe(404);
    expect((await fetch(`${proxyBase}/artists/not-a-number`)).status).toBe(404);
    expect((await fetch(`${proxyBase}/releases/not-a-number`)).status).toBe(404);
    expect((await fetch(`${proxyBase}/anything-else`)).status).toBe(404);

    // Catalog JSON routes cache and coalesce repeated lookups.
    const [r1, r2] = await Promise.all([
      fetch(`${proxyBase}/search/releases?q=ericdoa&limit=10`),
      fetch(`${proxyBase}/search/releases?q=ericdoa&limit=10`),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(await r1.json()).toEqual({ releases: [{ releaseId: "155084592875835392", title: "DOA" }] });
    expect((await fetch(`${proxyBase}/search/artists?q=ericdoa&limit=5`)).status).toBe(200);
    expect((await fetch(`${proxyBase}/artists/153247029261242368`)).status).toBe(200);
    expect((await fetch(`${proxyBase}/artists/153247029261242368`)).status).toBe(200);
    expect((await fetch(`${proxyBase}/releases/155084592875835392`)).status).toBe(200);
    expect((await fetch(`${proxyBase}/releases/155084592875835392`)).status).toBe(200);
    expect(upstreamCatalogHits).toBe(4);

    const cover = await fetch(`${proxyBase}/proxy/mi/cover-1.jpg`);
    expect(cover.status).toBe(200);
    expect(cover.headers.get("content-type")).toBe("image/jpeg");
    expect((await cover.arrayBuffer()).byteLength).toBe(4);
    expect((await fetch(`${proxyBase}/proxy/mi/..%2Fsecret.jpg`)).status).toBe(404);

    const health = await fetch(`${proxyBase}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, addresses: 2, cacheHits: 1 });
  });
});
