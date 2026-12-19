// Decides which music files are worth a copy in R2. Every PUT is a Class A
// operation, and copying each new cover and each yt-dlp download the moment it
// arrived spent most of them on things nobody asked for twice. A key earns its
// copy by being used `threshold` times; until then the disk cache and the
// original source are enough.
//
// Counts live in memory and start over on a restart. Losing them only delays a
// copy until the file is popular again, which is cheaper than writing a count
// to disk on every hit.

interface Entry {
  hits: number;
  last: number;
  /** Already in the store (pulled from it, or copied): never counted again. */
  kept: boolean;
}

export class HitCounter {
  private entries = new Map<string, Entry>();

  /**
   * @param threshold uses before `hit()` says to keep the key
   * @param max keys remembered; the least recently used one is dropped beyond it
   * @param minGapMs hits on one key closer together than this count once, so
   *   the range requests and seeks of a single play are not several plays
   */
  constructor(
    public threshold: number,
    private readonly max: number,
    public minGapMs = 0,
    public now: () => number = Date.now,
  ) {}

  /** Records a use. True exactly once per key: on the use that reaches the
   * threshold, unless the key is already marked kept. */
  hit(key: string): boolean {
    const t = this.now();
    let e = this.entries.get(key);
    if (e) {
      // Re-inserted so the map's order stays least-recently-used first.
      this.entries.delete(key);
    } else {
      e = { hits: 0, last: -Infinity, kept: false };
    }
    this.entries.set(key, e);
    this.trim();
    if (e.kept || t - e.last < this.minGapMs) return false;
    e.hits++;
    e.last = t;
    if (e.hits < this.threshold) return false;
    e.kept = true;
    return true;
  }

  /** The key is in the store already; `hit()` will not ask for it again. */
  markKept(key: string): void {
    const e = this.entries.get(key);
    if (e) e.kept = true;
    else {
      this.entries.set(key, { hits: 0, last: -Infinity, kept: true });
      this.trim();
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private trim() {
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/** A positive integer from the environment, or the fallback. */
export function envCount(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}
