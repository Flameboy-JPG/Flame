import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import rateLimit from "@fastify/rate-limit";
import sharp from "sharp";
import path from "node:path";
import { realClientIp } from "./lib/request-ip";
import { parseCorsOrigins } from "./lib/corsOrigins";
import { getTokenFromHeader, requireSecret, tokenSubject, viewAsRefused } from "./lib/auth";
import { installErrorHandling } from "./lib/errors";
import { logViewAsRequest } from "./lib/viewAsLog";
import {
  recordRequest,
  recordStatus,
  recordTiming,
  startRequest,
  endRequest,
  registerRoute,
  recordRouteHit,
  loadRouteHits,
  saveRouteHits,
} from "./lib/requestStats";
import { startEventLoopLagSampler } from "./lib/eventLoopLag";
import { closeAllSockets } from "./lib/realtime";
import { startSessionSweep } from "./lib/sessionSweep";
import { startDeletionSweep } from "./lib/accountDeletion";
import {
  flushUserActivity,
  logRequest,
  stampOnlineLastSeen,
  startUserActivityLog,
} from "./lib/userActivity";
import { startCacheSweep } from "./lib/cacheSweep";
import { artCacheDir } from "./lib/artCache";
import { r2 } from "./lib/r2";
import { ytmCacheDir } from "./lib/ytm";
import { sqlite } from "./data/db";
import { startRssWatchdog } from "./lib/rssWatchdog";
import { ensureDeletedUser } from "./lib/retireUser";
import { ensureCherribot } from "./lib/cherribot";
import { runMigrations } from "./db/migrate";
import { startRiskTimers } from "./lib/intelligence";



sharp.cache(false);
sharp.concurrency(1);
import { authRoutes } from "./routes/auth";
import { usersRoutes } from "./routes/users";
import { musicRoutes } from "./routes/music";
import { aiRoutes } from "./routes/ai";
import { systemRoutes } from "./routes/system";
import { suggestRoutes } from "./routes/suggest";
import { malqRoutes } from "./routes/malq";
import { chatRoutes } from "./routes/chat";
import { friendsRoutes } from "./routes/friends";
import { blocksRoutes } from "./routes/blocks";
import { rolesRoutes } from "./routes/roles";
import { customBadgesRoutes } from "./routes/customBadges";
import { heartbeatRoutes, presenceRoutes } from "./routes/presence";
import { startPresenceRelay } from "./lib/presenceRelay";
import { pushRoutes } from "./routes/push";
import { moderationRoutes } from "./routes/moderation";
import { riskRoutes } from "./routes/risk";
import { giphyRoutes } from "./routes/giphy";
import { linkCheckRoutes } from "./routes/linkcheck";
import { checkRoutes } from "./routes/check";
import { netDiagRoutes } from "./routes/netdiag";
import { checks } from "./lib/check";
import { pollRoutes } from "./routes/polls";
import { playlistsRoutes } from "./routes/playlists";
import { partyRoutes } from "./routes/party";
import { tasteRoutes } from "./routes/taste";
import { aiMusicRoutes } from "./routes/aiMusic";
import { savesRoutes } from "./routes/saves";
import { emulatorRoutes } from "./routes/emulator";
import { extensionRoutes } from "./routes/extensions";
import { voiceRoutes } from "./routes/voice";
import { shopRoutes } from "./routes/shop";
import { billingRoutes } from "./routes/billing";
import { gmshelfRoutes } from "./routes/gmshelf";
import { fruitRoutes } from "./routes/fruit";
import { trustRoutes } from "./routes/trust";
import { casinoRoutes, startCasino } from "./routes/casino";
import { leaderboardRoutes } from "./routes/leaderboard";
import { playRoutes, startPlay } from "./routes/play";
import { releaseRoutes } from "./routes/release";
import { dmFlagsRoutes } from "./routes/dmFlags";
import { dmsRoutes, startDmJobs } from "./routes/dms";

// trustProxy: Caddy fronts us on loopback, so without this every request looks
// like it came from 127.0.0.1 and all anonymous users share one AI usage bucket.
//
// disableRequestLogging matters more than the log level. At info, Fastify emits
// two ~2KB JSON lines per request including the full URL, and the busiest
// endpoint (/api/presence/activity) carries 40+ UUIDs in its query string. At
// production request rates that was writing 11MB of stdout every few minutes
// through pm2's pipe — pure allocation churn for logs nobody reads. Errors and
// warnings still come through, and requestStats() replaces the volume view.
const fastify = Fastify({
  logger: { level: "warn" },
  disableRequestLogging: true,
  trustProxy: "loopback",
});
installErrorHandling(fastify);

function routeKeyOf(req: { routeOptions?: { url?: string }; url: string }) {
  // Bucket by route pattern where fastify knows it, else raw pathname. Never
  // the query string — that is what made the old log lines kilobytes each.
  return (
    (req.routeOptions?.url as string | undefined) ??
    (req.url.split("?")[0] || "/")
  );
}

// Hit counts plus an in-flight gauge. The RSS-sampling hooks that used to live
// here read process.memoryUsage() twice per request and kept two more maps;
// they were there to hunt a leak and cost more than they were worth once they
// had answered.
//
// A request that is started and never finished is invisible to a hit counter,
// which is why 4,681 leaked Socket/_Reply sets sat in the heap census unnoticed
// while every route looked healthy. Pair each start with an end so
// /api/system/memory can name the route whose requests never complete.
//
// onResponse covers the normal path. A client that vanishes mid-response does
// not always reach it, so the raw close events backstop it; endRequest is a
// map delete and is safe to call twice. Both raw objects are watched because
// under Bun only the *request* emits 'close' when the peer aborts — the
// response stays silent — and a typeahead that cancels the previous request
// on every keystroke was leaving thousands of phantom in-flight entries.
// Every route enters the saved hit counts at zero as it is registered, so one
// nobody calls is listed rather than missing. HEAD and OPTIONS are fastify's
// own companions to a route, not something a caller was written against.
fastify.addHook("onRoute", (route) => {
  for (const method of [route.method].flat()) {
    if (method !== "HEAD" && method !== "OPTIONS") registerRoute(method, route.url);
  }
});

fastify.addHook("onRequest", async (req, reply) => {
  const key = routeKeyOf(req);
  recordRequest(key);
  recordRouteHit(req.method, req.routeOptions?.url);
  const id = startRequest(key);
  (req as unknown as { __statId?: number }).__statId = id;
  if (id) {
    reply.raw.on("close", () => endRequest(id));
    req.raw.on("close", () => endRequest(id));
  }
});

// The few calls a view-as window may not make (see viewAsRefused).
fastify.addHook("onRequest", async (req, reply) => {
  if (viewAsRefused(req)) return reply.status(403).send({ error: "Not from a view-as window" });
});

// What it sends besides reads, for the owners' log. Not on media, which keeps
// out of the database (music pings are all a window sends it anyway).
if (process.env.ROLE !== "media") {
  fastify.addHook("onResponse", async (req, reply) => logViewAsRequest(req, reply.statusCode));
}

fastify.addHook("onResponse", async (req, reply) => {
  endRequest((req as unknown as { __statId?: number }).__statId ?? 0);
  recordTiming(routeKeyOf(req), reply.elapsedTime);
  recordStatus(reply.statusCode);
  logRequest(req, reply.statusCode);
});

// One entrypoint, three pm2 apps in prod (ecosystem.config.cjs). Caddy sends
// /api/music/* and /api/suggest to ROLE=media. Thousands of in-flight art,
// stream and search fetches shared the chat process's single thread, kept it
// from ever reaching its timers (fired 30-80 s late on 2026-10-02) and so
// broke every timeout, heartbeat and presence flush in chat. Unset (dev)
// serves everything from one process.
//
// ROLE=api takes the busy routes that keep nothing in this process: ping, geo,
// device hello, equipped and CORS preflights, 37% of chat's requests at the
// 2026-11-04 peak, when chat's thread ran out at 473 req/s and ping took 11 s.
// A route may move here only if it needs neither chat's sockets nor its
// memory. A release manifest does not qualify: a publish tells open tabs over
// chat's sockets, and each process holds its own copy.
// Since 2026-11-13 it also takes the presence heartbeat (72% of chat's requests
// at that day's peak; chat hears who was seen through lib/presenceRelay.ts)
// and cloud saves. There can be more than one worker: each holds nothing.
const role = process.env.ROLE;

// One file per role: the two pm2 apps are separate processes and would
// overwrite each other's counts in a shared one. Per port for the api role,
// which runs as more than one process.
const ROUTE_HITS_FILE = path.join(
  process.cwd(),
  "server",
  "data",
  `route-hits${role ? `-${role}` : ""}${role === "api" ? `-${process.env.BACKEND_PORT ?? ""}` : ""}.json`,
);

async function startServer() {
  // Schema work stays with one process: two booting together race on the
  // write lock, and this connection has no busy_timeout. Media never reads
  // the database.
  if (role !== "media" && role !== "api") {
    await runMigrations();
    // Created up front rather than on first deletion, so nobody can register
    // the name in the meantime and leave the placeholder unable to exist.
    await ensureDeletedUser();
    // Same reasoning: the bot's username is only reserved while its row exists.
    await ensureCherribot();
  }
  await fastify.register(cookie, {
    secret: requireSecret("COOKIE_SECRET", "cherri_cookie_secret_placeholder"),
  });

  // The SVG build is served from a CDN, so its page origin is not ours and the
  // browser blocks every /api response unless we opt that origin in. Unset
  // CORS_ORIGINS keeps the old same-origin-only behaviour, so this is inert on
  // the main deploy. Comma-separated list of full origins, e.g.
  // CORS_ORIGINS=https://cdn.jsdelivr.net,https://cherri.b-cdn.net
  //
  // Deliberately no credentials:true. Client auth is a Bearer token out of
  // localStorage (src/pages/Login.tsx stores `session_token`), which travels on
  // the Authorization header and needs no cookie. Allowing credentials here
  // would only matter for the refresh cookie, which the SPA never reads, and
  // would force us to reflect origins exactly rather than fail closed.
  // Entries may be patterns ("https://*.s3.amazonaws.com") or "@s3" for every
  // S3 URL shape — see lib/corsOrigins.ts. @fastify/cors takes RegExps as-is.
  const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
  if (corsOrigins.length) {
    await fastify.register(cors, {
      origin: corsOrigins,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      credentials: false,
      maxAge: 86400,
    });
    console.log(`[cors] allowing cross-origin API access from: ${corsOrigins.join(", ")}`);
  }
  await fastify.register(multipart, {
    limits: {
      fileSize: 15 * 1024 * 1024,
    },
  });
  
  
  // `ws` accepts 100 MiB frames by default. The receiver allocates a complete
  // (and, when compression is negotiated, potentially inflated) message before
  // a route's `message` handler runs, so the allocation is native memory and
  // never appears in Bun's JS heap figures. None of our websocket protocols
  // need anywhere near that much.
  // Keep a deliberately generous 1 MiB ceiling and disable compression, which
  // otherwise adds a native zlib allocation per connection for tiny presence
  // and notification frames.
  await fastify.register(websocket, {
    options: {
      maxPayload: 1 * 1024 * 1024,
      perMessageDeflate: false,
    },
  });
  // Keyed by user when the request carries a valid access token, by IP
  // otherwise. A school is one IP: keyed purely by address, twenty signed-in
  // pupils' background traffic hit the old 300/min ceiling and every one of
  // them saw 429s. Anonymous traffic still shares the per-IP bucket.
  await fastify.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: "1 minute",
    keyGenerator: (req) => {
      // Websocket upgrades carry the token in the query string, not a header;
      // without this every socket a NAT reconnects after a restart counted
      // against one address.
      const raw =
        getTokenFromHeader(req.headers.authorization as string | undefined) ??
        (req.query as { token?: string } | undefined)?.token ??
        null;
      const sub = tokenSubject(raw);
      return sub ? `u:${sub}` : `ip:${realClientIp(req)}`;
    },
    // Loopback is us: health checks, /api/system/memory, and load probes run
    // from the box itself. Counting them against a user-facing budget meant a
    // diagnostic run could 429 itself and report nothing but the rate limiter.
    // Caddy sets the real client IP for anything external, so this cannot be
    // used to bypass the limit from outside. Entries are compared against the
    // generated key, hence the prefix.
    allowList: ["ip:127.0.0.1", "ip:::1", "ip:::ffff:127.0.0.1"],
  });

  // COOP only — no COEP, so the page is not cross-origin-isolated and the
  // emulator's WASM runs single-threaded. COEP used to be set here for
  // SharedArrayBuffer and was dropped when, by bisection, it turned out to
  // break a third-party games SDK we no longer load. It stays off until
  // isolation is re-tested on its own: require-corp also blocks every
  // cross-origin resource that does not opt in with CORP. The emulator
  // degrades rather than breaking: EJS_threads keys off
  // `typeof SharedArrayBuffer`, so the cores just run single-threaded, which
  // is only noticeable on n64/psx/nds.
  // Stamps defense-in-depth headers on every API response. The only HTML
  // served here is the games under /fruit/ (Caddy handles the shell), so
  // CSP/frame-src for the shell must be configured in Caddy — see the Caddyfile.
  //
  // Deliberately no X-Frame-Options: we want to be embeddable by anyone, and
  // the header has no "allow everyone" value — only DENY and SAMEORIGIN are
  // valid, so absent is the permissive state. It used to say ALLOW, which is
  // not a real value and which some browsers would have read as DENY.
  fastify.addHook("onSend", async (_req, reply) => {
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
  });

  if (role === "api") {
    // Only the plugins holding its routes, so a chat route sent here by mistake
    // is a 404 rather than an answer from this process's empty memory.
    fastify.register(authRoutes);
    fastify.register(systemRoutes);
    fastify.register(shopRoutes);
    // Who is online stays in chat's memory; the worker passes on who it saw.
    fastify.register(heartbeatRoutes);
    // Reads and writes its own rows only. 16 a second at the 2026-11-13 peak,
    // each a JSON body of about 226 KB parsed on whichever thread takes it.
    fastify.register(savesRoutes);
    // The browser check: signed tokens and its own database, nothing held here.
    fastify.register(checkRoutes);
    // Proxy error reports: counted in memory and logged, nothing stored.
    fastify.register(netDiagRoutes);
  } else {
    fastify.register(authRoutes);
    fastify.register(usersRoutes);
    if (role !== "chat") fastify.register(musicRoutes);
    if (role !== "chat") fastify.register(gmshelfRoutes);
    if (role !== "chat") fastify.register(fruitRoutes);
    fastify.register(aiRoutes);
    fastify.register(systemRoutes);
    if (role !== "chat") fastify.register(suggestRoutes);
    fastify.register(malqRoutes);
    fastify.register(chatRoutes);
    fastify.register(trustRoutes);
    fastify.register(friendsRoutes);
    fastify.register(blocksRoutes);
    fastify.register(rolesRoutes);
    fastify.register(customBadgesRoutes);
    fastify.register(presenceRoutes);
    fastify.register(pushRoutes);
    fastify.register(moderationRoutes);
    fastify.register(riskRoutes);
    fastify.register(giphyRoutes);
    fastify.register(linkCheckRoutes);
    fastify.register(checkRoutes);
    fastify.register(netDiagRoutes);
    fastify.register(pollRoutes);
    fastify.register(playlistsRoutes);
    fastify.register(partyRoutes);
    fastify.register(tasteRoutes);
    fastify.register(aiMusicRoutes);
    fastify.register(savesRoutes);
    fastify.register(emulatorRoutes);
    fastify.register(extensionRoutes);
    fastify.register(voiceRoutes);
    fastify.register(shopRoutes);
    fastify.register(billingRoutes);
    fastify.register(casinoRoutes);
    fastify.register(leaderboardRoutes);
    fastify.register(playRoutes);
    fastify.register(releaseRoutes);
    fastify.register(dmFlagsRoutes);
    fastify.register(dmsRoutes);
  }

  fastify.setNotFoundHandler((req, res) => {
    res
      .code(404)
      .send({
        error: `${req.url} was not found on this server. Check the spelling and try again.`,
      });
  });
  try {
    const usePort = Number(process.env.BACKEND_PORT) || 2001
    // In production Caddy proxies to us on the same box, so there is no reason
    // to accept connections from the internet directly -- doing so lets anyone
    // who finds the port skip Caddy and Cloudflare entirely, including the
    // forwarded-IP handling the rate limiter depends on. Dev still binds
    // broadly so phones on the LAN can reach it. Override with HOST if the
    // proxy ever lives somewhere else (a container, another machine).
    const useHost =
      process.env.HOST || (process.env.MODE === "PROD" ? "127.0.0.1" : "0.0.0.0");
    await fastify.listen({ port: usePort, host: useHost });
    // After listen: only then has every plugin registered its routes, and a
    // saved count is only added to a route that still exists.
    loadRouteHits(ROUTE_HITS_FILE);
    setInterval(() => saveRouteHits(ROUTE_HITS_FILE), 5 * 60_000).unref?.();
    startRssWatchdog();
    startEventLoopLagSampler();
    if (role === "api") startPresenceRelay();
    if (role !== "media" && role !== "api") {
      startSessionSweep();
      startDmJobs();
      // Chat only: crash rounds live in this process's memory, so a second process
      // sweeping would take another's live crash bets for orphans and refund them.
      void startCasino().catch((err) => console.error("[casino] failed to start", err));
      // Chat only too: its frames go to sockets held by this process.
      void startPlay().catch((err) => console.error("[play] failed to start", err));
      startDeletionSweep();
      startUserActivityLog();
      // Shared-network detection, the banned-name list, proxycheck's usage and the
      // 180-day risk_events prune: all read or write the database.
      startRiskTimers();
      // Checkpoints and planner statistics on their own thread and connection.
      // If it fails to start, wal_autocheckpoint (data/db.ts) still bounds the WAL.
      try {
        // Bun's Worker has unref (the DOM type doesn't say so): it must not hold shutdown open.
        const worker = new Worker(new URL("./lib/dbMaintenanceWorker.ts", import.meta.url));
        (worker as Worker & { unref?: () => void }).unref?.();
      } catch (err) {
        console.error("[db-maintenance] worker failed to start", err);
      }
    }
    // Disk caches had no eviction at all (34 GB of album art, 11 GB of audio).
    const gb = (v: string | undefined, dflt: number) => (Number(v) || dflt) * 1024 ** 3;
    const day = 24 * 60 * 60 * 1000;
    // With R2 behind it (lib/r2.ts) the disk only needs the covers people keep
    // opening. Without it, an evicted cover goes back to a provider that
    // rate-limits us, so the disk stays big.
    if (role !== "chat" && role !== "api") {
      startCacheSweep("art", artCacheDir(), { maxBytes: gb(process.env.ART_CACHE_MAX_GB, r2 ? 5 : 20), maxAgeMs: 60 * day });
      startCacheSweep("ytm", ytmCacheDir(), { maxBytes: gb(process.env.YTM_CACHE_MAX_GB, 8), maxAgeMs: 30 * day });
    }
    installShutdown();
    console.log(`Server spinning safely on http://${useHost}:${usePort}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

// pm2 sends SIGINT on reload/restart and SIGKILLs after kill_timeout. Without
// a handler every websocket died with 1006 and every client retried on the
// same schedule, so the new process booted into a reconnect storm. Closing
// with 1012 lets clients spread their reconnects (see src/lib/ws.ts), and the
// bounded fastify.close() keeps a wedged stream from holding the restart.
function installShutdown() {
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal}: closing sockets and draining`);
    saveRouteHits(ROUTE_HITS_FILE);
    void flushUserActivity().catch(() => {});
    // Last seen is otherwise only written when someone leaves, and a restart
    // ends everyone's visit without a leave.
    try {
      stampOnlineLastSeen();
    } catch (err) {
      console.error("[activity] last-seen stamp failed", err);
    }
    closeAllSockets(1012, "restart");
    const forced = setTimeout(() => process.exit(0), 8_000);
    forced.unref?.();
    fastify
      .close()
      .catch(() => {})
      .finally(() => {
        try {
          sqlite.exec("PRAGMA optimize");
        } catch {
          // Optimize is a hint; a failure here must not block the exit.
        }
        try {
          // Writes the checks still queued (they go out once a second, their
          // history every few). Not waited on: the forced exit above is the limit.
          void checks()?.close().catch(() => {});
        } catch {
          // The browsers they came from report again tomorrow.
        }
        process.exit(0);
      });
  };
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => shutdown(sig));
}

startServer();
