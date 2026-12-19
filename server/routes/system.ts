import { FastifyInstance } from "fastify";
import { readFileSync } from "fs";
import { db } from "../data/db";
import { sql } from "drizzle-orm";
import { getUserFromAccessToken, siteProof } from "../lib/auth";
import { isOwner } from "../lib/permissions";
import { realtimeStats } from "../lib/realtime";
import { activityStats } from "../lib/activityPresence";
import { partyStats } from "../lib/parties";
import { voiceStats } from "../lib/voicePresence";
import { contentFilterStats } from "../lib/contentFilterAi";
import { cachedIpVerdict, intelligenceStats } from "../lib/intelligence";
import { musicStats } from "./music";
import { ytmStats } from "../lib/ytm";
import { requestStats } from "../lib/requestStats";
import { eventLoopLagStats } from "../lib/eventLoopLag";
import { userCacheStats } from "../lib/userCache";
import { artCacheStats } from "../lib/artCache";
import { realClientIp } from "../lib/request-ip";
import { SITE_PROOF_NONCE } from "../lib/linkAllow";

const bootedAt = Date.now();

export async function systemRoutes(fastify: FastifyInstance) {
    /**
     * Memory diagnostics. Owner-only.
     *
     * The split between heapUsed and external/arrayBuffers is the whole point:
     * a growing JS heap means objects are being retained (a cache or a map
     * that never evicts), while growing external memory means native buffers
     * — sockets, streams, image decoding — are the ones piling up. Guessing
     * between those two costs hours; measuring costs one request.
     */
    fastify.get("/api/system/memory", async (req, reply) => {
      // Loopback needs no token: during an incident, fetching a session token
      // out of a browser is friction you do not want, and anything that can
      // already reach localhost on this box can read the process anyway.
      const local =
        req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
      if (!local) {
        const me = await getUserFromAccessToken(req);
        if (!me || !(await isOwner(me)))
          return reply.status(404).send({ error: "Not found" });
      }

      // ?gc=1 forces a full collection and reports RSS either side of it.
      //
      // This distinguishes the two remaining possibilities, which need
      // completely different fixes and which RSS alone cannot tell apart:
      // if a synchronous full GC releases hundreds of MB, the memory was
      // reachable JS all along and `heapUsed` is under-reporting it. If it
      // frees nothing, the memory is genuinely native and no amount of
      // chasing JS references will help.
      const wantGc = (req.query as { gc?: string }).gc === "1";
      let gcFreedMb: number | null = null;
      if (wantGc) {
        const before = process.memoryUsage().rss;
        try {
          (globalThis as { Bun?: { gc(sync: boolean): void } }).Bun?.gc(true);
        } catch {
          /* not bun, or gc unavailable */
        }
        gcFreedMb =
          Math.round(((before - process.memoryUsage().rss) / 1024 / 1024) * 10) /
          10;
      }

      const m = process.memoryUsage();
      const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;

      // RSS minus heap minus tracked externals is 5.9GB of native memory the
      // JS heap census cannot see. /proc tells us which native region holds it
      // — Anonymous (malloc/JSC arena, sockets) vs File vs Swap — which is the
      // difference between a library leak and allocator hoarding. Cheap enough
      // to include every call.
      const native: Record<string, string> = {};
      try {
        for (const line of readFileSync("/proc/self/status", "utf-8").split("\n")) {
          // Threads is not a kB field, but it belongs here: VmStk covers only
          // the main thread's stack, so every other thread's 8MB stack lands in
          // anonymous RSS and shows up in none of the Vm* numbers. Without this
          // line a thread leak is unfalsifiable from these diagnostics.
          const threads = line.match(/^Threads:\s+(\d+)$/);
          if (threads) native["Threads"] = threads[1];
          const m2 = line.match(/^(VmPeak|VmSize|VmRSS|VmData|VmStk|VmSwap|VmHWM):\s+(\d+)\s*kB$/);
          if (m2) native[m2[1]] = `${Math.round((Number(m2[2]) / 1024) * 10) / 10}MB`;
        }
        for (const line of readFileSync("/proc/self/smaps_rollup", "utf-8").split("\n")) {
          const m2 = line.match(/^(Rss|Pss|Shared_Clean|Shared_Dirty|Private_Clean|Private_Dirty|Anonymous|Swap|Locked):\s+(\d+)\s*kB$/);
          if (m2) native[m2[1]] = `${Math.round((Number(m2[2]) / 1024) * 10) / 10}MB`;
        }
      } catch {
        /* non-Linux, or no /proc */
      }

      return reply.send({
        uptimeSec: Math.floor((Date.now() - bootedAt) / 1000),
        gcFreedMb,
        rssMb: mb(m.rss),
        heapUsedMb: mb(m.heapUsed),
        heapTotalMb: mb(m.heapTotal),
        externalMb: mb(m.external),
        arrayBuffersMb: mb(m.arrayBuffers ?? 0),
        native,
        realtime: realtimeStats(),
        caches: {
          user: userCacheStats(),
          art: artCacheStats(),
          activity: activityStats(),
          party: partyStats(),
          voice: voiceStats(),
          contentFilter: contentFilterStats(),
          intelligence: intelligenceStats(),
        },
        musicStreams: musicStats(),
        ytDlp: ytmStats(),
        requests: requestStats(),
        eventLoop: eventLoopLagStats(),
      });
    });

    /**
     * JS heap census. Owner-only / loopback, same gate as /api/system/memory.
     *
     * process.memoryUsage() cannot be trusted here — it has reported heapUsed
     * (51MB) larger than heapTotal (39MB), which is impossible, so any
     * conclusion drawn from those fields is worthless. Bun.gc(true) freeing
     * nothing is also not proof that JS is innocent: a collector can reclaim
     * millions of objects while the allocator holds the pages, leaving RSS
     * flat.
     *
     * A snapshot counts actual live objects by class. If something in JS is
     * retaining, one class sits at an absurd count and names itself.
     */
    fastify.get("/api/system/heap", async (req, reply) => {
      const local =
        req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
      if (!local) {
        const me = await getUserFromAccessToken(req);
        if (!me || !(await isOwner(me)))
          return reply.status(404).send({ error: "Not found" });
      }

      const gen = (globalThis as {
        Bun?: { generateHeapSnapshot?: () => unknown };
      }).Bun?.generateHeapSnapshot;
      if (!gen) return reply.status(501).send({ error: "Not supported" });

      const snap = gen() as {
        nodes?: number[];
        nodeClassNames?: string[];
      };
      const nodes = snap?.nodes;
      const names = snap?.nodeClassNames;
      if (!Array.isArray(nodes) || !Array.isArray(names)) {
        return reply.status(500).send({ error: "Unexpected snapshot shape" });
      }

      // The node array is flat with a fixed stride; the layout has changed
      // between versions, so infer it rather than hardcoding. The right stride
      // is the one where every class index lands inside nodeClassNames.
      let stride = 0;
      for (const candidate of [4, 5, 6, 3]) {
        if (nodes.length % candidate !== 0) continue;
        let ok = true;
        for (let i = 0; i < nodes.length && ok; i += candidate * 97) {
          const idx = nodes[i + 2];
          if (!Number.isInteger(idx) || idx < 0 || idx >= names.length) ok = false;
        }
        if (ok) { stride = candidate; break; }
      }
      if (!stride) return reply.status(500).send({ error: "Could not infer stride" });

      const count = new Map<string, number>();
      const bytes = new Map<string, number>();
      for (let i = 0; i + stride <= nodes.length; i += stride) {
        const cls = names[nodes[i + 2]] ?? "?";
        count.set(cls, (count.get(cls) ?? 0) + 1);
        bytes.set(cls, (bytes.get(cls) ?? 0) + (nodes[i + 1] || 0));
      }

      const top = [...count.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25)
        .map(([cls, n]) => ({
          cls,
          count: n,
          mb: Math.round(((bytes.get(cls) ?? 0) / 1024 / 1024) * 10) / 10,
        }));

      return reply.send({
        totalObjects: nodes.length / stride,
        stride,
        rssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        top,
      });
    });

    /**
     * Top /proc/self/smaps mappings by RSS, so the native growth can be named:
     * a several-GB `[anon]` block is the allocator/JSC arena, a `.so` mapping
     * is a native library, and a file-backed mapping points at a data file.
     * Same loopback/owner gate as the memory endpoint.
     */
    fastify.get("/api/system/smaps", async (req, reply) => {
      const local =
        req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
      if (!local) {
        const me = await getUserFromAccessToken(req);
        if (!me || !(await isOwner(me)))
          return reply.status(404).send({ error: "Not found" });
      }
      const rssMb = Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
      const top: { addr: string; rssKb: number; label: string }[] = [];
      try {
        const raw = readFileSync("/proc/self/smaps", "utf-8");
        let addr = "";
        let rssKb = 0;
        let label = "";
        const flush = () => {
          if (addr && rssKb > 0) top.push({ addr, rssKb, label });
          addr = ""; rssKb = 0; label = "";
        };
        for (const line of raw.split("\n")) {
          if (/^[0-9a-f]+-[0-9a-f]+/.test(line)) {
            flush();
            const sp = line.indexOf(" ");
            addr = line.slice(0, sp);
            label = line.slice(sp + 1).trim();
          } else {
            const m2 = line.match(/^Rss:\s+(\d+)\s+kB$/);
            if (m2) rssKb += Number(m2[1]);
          }
        }
        flush();
        top.sort((a, b) => b.rssKb - a.rssKb);
      } catch {
        return reply.code(501).send({ error: "No /proc/self/smaps" });
      }
      return reply.send({
        rssMb,
        top: top.slice(0, 12).map((m) => ({
          label: m.label,
          rssMb: Math.round((m.rssKb / 1024) * 10) / 10,
        })),
      });
    });

    fastify.get(
      "/api/health",
      { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
      async (_req, res) => {
        let dbOk = false;
        try {
          await db.run(sql`SELECT 1`);
          dbOk = true;
        } catch {
          dbOk = false;
        }
        const status = dbOk ? "ok" : "degraded";
        res
          .code(dbOk ? 200 : 503)
          .header("access-control-allow-origin", "*")
          .header("cache-control", "no-store")
          .type("application/json")
          .send({
            status,
            db: dbOk,
            uptimeSec: Math.floor((Date.now() - bootedAt) / 1000),
          });
      },
    );
    // Asked by the link rule of another process (or this one) about a linked
    // host, to learn whether that host fronts this backend: see
    // answersAsBackend() in lib/linkAllow.ts. Plain text, and no-store because
    // the fern.best zone caches every GET.
    fastify.get("/api/site/proof", (req, res) => {
      const nonce = String((req.query as { n?: unknown })?.n ?? "");
      res.header("cache-control", "no-store");
      if (!SITE_PROOF_NONCE.test(nonce)) return res.code(400).send({ error: "Bad nonce" });
      return res.type("text/plain").send(siteProof(nonce));
    });
    // What portable builds probe to pick a backend out of their pool
    // (src/lib/api-origin.ts expects exactly {ok:true}). No hand-set CORS
    // header, unlike the pings below: a backend that does not allow the
    // page's origin must look unreachable, or the probe would settle on a
    // host whose every real request then fails.
    fastify.get("/api/ping", (_req, res) => {
      res.header("cache-control", "no-store");
      res.send({ ok: true });
    });
    fastify.get("/api/system/ping", (req, res) => {
      res.code(200);
      res.type("text/plain");
      res.header("access-control-allow-origin", "*");
      res.send("server OK");
    });
    fastify.get("/api/server/ping", (req, res) => {
      res.code(200);
      res.type("text/plain");
      res.header("access-control-allow-origin", "*");
      res.send("server OK");
    });
    fastify.get("/api/system/ip", (req, res) => {
      const ip = realClientIp(req);
      res.code(200);
      res.type("application/json");
      res.header("access-control-allow-origin", "*");
      res.send({ ip: ip });
    });
    // Where the visitor is, for the ad script: src/lib/externals.ts hands it
    // over as window.__GEO__ in place of the vendor's geo.js, whose host is
    // gone. Cloudflare's headers first; without them only what the IP cache
    // already knows about the address, because a live lookup per visitor
    // would spend the daily lookups on ads. no-store: the fern.best zone caches every GET,
    // and one visitor's country would be handed to everyone.
    fastify.get("/api/geo", async (req, res) => {
      res.header("cache-control", "no-store");
      const cf = String(req.headers["cf-ipcountry"] ?? "").trim().toUpperCase();
      // XX is Cloudflare's "unknown"; T1 (Tor) already fails the pattern.
      if (COUNTRY.test(cf) && cf !== "XX") {
        return { country: cf, state: String(req.headers["cf-region-code"] ?? "").trim().slice(0, GEO_STATE_MAX) };
      }
      const known = await cachedIpVerdict(realClientIp(req));
      const country = known?.country?.toUpperCase() ?? "";
      if (!COUNTRY.test(country)) return { country: null, state: "" };
      return { country, state: (known?.region ?? "").slice(0, GEO_STATE_MAX) };
    });
}

const COUNTRY = /^[A-Z]{2}$/;
export const GEO_STATE_MAX = 64;