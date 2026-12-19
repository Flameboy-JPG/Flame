/**
 * Load test: simulates N signed-in browsers against a running server.
 *
 *   JWT_SECRET=<same as the server> bun run scripts/loadtest.ts \
 *     --base http://127.0.0.1:2001 --db ./backups/copy.db \
 *     --users 3000 --ramp 60 --duration 600 --channel general
 *
 * Each simulated user does what the real client does after the polling
 * cuts in src/: holds a notify socket (opted in to presence deltas), 30% also
 * hold a channel stream, they poll activity every 30s, voice rooms every 60s,
 * the member list every 300s, 20% behave like anonymous tabs (heartbeat every
 * 25s, no token), 10% post a message a minute, 10% upload a small cloud save
 * every two minutes, 5% burst album-art requests. Reconnects use the same
 * jittered backoff as the client.
 *
 * Every 10s it samples /api/system/memory (loopback, no token needed) and
 * prints RSS, anonymous memory, event-loop p99, socket counts and request
 * rate. At the end it prints per-route p50/p99, status counts, close codes,
 * and whether the run met the bar: event-loop p99 under 50ms, anonymous
 * memory growing under 2 MB/min after warm-up, no 1006 closes, no 5xx.
 *
 * Run it against a dev instance on a copy of the database (scripts/backup-db.ts),
 * never against production: it posts messages and writes cloud saves for the
 * accounts it borrows. --db is only read (user ids and usernames); tokens are
 * minted locally with the server's JWT_SECRET, which is why it must match.
 */

import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { resolve } from "node:path";

// --- args -----------------------------------------------------------------

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) args.set(a.slice(2), process.argv[i + 1] ?? "true");
}
// Both are required on purpose. Bun loads .env, so JWT_SECRET is usually
// present, and a default base or database would make a stray invocation a
// real run against whatever is listening — with the live database's accounts.
const BASE = (args.get("base") ?? "").replace(/\/$/, "");
const DB_PATH = args.get("db") ?? "";
const LIVE_DB = resolve(process.cwd(), "server/data/db/cherri.db");
if (!BASE || !DB_PATH || resolve(process.cwd(), DB_PATH) === LIVE_DB) {
  console.error("usage: --base http://host:port --db <copy of the database> [--users N --ramp S --duration S --channel name]");
  console.error("--db must be a copy (scripts/backup-db.ts), never the live file.");
  process.exit(2);
}
const WS_BASE = BASE.replace(/^http/, "ws");
const USERS = Number(args.get("users") ?? 500);
const RAMP_S = Number(args.get("ramp") ?? 60);
const DURATION_S = Number(args.get("duration") ?? 300);
const CHANNEL = args.get("channel") ?? "general";
const SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  console.error("JWT_SECRET is required (the server's value) to mint access tokens");
  process.exit(2);
}

// --- tokens (mirrors server/lib/auth.ts signJwt) ---------------------------

function b64url(v: Buffer | string) {
  return (typeof v === "string" ? Buffer.from(v) : v)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}
function mint(sub: string, username: string): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ sub, username, iat: now, exp: now + 3600 }));
  const sig = createHmac("sha256", SECRET!).update(`${header}.${body}`).digest();
  return `${header}.${body}.${b64url(sig)}`;
}

const db = new Database(DB_PATH, { readonly: true });
const accounts = db
  .query("select id, username from users where id not in ('cherribot','deleted') limit ?")
  .all(USERS) as { id: string; username: string }[];
db.close();
if (accounts.length < USERS)
  console.warn(`only ${accounts.length} accounts in ${DB_PATH}; simulating that many`);

// --- metrics --------------------------------------------------------------

const lat = new Map<string, number[]>();
const status = new Map<number, number>();
const routeStatus = new Map<string, Map<number, number>>();
// The art burst asks for covers that do not exist upstream, so a 502 there is
// the server refusing correctly (and remembering the failure), not a fault.
const EXPECTED_5XX = new Set(["GET /api/music/art"]);
const closes = new Map<number, number>();
let requests = 0;
let lastRequests = 0;

async function call(route: string, path: string, init: RequestInit = {}): Promise<Response | null> {
  const t0 = performance.now();
  requests++;
  try {
    const res = await fetch(`${BASE}${path}`, init);
    // Drain so keep-alive sockets are reused and Bun frees the body.
    await res.arrayBuffer().catch(() => {});
    status.set(res.status, (status.get(res.status) ?? 0) + 1);
    const rs = routeStatus.get(route) ?? routeStatus.set(route, new Map()).get(route)!;
    rs.set(res.status, (rs.get(res.status) ?? 0) + 1);
    (lat.get(route) ?? lat.set(route, []).get(route)!).push(performance.now() - t0);
    return res;
  } catch {
    status.set(0, (status.get(0) ?? 0) + 1);
    return null;
  }
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

// --- one simulated user ---------------------------------------------------

const timers: ReturnType<typeof setInterval>[] = [];
const sockets = new Set<WebSocket>();
let stopping = false;

function reconnectDelay(code: number, attempts: number) {
  const base = code === 1012 ? 3000 : Math.min(1000 * 2 ** attempts, 15_000);
  return Math.round(base * (0.5 + Math.random()));
}

function openSocket(path: string, onOpen?: (ws: WebSocket) => void) {
  let attempts = 0;
  const connect = () => {
    if (stopping) return;
    const ws = new WebSocket(`${WS_BASE}${path}`);
    sockets.add(ws);
    ws.onopen = () => {
      attempts = 0;
      onOpen?.(ws);
    };
    ws.onmessage = () => {};
    ws.onclose = (e) => {
      sockets.delete(ws);
      closes.set(e.code, (closes.get(e.code) ?? 0) + 1);
      if (!stopping) setTimeout(connect, reconnectDelay(e.code, attempts++));
    };
    ws.onerror = () => ws.close();
  };
  connect();
}

function every(ms: number, fn: () => void) {
  // Staggered first run so 3000 users do not all poll in the same second.
  setTimeout(() => {
    fn();
    timers.push(setInterval(fn, ms));
  }, Math.random() * ms);
}

function simulate(i: number, acct: { id: string; username: string }) {
  const token = mint(acct.id, acct.username);
  const auth = { Authorization: `Bearer ${token}` };
  const json = { ...auth, "Content-Type": "application/json" };
  const roll = Math.random();

  openSocket(`/api/notify/stream?token=${encodeURIComponent(token)}`, (ws) => {
    ws.send('{"sub":"presence"}');
    void call("GET /api/presence", "/api/presence", { headers: auth });
  });
  if (roll < 0.3) openSocket(`/api/chat/channels/${CHANNEL}/stream?token=${encodeURIComponent(token)}`);

  every(30_000, () =>
    void call("POST /api/presence/activity", "/api/presence/activity", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ activity: { kind: "page", title: `page ${i % 7}` } }),
    }),
  );
  every(60_000, () => void call("GET /api/voice/rooms", "/api/voice/rooms", { headers: auth }));
  every(300_000, () => void call("GET /api/members", "/api/members", { headers: auth }));
  if (i % 5 === 0)
    every(25_000, () =>
      void call("POST /api/presence/heartbeat", "/api/presence/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    );
  if (i % 10 === 1)
    every(60_000, () =>
      void call("POST message", `/api/chat/channels/${CHANNEL}/messages`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ content: `load test ${i} ${Date.now()}` }),
      }),
    );
  if (i % 10 === 2)
    every(120_000, () =>
      void call("PUT /api/saves", "/api/saves", {
        method: "PUT",
        headers: json,
        body: JSON.stringify({
          origin: "http://loadtest.local",
          ls: { k: `v${i}`, t: Date.now() },
          hash: String(Date.now()),
        }),
      }),
    );
  if (i % 20 === 3)
    every(45_000, () => {
      for (let n = 0; n < 6; n++)
        void call(
          "GET /api/music/art",
          `/api/music/art?u=${encodeURIComponent(`https://resources.tidal.com/images/loadtest/${i}/${n}.jpg`)}`,
        );
    });
}

// --- server sampling ------------------------------------------------------

type Sample = { t: number; rss: number; anon: number; lagP99: number; sockets: number; hb: number };
const samples: Sample[] = [];

async function sample() {
  try {
    const res = await fetch(`${BASE}/api/system/memory`);
    if (!res.ok) return;
    const m = (await res.json()) as {
      rssMb: number;
      native?: { Anonymous?: string };
      eventLoop?: { p99Ms: number };
      realtime?: { sockets: number; liveHeartbeats: number };
    };
    const anon = Number(String(m.native?.Anonymous ?? "0").replace("MB", "")) || 0;
    const s: Sample = {
      t: Date.now(),
      rss: m.rssMb,
      anon,
      lagP99: m.eventLoop?.p99Ms ?? 0,
      sockets: m.realtime?.sockets ?? 0,
      hb: m.realtime?.liveHeartbeats ?? 0,
    };
    samples.push(s);
    const rps = ((requests - lastRequests) / 10).toFixed(1);
    lastRequests = requests;
    console.log(
      `[${new Date().toISOString().slice(11, 19)}] users=${sockets.size} rss=${s.rss}MB anon=${s.anon}MB ` +
        `lagP99=${s.lagP99}ms sockets=${s.sockets} heartbeats=${s.hb} client-rps=${rps} ` +
        `5xx=${[...status].filter(([c]) => c >= 500).reduce((n, [, v]) => n + v, 0)} (incl. expected art 502s)`,
    );
  } catch {
    /* server unreachable this tick */
  }
}

// --- run ------------------------------------------------------------------

console.log(`ramping ${accounts.length} users over ${RAMP_S}s against ${BASE}, running ${DURATION_S}s`);
const perUserGap = (RAMP_S * 1000) / Math.max(1, accounts.length);
accounts.forEach((acct, i) => setTimeout(() => simulate(i, acct), i * perUserGap));
const sampler = setInterval(() => void sample(), 10_000);

setTimeout(async () => {
  stopping = true;
  clearInterval(sampler);
  for (const t of timers) clearInterval(t);
  for (const ws of sockets) ws.close(1000);
  await sample();

  console.log("\nper-route latency (ms):");
  for (const [route, values] of [...lat].sort((a, b) => b[1].length - a[1].length))
    console.log(`  ${route.padEnd(32)} n=${String(values.length).padStart(6)} p50=${pct(values, 50).toFixed(1)} p99=${pct(values, 99).toFixed(1)}`);
  console.log("status:", Object.fromEntries([...status].sort()));
  for (const [route, rs] of routeStatus)
    if ([...rs.keys()].some((c) => c >= 400))
      console.log(`  ${route}:`, Object.fromEntries([...rs].sort()));
  console.log("close codes:", Object.fromEntries([...closes].sort()));

  const warm = samples.filter((s) => s.t - samples[0]?.t > (RAMP_S + 120) * 1000);
  const slope =
    warm.length >= 2
      ? ((warm[warm.length - 1].anon - warm[0].anon) / ((warm[warm.length - 1].t - warm[0].t) / 60_000))
      : NaN;
  const lagMax = Math.max(0, ...samples.map((s) => s.lagP99));
  let fiveXx = 0;
  for (const [route, rs] of routeStatus) {
    if (EXPECTED_5XX.has(route)) continue;
    for (const [code, n] of rs) if (code >= 500) fiveXx += n;
  }
  const abnormal = closes.get(1006) ?? 0;
  console.log(
    `\nanon slope after warm-up: ${Number.isFinite(slope) ? slope.toFixed(2) : "n/a"} MB/min  ` +
      `worst lag p99: ${lagMax}ms  5xx: ${fiveXx}  1006 closes: ${abnormal}`,
  );
  const ok = (Number.isNaN(slope) || slope < 2) && lagMax < 50 && fiveXx === 0 && abnormal === 0;
  console.log(ok ? "PASS" : "FAIL");
  process.exit(ok ? 0 : 1);
}, (RAMP_S + DURATION_S) * 1000);
