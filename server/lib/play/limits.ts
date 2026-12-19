// In-memory counts for what the route rate limits can't see. Guests defeat a per-identity
// limit on their own, because /api/device/hello mints a new id per call, so creating,
// joining and holding sockets are also counted per address. Generous, since a school is
// one address.
export const SOCKETS_PER_IDENTITY = 4;
export const SOCKETS_PER_ADDRESS = 300;
export const JOINS_PER_ADDRESS_PER_MINUTE = 240;
// Cards one account may have CherriBot post in #playables: a public match started, or a
// code room's thread opened. One a minute is faster than any real game fills and ends.
// ponytail: per process, so each server process that takes these routes allows this many.
export const CARDS_PER_WINDOW = 5;
export const CARD_WINDOW_MS = 5 * 60_000;

const KEYS_MAX = 20_000;
const windows = new Map<string, { start: number; n: number }>();

/** Counts one hit; true once `key` is over `max` for the window. */
export function overWindow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  let hit = windows.get(key);
  if (!hit || now - hit.start >= windowMs) {
    // ponytail: more live keys than this in a window is beyond what a per-address count
    // can stop anyway; starting over keeps memory flat.
    if (windows.size >= KEYS_MAX) windows.clear();
    hit = { start: now, n: 0 };
    windows.set(key, hit);
  }
  hit.n++;
  return hit.n > max;
}

/** For tests, which start more matches in a second than any window allows. */
export const forgetWindows = () => windows.clear();

const socketCounts = new Map<string, number>();

/** Takes a socket slot for both keys, or nothing at all when either is full. Pair a
 * true answer with releaseSocket. */
export function takeSocket(identity: string, address: string): boolean {
  const a = `i:${identity}`;
  const b = `a:${address}`;
  if ((socketCounts.get(a) ?? 0) >= SOCKETS_PER_IDENTITY) return false;
  if ((socketCounts.get(b) ?? 0) >= SOCKETS_PER_ADDRESS) return false;
  socketCounts.set(a, (socketCounts.get(a) ?? 0) + 1);
  socketCounts.set(b, (socketCounts.get(b) ?? 0) + 1);
  return true;
}

export function releaseSocket(identity: string, address: string): void {
  for (const key of [`i:${identity}`, `a:${address}`]) {
    const n = (socketCounts.get(key) ?? 0) - 1;
    if (n > 0) socketCounts.set(key, n);
    else socketCounts.delete(key);
  }
}
