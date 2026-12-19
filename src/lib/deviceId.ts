// The device id: one server-signed token per browser profile, kept in four
// places so clearing one of them (localStorage is the one people clear, and
// the one a settings reset or an old cloud-save restore rewrites) does not
// hand the browser a new identity. Every read and write is in its own guard:
// any of the four can be missing (http has no Cache Storage or locks, an
// opaque origin has neither IndexedDB nor caches) and the rest still work.
//
// On the app-shared list in vite.config.ts, so it may import nothing that is
// not on it.

import { apiOrigin, resolveApiBase } from "./api-origin";

export type DidState = { did: string; mask: number };

const KEY = "cherri_dev";
const HELLO_KEY = "cherri_dev_hello";
const FRESH_MS = 12 * 60 * 60_000;
// Long enough that a client shipped before the server route exists makes two
// requests an hour, not one per page.
const BACKOFF_MS = 30 * 60_000;
// With no id at all the browser has nothing to sign up as, so it asks again
// soon. A school's Chromebooks all open the site at 8am and are refused
// together; the jitter keeps them from all asking again in the same second.
const BACKOFF_NEW_MS = 2 * 60_000;
const JITTER = 0.3;
const STORE_MS = 1_500;
const HELLO_MS = 8_000;
const DID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[\w+/=-]{16,100}$/i;

/** localStorage's key count as this module loaded, before anything here wrote
 * one: a profile made a minute ago has almost none. -1 without storage. */
export const bootKeyCount = (() => {
  try {
    return localStorage.length;
  } catch {
    return -1;
  }
})();

export const isDid = (v: unknown): v is string => typeof v === "string" && DID.test(v);

/** When the server minted a token: a UUIDv7's first 48 bits, in ms. */
export const didTime = (did: string): number => parseInt(did.slice(0, 8) + did.slice(9, 13), 16);

// Strictly older: two tokens of the same millisecond keep the one already here.
const olderThan = (v: string, cur: string): boolean => !isDid(cur) || didTime(v) < didTime(cur);

/** Settles with `fallback` after `ms`. Rejections pass through. */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  // setTimeout reads Infinity as 0.
  if (!Number.isFinite(ms)) return p;
  return Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

export function whenIdle(fn: () => void, timeout = 5_000): void {
  try {
    if (typeof requestIdleCallback === "function") requestIdleCallback(fn, { timeout });
    else setTimeout(fn, 1_000);
  } catch {
    // no timers at all: nothing to schedule on
  }
}

/** 0 top level, 1 a frame of our own origin (the about:blank and blob cloaks),
 * 2 a frame of another site, where only a Partitioned cookie survives. */
export function frameKind(): 0 | 1 | 2 {
  try {
    if (window.top === window.self) return 0;
    // Reading a cross-origin location throws; that is the test.
    void window.top?.location.href;
    return 1;
  } catch {
    return 2;
  }
}

function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(KEY, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const req = run(db.transaction("kv", mode).objectStore("kv"));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (err) {
        reject(err);
      } finally {
        db.close();
      }
    };
  });
}

// Never fetched: Cache Storage keys on a URL, and nothing serves this one, so
// it cannot collide with a real response. Only http(s) URLs are accepted.
const cacheKey = () => new Request(location.origin + "/__k/d");
const hasCaches = () => typeof caches !== "undefined" && location.origin.startsWith("http");

function readCookie(): string {
  const hit = document.cookie.split(/;\s*/).find((c) => c.startsWith(KEY + "="));
  return hit ? decodeURIComponent(hit.slice(KEY.length + 1)) : "";
}

// Path=/ and not /api: a cookie scoped to /api is invisible to document.cookie
// on every page path, so the browser could never read it back. In a frame of
// another site only a Partitioned SameSite=None cookie is kept at all.
//
// Only on our own site. A portable copy runs on a shared origin
// (cdn.jsdelivr.net) whose cookies go to, and can be set by, every other page
// served from there.
function writeCookie(did: string): void {
  const api = apiOrigin();
  if (api && new URL(api).origin !== location.origin) return;
  const https = location.protocol === "https:";
  const scope = https && frameKind() === 2 ? "SameSite=None; Secure; Partitioned" : `SameSite=Lax${https ? "; Secure" : ""}`;
  document.cookie = `${KEY}=${encodeURIComponent(did)}; Path=/; Max-Age=34560000; ${scope}`;
}

// Bit i of the mask is store i.
const STORES: [read: () => string | Promise<string>, write: (did: string) => unknown][] = [
  [() => localStorage.getItem(KEY) ?? "", (did) => localStorage.setItem(KEY, did)],
  [
    () => idb("readonly", (s) => s.get("did")).then((v) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : "")),
    // Bytes, not a string: cloud save in builds from before the device keys
    // were excluded uploads every IndexedDB database, but skips binary values,
    // so a restore on another machine cannot copy this one's id there.
    (did) => idb("readwrite", (s) => s.put(new TextEncoder().encode(did), "did")),
  ],
  [
    async () => {
      if (!hasCaches()) return "";
      const hit = await (await caches.open(KEY)).match(cacheKey());
      return hit ? hit.text() : "";
    },
    async (did) => {
      if (hasCaches()) await (await caches.open(KEY)).put(cacheKey(), new Response(did));
    },
  ],
  [readCookie, writeCookie],
];

// Each store is bounded: this runs under a lock every tab waits on, and an
// IndexedDB open that never settles would otherwise hold it forever.
const guarded = <T,>(fn: () => T | Promise<T>, fallback: T): Promise<T> =>
  within(Promise.resolve().then(fn), STORE_MS, fallback).catch(() => fallback);

const writeAll = (did: string) => Promise.all(STORES.map(([, write]) => guarded(() => write(did), undefined)));

function lastHello(): { age: number; failed: boolean } {
  try {
    const v = localStorage.getItem(HELLO_KEY) ?? "";
    return { age: Date.now() - (parseInt(v, 10) || 0), failed: v.endsWith("!") };
  } catch {
    return { age: Infinity, failed: false };
  }
}

async function hello(have: string[]): Promise<string> {
  let did = "";
  try {
    // A portable copy's baked server may be one the filter blocks; main.tsx
    // sends /api/ to whichever the probe settles on, once it has.
    await resolveApiBase();
    const res = await fetch("/api/device/hello", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ have }),
      signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(HELLO_MS) : undefined,
    });
    const body = res.ok ? ((await res.json()) as { did?: unknown }) : null;
    if (isDid(body?.did)) did = body.did;
  } catch {
    // offline, blocked, or a server without the route: the backoff below
  }
  // A failure is stamped up to JITTER of BACKOFF_NEW_MS early or late, which
  // spreads the retries without a second key; on the 30 minute wait it is noise.
  const jitter = did ? 0 : Math.round((Math.random() * 2 - 1) * JITTER * BACKOFF_NEW_MS);
  try {
    localStorage.setItem(HELLO_KEY, `${Date.now() + jitter}${did ? "" : "!"}`);
  } catch {
    // no storage: one hello per page, which memo already limits it to
  }
  return did;
}

async function settle(): Promise<DidState> {
  const found = await Promise.all(STORES.map(([read]) => guarded(read, "")));
  const mask = found.reduce((m, v, i) => (isDid(v) ? m | (1 << i) : m), 0);
  const have = [...new Set(found.filter(isDid))];
  const { age, failed } = lastHello();
  let did = have.length === 1 && !failed && age < FRESH_MS ? have[0] : "";
  if (!did && !(failed && age < (have.length ? BACKOFF_MS : BACKOFF_NEW_MS))) did = await hello(have);
  // Server unreachable: reseed from the one token this browser has. Two that
  // disagree are left alone, because only the server can tell which is older.
  if (!did && have.length === 1) did = have[0];
  if (did) await writeAll(did);
  return { did: did || have[0] || "", mask };
}

function locked<T>(fn: () => Promise<T>): Promise<T> {
  // Two tabs opened together would each mint a token and the slower would win.
  const locks = (navigator as { locks?: LockManager }).locks;
  return locks ? locks.request(KEY, fn) : fn();
}

let memo: Promise<DidState> | null = null;

export function ensureDid(): Promise<DidState> {
  memo ??= within<DidState | null>(locked(settle), 20_000, null)
    .catch(() => null)
    .then((s) => s ?? { did: readDidSync(), mask: 0 });
  return memo;
}

export function readDidSync(): string {
  try {
    const v = localStorage.getItem(KEY) ?? "";
    return isDid(v) ? v : "";
  } catch {
    return "";
  }
}

// Run under the lock, after any settle queued before it. Every store is read
// again there, not only localStorage: a settle that timed out waiting on
// another tab's lock still runs later and writes what it found, and the
// browser may hold its id only in IndexedDB.
async function adopt(v: string, seen: string[], wroteLocal: boolean): Promise<string> {
  const held = await Promise.all(STORES.map(([read]) => guarded(read, "")));
  const keep = [...seen, ...held].reduce((a, t) => (isDid(t) && didTime(t) < didTime(a) ? t : a), v);
  if (keep === v) await writeAll(v);
  // adoptDid's early localStorage write was wrong: an older id was elsewhere.
  else if (wroteLocal && held[0] === v) await guarded(() => STORES[0][1](keep), undefined);
  return keep;
}

/** Takes the token a sign-in reply names as this browser's from now on,
 * unless the browser already holds an older one. A reply carries a newer one
 * when the request went out before this tab had read its stores (the server
 * then mints), and that must not erase the id earlier visits were recorded under. */
export function adoptDid(v: unknown): Promise<void> {
  if (!isDid(v)) return Promise.resolve();
  const local = readDidSync();
  let wroteLocal = false;
  try {
    // At once, so a request made right after carries it.
    if (olderThan(v, local)) {
      localStorage.setItem(KEY, v);
      wroteLocal = true;
    }
  } catch {
    // the other three still get it
  }
  // After this tab's own settle (the lock queues behind it), so a hello still
  // in flight cannot write its answer over this one, and so the token it
  // settled on is one of those compared.
  const prev = memo ?? Promise.resolve(null);
  memo = prev.then((s) =>
    locked(() => adopt(v, [local, s?.did ?? ""], wroteLocal))
      .catch(() => s?.did || readDidSync())
      .then((did) => ({ did, mask: s?.mask ?? 0 })),
  );
  return memo.then(() => undefined);
}

export function startDevice(): void {
  whenIdle(() => void ensureDid());
}
