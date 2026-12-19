/**
 * pm2 process definition for the Cherri backend.
 *
 *   pm2 start ecosystem.config.cjs     # first run
 *   pm2 reload v3                      # after a deploy
 *   pm2 save && pm2 startup            # survive a reboot (run once)
 *
 * `pm2 save` plus `pm2 startup` is the part people forget: without it the
 * process comes back after a crash but not after the VPS reboots.
 *
 * Secrets are deliberately NOT in this file -- it is committed. Put them in
 * the environment (see .env.example); the server refuses to boot in MODE=PROD
 * without JWT_SECRET and COOKIE_SECRET.
 */
// The bun the lockfile pins (package.json "bun"), not whichever one is first
// on PATH: Bun 1.3.12-1.3.14 starve timers under load (heartbeats, sweeps and
// flushes firing tens of seconds late), and 1.3.11 doesn't.
const BUN = __dirname + "/node_modules/.bin/bun";

const apps = [
    {
      name: "v3",
      script: "server/index.ts",
      interpreter: BUN,
      cwd: __dirname,

      // One process. The SQLite database is a single writer and the SSE/chat
      // state is in-process memory, so a second instance would split presence
      // and fight over the write lock rather than double throughput. Music is
      // the exception: it holds no chat state, so it runs as v3-media below.
      instances: 1,
      exec_mode: "fork",

      // pm2 injects its metrics agent into any app run through its Bun wrapper,
      // and the agent calls v8.getHeapStatistics() every 800 ms. Node answers
      // that cheaply; Bun walks every live object on the main thread. perf on
      // prod (2026-11-02) put it at 16% of this process and 46% of v3-media,
      // freezing them for up to 400 and 640 ms at a time. Nothing reads the
      // agent's metrics: /api/system/memory reports lag and memory itself.
      // pm2 reads this only when an app is created: delete it, then start it.
      pmx: false,

      env: {
        MODE: "PROD",
        BACKEND_PORT: 7001,
        ROLE: "chat",
        // Caddy proxies from the same host; see the bind comment in
        // server/index.ts. Set HOST here if the proxy moves off-box.
        //
        // The in-process watchdog (server/lib/rssWatchdog.ts) is the memory
        // ceiling that is meant to fire: it measures anonymous memory, not
        // RSS, so file-backed pages (SQLite mmap, the binary) do not count
        // against it. The box has 47GB and no swap. 1.5GB was sized for the
        // old 8GB box and, at ~1,300 sockets (2026-10-02), fired every 5-20
        // minutes; each exit dropped every socket into a reconnect storm.
        // 6GB fired on 2026-10-26: chat at 2,350 live connections mid-school
        // day, media after three days up. 10GB each still leaves both plus
        // Caddy's 24GB cap under the 47GB.
        RSS_LIMIT_MB: 10240,
        // Downloads now come through the Invidious instance's latest_version
        // stream, so yt-dlp here only copies bytes; the JS challenge solving
        // that pinned a core per run (and made 3 at once too many) happens on
        // the instance. At 2-3 slots the queue overflowed at lunchtime
        // (2026-09-29: ~640 "too many queued requests" in 30 min).
        YTM_MAX_CONCURRENT_DOWNLOADS: 6,
      },

      // Restart on crash, but stop trying if it is crash-looping on boot --
      // otherwise a bad deploy burns CPU restarting forever and the logs roll
      // over before anyone can read the actual error.
      autorestart: true,
      max_restarts: 10,
      min_uptime: "30s",
      restart_delay: 2000,

      // Uploads and decoration files live under the working directory, so
      // watching would restart the server every time someone changes an avatar.
      watch: false,

      // pm2 7 reads bun's RSS (older releases showed 0b, which is why this
      // used to be 600M and "never fired" -- once pm2 learned to read it, that
      // 600M restarted the server every 10-40 minutes under normal load and
      // dropped every websocket each time). This is a last resort above the
      // in-process watchdog, which exits at RSS_LIMIT_MB of anonymous memory.
      max_memory_restart: "12G",
      // The server closes its websockets with 1012 and drains on SIGINT; pm2's
      // default 1.6s is not enough for that before the SIGKILL.
      kill_timeout: 10000,

      error_file: "logs/v3-error.log",
      out_file: "logs/v3-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
    },

    // The yt-dlp SoundCloud resolver. Optional: if this isn't running, the
    // `scdlp` source is skipped cleanly rather than failing on every track.
    // Needs a yt-dlp binary at services/soundcloud-backend/yt-dlp (or on PATH)
    // -- it is not committed, because stale builds break as extractors change.
    {
      name: "sc",
      script: "services/soundcloud-backend/server.js",
      interpreter: "node",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",

      env: {
        PORT: 8081,
        // Loopback only; see the bind comment in server.js.
        SC_HOST: "127.0.0.1",
        // Cache lives outside /tmp so a reboot doesn't wipe it and so it is
        // not competing with whatever else uses tmpfs.
        SC_AUDIO_DIR: __dirname + "/services/soundcloud-backend/cache",
        SC_CACHE_MAX_MB: 2048,
        SC_CACHE_MAX_IDLE_MIN: 360,
      },

      autorestart: true,
      max_restarts: 10,
      min_uptime: "30s",
      restart_delay: 2000,
      watch: false,
      max_memory_restart: "400M",

      error_file: "logs/sc-error.log",
      out_file: "logs/sc-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
    },

    // Self-hosted temp-mail API (VillainsRule/malq) backing the Stratus/Raccoon
    // account pool in server/stratus/core.cjs. Bound to loopback in
    // services/malq/src/main.ts -- it has no auth of its own.
    {
      name: "malq",
      // Run Bun as the executable rather than as PM2's interpreter. PM2's Bun
      // process wrapper loads the target with require(), which cannot load
      // malq's async ESM entry point (it uses top-level await).
      script: BUN,
      args: ["src/main.ts"],
      interpreter: "none",
      cwd: __dirname + "/services/malq",
      instances: 1,
      exec_mode: "fork",

      autorestart: true,
      max_restarts: 10,
      min_uptime: "30s",
      restart_delay: 2000,
      // It has been exiting every two minutes, which passes min_uptime and so
      // never trips max_restarts. Back off instead of pinning a core on boots.
      exp_backoff_restart_delay: 10000,
      watch: false,
      max_memory_restart: "400M",

      error_file: "logs/malq-error.log",
      out_file: "logs/malq-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
    },
];

// /api/music/* and /api/suggest (Caddy sends them to 7002). Same code and
// limits as v3; see the ROLE comment in server/index.ts for why it is split.
const v3 = apps[0];
apps.splice(1, 0, {
  ...v3,
  name: "v3-media",
  env: { ...v3.env, BACKEND_PORT: 7002, ROLE: "media" },
  error_file: "logs/v3-media-error.log",
  out_file: "logs/v3-media-out.log",
});

// The stateless routes, off chat's thread. Caddy tries this first and falls
// back to chat, so this can restart at any time; see the ROLE comment in
// server/index.ts for which routes qualify. Start it after v3 on a deploy: it
// reads tables that v3 migrates.
apps.splice(2, 0, {
  ...v3,
  name: "v3-api",
  env: { ...v3.env, BACKEND_PORT: 7003, ROLE: "api" },
  error_file: "logs/v3-api-error.log",
  out_file: "logs/v3-api-out.log",
});

// A second worker, because the first was near its own ceiling once it took
// saves: Caddy sends the presence heartbeat here first (about 310 a second at
// the 2026-11-13 peak) and everything else to v3-api, each falling back to the
// other and then to chat.
apps.splice(3, 0, {
  ...v3,
  name: "v3-api-2",
  env: { ...v3.env, BACKEND_PORT: 7004, ROLE: "api" },
  error_file: "logs/v3-api-2-error.log",
  out_file: "logs/v3-api-2-out.log",
});

// Localhost rotating-egress forwarder for the env-configured track streamer
// (MUSIC_EGRESS_UPSTREAM). Runs under Node directly (no pm2 wrapper) because
// Bun ignores localAddress on outbound sockets; bound to 127.0.0.1 only.
apps.push({
  name: "v3-tracks-egress",
  script: "/usr/bin/node",
  args: ["server/scripts/music-egress.mjs"],
  interpreter: "none",
  cwd: __dirname,
  instances: 1,
  exec_mode: "fork",
  pmx: false,
  autorestart: true,
  max_restarts: 10,
  min_uptime: "30s",
  restart_delay: 2000,
  watch: false,
  max_memory_restart: "512M",
  error_file: "logs/v3-tracks-egress-error.log",
  out_file: "logs/v3-tracks-egress-out.log",
  merge_logs: true,
  log_date_format: "YYYY-MM-DD HH:mm:ss Z",
});

module.exports = { apps };
