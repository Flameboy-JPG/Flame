/**
 * Event-loop lag sampler, surfaced by /api/system/memory.
 *
 * bun:sqlite is synchronous, so every query runs on the main thread and the
 * only symptom of "too many queries per request" is that timers fire late.
 * Nothing else here measures that: hit counts and RSS both look healthy while
 * every response waits behind someone else's SELECT.
 *
 * Bun does not implement perf_hooks.monitorEventLoopDelay, so this is the
 * portable equivalent: schedule a timer every INTERVAL_MS and record how late
 * it actually ran. A 60-second ring keeps the numbers current without
 * allocating per sample.
 */

const INTERVAL_MS = 100;
const RING_SIZE = 600;

const ring = new Float32Array(RING_SIZE);
let filled = 0;
let cursor = 0;
let timer: ReturnType<typeof setInterval> | null = null;

export function recordLagSample(lagMs: number): void {
  ring[cursor] = lagMs;
  cursor = (cursor + 1) % RING_SIZE;
  if (filled < RING_SIZE) filled++;
}

/** Nearest-rank percentile over an ascending array; 0 for an empty one. */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

export function eventLoopLagStats() {
  const sorted = Float32Array.from(ring.subarray(0, filled)).sort();
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    samples: filled,
    p50Ms: round(percentile(sorted, 50)),
    p99Ms: round(percentile(sorted, 99)),
    maxMs: round(sorted.length ? sorted[sorted.length - 1] : 0),
  };
}

export function startEventLoopLagSampler(): void {
  if (timer) return;
  let expected = performance.now() + INTERVAL_MS;
  timer = setInterval(() => {
    const now = performance.now();
    recordLagSample(Math.max(0, now - expected));
    expected = now + INTERVAL_MS;
  }, INTERVAL_MS);
  // Diagnostics must never be the reason the process stays alive.
  timer.unref?.();
}

/** Test hook: drop every sample so a test starts from a known state. */
export function resetEventLoopLag(): void {
  filled = 0;
  cursor = 0;
}
