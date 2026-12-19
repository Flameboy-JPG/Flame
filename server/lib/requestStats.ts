/**
 * Request-rate counters, surfaced by /api/system/memory.
 *
 * Lives in its own module rather than in index.ts so routes can read it
 * without importing the server entrypoint back into itself.
 *
 * Turning off per-request logging removed the only view of how much traffic
 * this server actually takes — which mattered, because the load turned out to
 * be self-inflicted by the frontend. Counting costs a couple of integer
 * increments per request and gives a real rate instead of one inferred from
 * log rotation timestamps.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";

const routeHits = new Map<string, number>();
let totalRequests = 0;

/**
 * In-flight requests, keyed by a monotonic id.
 *
 * Hit counts alone cannot tell "10,000 requests served" apart from "10,000
 * started and 300 that never finished" — which is exactly the distinction the
 * leak hunt needs. A heap census showed 4,681 live Socket/IncomingMessage/
 * _Reply sets against 43 real websockets, so ~2.4% of requests are never
 * released and their BufferLists retain native Buffers that `external` and
 * `arrayBuffers` both report as zero.
 *
 * This map deliberately stores ONLY a route string and a timestamp. Keying it
 * on the request object, or storing the object as a value, would pin the very
 * Sockets we are trying to catch and turn the diagnostic into a second leak.
 */
type LiveEntry = { route: string; at: number };
const live = new Map<number, LiveEntry>();
let nextId = 1;

/** Cap on distinct buckets, so an endpoint with unbounded paths can't turn
 * this diagnostic into its own slow leak. */
const MAX_ROUTES = 300;

/** Same reasoning for the in-flight map: if requests wedge faster than we can
 * report them, stop recording rather than growing without bound. Entries are
 * ~40 bytes, so this ceiling costs well under a megabyte even when saturated. */
const MAX_LIVE = 20_000;

export function recordRequest(routeKey: string): void {
  totalRequests++;
  const n = routeHits.get(routeKey);
  if (n !== undefined) routeHits.set(routeKey, n + 1);
  else if (routeHits.size < MAX_ROUTES) routeHits.set(routeKey, 1);
}

/** Returns the id to hand back to `endRequest`, or 0 when at capacity. */
export function startRequest(routeKey: string): number {
  if (live.size >= MAX_LIVE) return 0;
  const id = nextId++;
  live.set(id, { route: routeKey, at: Date.now() });
  return id;
}

export function endRequest(id: number): void {
  if (id) live.delete(id);
}

/**
 * Per-route latency reservoir. A hit count says how often a route runs; it
 * says nothing about the route that takes 400ms on the main thread and stalls
 * everything queued behind it. 256 fixed slots per route, overwritten in a
 * ring, so the memory cost is bounded and the numbers describe recent traffic
 * rather than the whole uptime.
 */
const TIMING_SLOTS = 256;
type Timing = { buf: Float32Array; n: number; i: number };
const timings = new Map<string, Timing>();

export function recordTiming(routeKey: string, ms: number): void {
  let t = timings.get(routeKey);
  if (!t) {
    if (timings.size >= MAX_ROUTES) return;
    t = { buf: new Float32Array(TIMING_SLOTS), n: 0, i: 0 };
    timings.set(routeKey, t);
  }
  t.buf[t.i] = ms;
  t.i = (t.i + 1) % TIMING_SLOTS;
  if (t.n < TIMING_SLOTS) t.n++;
}

/** Response status classes. 429s per route are the rate-limit tuning signal. */
const statusCounts = new Map<number, number>();

export function recordStatus(code: number): void {
  statusCounts.set(code, (statusCounts.get(code) ?? 0) + 1);
}

function pct(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[rank] * 10) / 10;
}

// --- Hit counts that outlive a restart ---------------------------------------
//
// The map above forgets everything when the process restarts and reports only
// its top 20, so "has anyone called this route in a week" had no answer:
// production restarts more often than that (deploys, the RSS watchdog). These
// are kept apart from it on purpose. They are keyed by method too, because an
// unused DELETE can sit on a URL whose GET is busy; every registered route
// starts at zero, so a route nobody calls is listed rather than absent; and
// only registered routes are counted, so junk URLs cannot grow the file.
const lifetimeHits = new Map<string, number>();
let lifetimeSince = new Date().toISOString();

const lifetimeKey = (method: string, url: string) => `${method.toUpperCase()} ${url}`;

export function registerRoute(method: string, url: string): void {
  const key = lifetimeKey(method, url);
  if (!lifetimeHits.has(key)) lifetimeHits.set(key, 0);
}

export function recordRouteHit(method: string, url: string | undefined): void {
  if (!url) return;
  const key = lifetimeKey(method, url);
  const n = lifetimeHits.get(key);
  if (n !== undefined) lifetimeHits.set(key, n + 1);
}

export function routeHitCounts(): { since: string; hits: Record<string, number> } {
  return { since: lifetimeSince, hits: Object.fromEntries(lifetimeHits) };
}

/** Adds a saved file's counts to this process's. A route that has since been
 * removed is dropped rather than carried forever. */
export function loadRouteHits(file: string): void {
  let saved: { since?: unknown; hits?: unknown };
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // No file yet, or a torn one: start counting from now.
    return;
  }
  if (typeof saved.since === "string" && saved.since < lifetimeSince) lifetimeSince = saved.since;
  if (!saved.hits || typeof saved.hits !== "object") return;
  for (const [key, n] of Object.entries(saved.hits as Record<string, unknown>)) {
    const cur = lifetimeHits.get(key);
    if (cur !== undefined && typeof n === "number" && n > 0) lifetimeHits.set(key, cur + n);
  }
}

/** Synchronous so the shutdown path can call it and know it landed; the file
 * is a few kilobytes. Written beside and renamed so a kill mid-write leaves
 * the previous copy. */
export function saveRouteHits(file: string): void {
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify(routeHitCounts()));
    renameSync(`${file}.tmp`, file);
  } catch (err) {
    console.error("[stats] route hit counts not saved", err);
  }
}

export function requestStats() {
  const top = [...routeHits.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([route, hits]) => ({ route, hits }));

  // Per-route in-flight counts plus the age of the oldest survivor. Age is
  // what separates a genuinely slow endpoint from a wedged one: a streaming
  // route legitimately holds requests for minutes, but nothing here should
  // still be open after an hour.
  const now = Date.now();
  const byRoute = new Map<string, { live: number; oldestSec: number }>();
  for (const { route, at } of live.values()) {
    const ageSec = Math.round((now - at) / 1000);
    const cur = byRoute.get(route);
    if (cur) {
      cur.live++;
      if (ageSec > cur.oldestSec) cur.oldestSec = ageSec;
    } else {
      byRoute.set(route, { live: 1, oldestSec: ageSec });
    }
  }

  const inFlight = [...byRoute.entries()]
    .sort((a, b) => b[1].live - a[1].live)
    .slice(0, 10)
    .map(([route, v]) => ({ route, live: v.live, oldestSec: v.oldestSec }));

  // Ranked by hits so the routes that matter most for throughput come first;
  // a slow route that is rarely called shows up in inFlight instead.
  const timing = top
    .map(({ route }) => ({ route, t: timings.get(route) }))
    .filter((x): x is { route: string; t: Timing } => x.t !== undefined)
    .map(({ route, t }) => {
      const sorted = Float32Array.from(t.buf.subarray(0, t.n)).sort();
      return { route, n: t.n, p50Ms: pct(sorted, 50), p99Ms: pct(sorted, 99) };
    });

  const status: Record<string, number> = {};
  for (const [code, n] of statusCounts) status[String(code)] = n;

  return {
    total: totalRequests,
    top,
    timing,
    status,
    liveTotal: live.size,
    atCapacity: live.size >= MAX_LIVE,
    inFlight,
  };
}
