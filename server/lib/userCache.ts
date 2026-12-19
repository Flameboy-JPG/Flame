/**
 * Per-user memoization for the lookups every request repeats.
 *
 * bun:sqlite is synchronous, so a request that re-reads the same users row
 * three times and joins roles twice is three-plus-two stalls of the whole
 * process, not just of that request. At a few hundred requests per second
 * that was most of the main thread. The rows change rarely (a profile edit,
 * a role change, a ban), so a short TTL plus explicit invalidation on every
 * write path is enough: stale reads are bounded by TTL_MS even if a write
 * site is missed, and the write sites we know about drop the entry at once.
 *
 * Every cache registers itself here so one invalidateUser()/invalidateAll()
 * reaches all of them without this module importing any of their loaders
 * (which would make an import cycle with auth and permissions).
 *
 * A cache that only borrows the LRU (search results, resolved streams, message
 * counts) opts out with `keyedByUser = false`. It still shows up in the stats,
 * but a profile edit or a role change no longer empties it.
 */

export const DEFAULT_TTL_MS = 60_000;
export const DEFAULT_MAX = 10_000;

type Entry<T> = { at: number; value: T };

const registry = new Set<LruCache<unknown>>();
const perUser = new Set<LruCache<unknown>>();
const listeners = new Set<(userId: string | null) => void>();

export class LruCache<T> {
  private map = new Map<string, Entry<T>>();
  hits = 0;
  misses = 0;

  constructor(
    public readonly name: string,
    private readonly max = DEFAULT_MAX,
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly now: () => number = Date.now,
    keyedByUser = true,
  ) {
    registry.add(this as LruCache<unknown>);
    if (keyedByUser) perUser.add(this as LruCache<unknown>);
  }

  get(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) {
      this.misses++;
      return undefined;
    }
    if (this.now() - e.at > this.ttlMs) {
      this.map.delete(key);
      this.misses++;
      return undefined;
    }
    // Map iteration is insertion order, so re-inserting is the LRU touch.
    this.map.delete(key);
    this.map.set(key, e);
    this.hits++;
    return e.value;
  }

  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, { at: this.now(), value });
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  /** Returns the cached value or loads, stores and returns a fresh one. */
  async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const value = await load();
    this.set(key, value);
    return value;
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  /** Drops every expired entry. get() only notices one when it is asked for
   * again, so a member who left stayed in the map until 10,000 newer keys
   * pushed them out. */
  prune(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [key, e] of this.map) if (e.at < cutoff) this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }
}

// Without this the caches sat at their caps full of expired rows (7,179 briefs
// with 600 people online), all of it live objects the collector re-marks.
// ponytail: a full walk of every cache each minute; after the first pass that
// is only what the last TTL put in. Keep per-cache expiry order if it shows up.
const PRUNE_EVERY_MS = 60_000;
const pruneTimer = setInterval(() => {
  for (const c of registry) c.prune();
}, PRUNE_EVERY_MS);
pruneTimer.unref?.();

/** Drops every cached fact about one user. Call after any write to that user. */
export function invalidateUser(userId: string): void {
  for (const c of perUser) c.delete(userId);
  for (const fn of listeners) fn(userId);
}

/** Drops everything. For writes that change many users at once (a role edit). */
export function invalidateAll(): void {
  for (const c of perUser) c.clear();
  for (const fn of listeners) fn(null);
}

/** Lets derived snapshots (the member list) drop themselves on invalidation. */
export function onInvalidate(fn: (userId: string | null) => void): void {
  listeners.add(fn);
}

export function userCacheStats(): Record<string, { size: number; hits: number; misses: number }> {
  const out: Record<string, { size: number; hits: number; misses: number }> = {};
  for (const c of registry) out[c.name] = { size: c.size, hits: c.hits, misses: c.misses };
  return out;
}
