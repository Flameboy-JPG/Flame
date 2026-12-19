import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";

// api-origin reads build-time globals when it is evaluated.
Object.assign(globalThis, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
const realApi = { ...(await import("./api-origin")) };
// "" is a build with no server of its own, as on the site itself.
let apiBase = "";
let baseReady: Promise<string> = Promise.resolve("");
mock.module("./api-origin", () => ({ ...realApi, apiOrigin: () => apiBase, resolveApiBase: () => baseReady }));
// Module mocks are process-wide in bun: later files get the real one back.
afterAll(() => void mock.module("./api-origin", () => realApi));

// A query string gives each test its own module instance, so its own memo.
const fresh = (tag: string): Promise<typeof import("./deviceId")> => import(`./deviceId?${tag}`);

const SIG = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
// Minted in this order: the first 48 bits are the time.
const OLD = `0192a6c0-0000-7000-8000-000000000001.${SIG}`;
const NEW = `0192a6c1-0000-7000-8000-000000000002.${SIG}`;
const MINTED = `0192a6c2-0000-7000-8000-000000000003.${SIG}`;
const HOUR = 60 * 60_000;

const g = globalThis as Record<string, unknown>;
const GLOBALS = ["localStorage", "indexedDB", "caches", "document", "fetch", "navigator", "location", "window", "setTimeout"];
const original = GLOBALS.map((key) => [key, g[key]] as const);

afterEach(() => {
  apiBase = "";
  baseReady = Promise.resolve("");
  for (const [key, value] of original) {
    if (value === undefined) delete g[key];
    else g[key] = value;
  }
});

type Seed = { ls?: Record<string, string>; idb?: string; cache?: string; cookie?: string };
type Reply = (have: string[]) => { status: number; did?: string };

// Just enough of each store for get and put; requests settle on a microtask,
// as real IndexedDB requests settle on a later task.
function install(seed: Seed = {}, reply: Reply = () => ({ status: 200, did: MINTED }), broken = "") {
  const ls = new Map(Object.entries(seed.ls ?? {}));
  const idb = new Map<string, unknown>(seed.idb ? [["did", new TextEncoder().encode(seed.idb)]] : []);
  const cache = new Map<string, string>(seed.cache ? [["https://app.test/__k/d", seed.cache]] : []);
  const jar = new Map<string, string>(seed.cookie ? [["cherri_dev", encodeURIComponent(seed.cookie)]] : []);
  const calls: string[][] = [];
  const request = <T,>(value: () => T) => {
    const req = { result: undefined as T | undefined, onsuccess: null as (() => void) | null, onerror: null };
    queueMicrotask(() => {
      req.result = value();
      req.onsuccess?.();
    });
    return req;
  };
  const self: Record<string, unknown> = {};
  self.top = self.self = self;
  Object.assign(g, {
    window: self,
    location: { origin: "https://app.test", protocol: "https:" },
    navigator: { locks: { request: (_: string, fn: () => unknown) => fn() } },
    localStorage: {
      get length() {
        return ls.size;
      },
      getItem: (k: string) => {
        if (broken === "ls") throw new Error("SecurityError");
        return ls.get(k) ?? null;
      },
      setItem: (k: string, v: string) => void ls.set(k, String(v)),
    },
    indexedDB: {
      open: () => {
        if (broken === "idb") throw new Error("InvalidStateError");
        const open = request(() => ({
          createObjectStore: () => {},
          close: () => {},
          transaction: () => ({
            objectStore: () => ({
              get: (k: string) => request(() => idb.get(k)),
              put: (v: unknown, k: string) => request(() => void idb.set(k, v)),
            }),
          }),
        }));
        return open;
      },
    },
    caches: {
      open: async () => ({
        match: async (req: Request) => (cache.has(req.url) ? new Response(cache.get(req.url)) : undefined),
        put: async (req: Request, res: Response) => void cache.set(req.url, await res.text()),
      }),
    },
    document: {
      get cookie() {
        return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      },
      set cookie(line: string) {
        const pair = line.split(";")[0];
        const at = pair.indexOf("=");
        jar.set(pair.slice(0, at), pair.slice(at + 1));
      },
    },
    fetch: async (_url: string, init: { body: string }) => {
      const have = (JSON.parse(init.body) as { have: string[] }).have;
      calls.push(have);
      const out = reply(have);
      return { ok: out.status < 300, json: async () => ({ did: out.did }) };
    },
  });
  const stores = () => ({
    ls: ls.get("cherri_dev"),
    idb: idb.has("did") ? new TextDecoder().decode(idb.get("did") as Uint8Array) : undefined,
    cache: cache.get("https://app.test/__k/d"),
    cookie: jar.has("cherri_dev") ? decodeURIComponent(jar.get("cherri_dev")!) : undefined,
  });
  return { calls, stores, ls };
}

const all = (did: string) => ({ ls: did, idb: did, cache: did, cookie: did });

test("empty stores: hello with nothing, then the minted token goes into all four", async () => {
  const env = install();
  const { ensureDid } = await fresh("empty");
  expect(await ensureDid()).toEqual({ did: MINTED, mask: 0 });
  expect(env.calls).toEqual([[]]);
  expect(env.stores()).toEqual(all(MINTED));
  // Memoised per page.
  await ensureDid();
  expect(env.calls.length).toBe(1);
});

test("localStorage cleared but IndexedDB kept: reseeded with no request while the last hello is fresh", async () => {
  const env = install({ idb: OLD, ls: { cherri_dev_hello: String(Date.now() - HOUR) } });
  const { ensureDid, readDidSync } = await fresh("reseed");
  expect(await ensureDid()).toEqual({ did: OLD, mask: 2 });
  expect(env.calls).toEqual([]);
  expect(env.stores()).toEqual(all(OLD));
  expect(readDidSync()).toBe(OLD);
});

test("a stale hello is repeated even when every store agrees", async () => {
  const env = install({ ...{ idb: OLD, cache: OLD, cookie: OLD }, ls: { cherri_dev: OLD, cherri_dev_hello: String(Date.now() - 13 * HOUR) } }, () => ({ status: 200, did: OLD }));
  const { ensureDid } = await fresh("stale");
  expect(await ensureDid()).toEqual({ did: OLD, mask: 15 });
  expect(env.calls).toEqual([[OLD]]);
});

test("two different tokens: hello gets both and its answer overwrites every store", async () => {
  const env = install({ ls: { cherri_dev: NEW, cherri_dev_hello: String(Date.now()) }, idb: OLD, cookie: NEW }, (have) => ({
    status: 200,
    did: have.includes(OLD) ? OLD : MINTED,
  }));
  const { ensureDid } = await fresh("conflict");
  expect(await ensureDid()).toEqual({ did: OLD, mask: 1 | 2 | 8 });
  expect(env.calls).toEqual([[NEW, OLD]]);
  expect(env.stores()).toEqual(all(OLD));
});

test("a store that throws does not stop the other three", async () => {
  const env = install({ cache: OLD, ls: { cherri_dev_hello: String(Date.now()) } }, undefined, "idb");
  const { ensureDid } = await fresh("broken");
  expect(await ensureDid()).toEqual({ did: OLD, mask: 4 });
  expect(env.calls).toEqual([]);
  const s = env.stores();
  expect([s.ls, s.cache, s.cookie]).toEqual([OLD, OLD, OLD]);
  expect(s.idb).toBeUndefined();
});

test("a 404 backs off for 30 minutes and still answers with the local token", async () => {
  const env = install({ cookie: OLD }, () => ({ status: 404 }));
  const first = await fresh("backoff-1");
  expect(await first.ensureDid()).toEqual({ did: OLD, mask: 8 });
  expect(env.calls.length).toBe(1);
  expect(env.ls.get("cherri_dev_hello")).toMatch(/^\d+!$/);
  // The one local token is still spread to the other stores.
  expect(env.stores()).toEqual(all(OLD));

  // The next page inside the window makes no request.
  const second = await fresh("backoff-2");
  expect((await second.ensureDid()).did).toBe(OLD);
  expect(env.calls.length).toBe(1);

  // Past the window it asks again.
  env.ls.set("cherri_dev_hello", `${Date.now() - 31 * 60_000}!`);
  const third = await fresh("backoff-3");
  await third.ensureDid();
  expect(env.calls.length).toBe(2);
});

test("with nothing local and no server the answer is empty, not a made-up token", async () => {
  install({}, () => ({ status: 404 }));
  const { ensureDid } = await fresh("nothing");
  expect(await ensureDid()).toEqual({ did: "", mask: 0 });
});

test("adoptDid writes all four without a request, after the tab's own settle", async () => {
  const env = install({ ls: { cherri_dev: NEW, cherri_dev_hello: String(Date.now()) } });
  const { adoptDid, ensureDid, readDidSync } = await fresh("adopt");
  const settling = ensureDid();
  const adopting = adoptDid(OLD);
  // localStorage at once, so a request made right after sees it.
  expect(readDidSync()).toBe(OLD);
  await settling;
  await adopting;
  expect(env.calls).toEqual([]);
  expect(env.stores()).toEqual(all(OLD));
  expect(await ensureDid()).toEqual({ did: OLD, mask: 1 });
});

test("adoptDid ignores anything that is not a signed token", async () => {
  const env = install();
  const { adoptDid } = await fresh("adopt-bad");
  await adoptDid("not-a-token");
  await adoptDid(undefined);
  await adoptDid("0192a6c0-0000-7000-8000-000000000003");
  expect(env.stores()).toEqual({ ls: undefined, idb: undefined, cache: undefined, cookie: undefined });
});

test("didTime reads the mint time from the first 48 bits", async () => {
  const { didTime } = await fresh("time");
  expect(didTime(OLD)).toBe(0x0192a6c00000);
  expect(didTime(OLD)).toBeLessThan(didTime(NEW));
});

test("with no token at all a failed hello is asked again after two minutes, give or take 30%", async () => {
  const env = install({}, () => ({ status: 503 }));
  const random = Math.random;
  const stampWith = async (r: number, tag: string) => {
    Math.random = () => r;
    env.ls.delete("cherri_dev_hello");
    const before = Date.now();
    await (await fresh(tag)).ensureDid();
    return parseInt(env.ls.get("cherri_dev_hello")!, 10) - before;
  };
  try {
    // The stamp moves, not the wait: 36 s early to 36 s late.
    const early = await stampWith(0, "jitter-early");
    expect(early).toBeGreaterThanOrEqual(-36_000);
    expect(early).toBeLessThanOrEqual(-36_000 + 50);
    expect(await stampWith(0.9999, "jitter-late")).toBeGreaterThanOrEqual(35_990);
  } finally {
    Math.random = random;
  }
  const calls = env.calls.length;

  env.ls.set("cherri_dev_hello", `${Date.now() - 60_000}!`);
  await (await fresh("new-1m")).ensureDid();
  expect(env.calls.length).toBe(calls);

  env.ls.set("cherri_dev_hello", `${Date.now() - 3 * 60_000}!`);
  await (await fresh("new-3m")).ensureDid();
  expect(env.calls.length).toBe(calls + 1);
});

test("with a local token the same failure still waits 30 minutes", async () => {
  const env = install({ idb: OLD, ls: { cherri_dev_hello: `${Date.now() - 3 * 60_000}!` } }, () => ({ status: 503 }));
  const { ensureDid } = await fresh("local-3m");
  expect((await ensureDid()).did).toBe(OLD);
  expect(env.calls).toEqual([]);
});

test("the cookie is written only when the page is on the API's own origin", async () => {
  apiBase = "https://cdn.example";
  const cdn = install();
  await (await fresh("cookie-cdn")).ensureDid();
  expect(cdn.stores()).toEqual({ ls: MINTED, idb: MINTED, cache: MINTED, cookie: undefined });

  apiBase = "https://app.test";
  const own = install();
  await (await fresh("cookie-own")).ensureDid();
  expect(own.stores()).toEqual(all(MINTED));
});

test("hello waits for the API base before asking", async () => {
  let ready!: (base: string) => void;
  baseReady = new Promise((resolve) => (ready = resolve));
  const env = install();
  const { ensureDid } = await fresh("base");
  const settling = ensureDid();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(env.calls).toEqual([]);
  ready("https://b.test");
  expect((await settling).did).toBe(MINTED);
  expect(env.calls).toEqual([[]]);
});

test("adoptDid keeps an older token the browser already has", async () => {
  const env = install({ ls: { cherri_dev: OLD, cherri_dev_hello: String(Date.now()) }, idb: OLD, cache: OLD, cookie: OLD });
  const { adoptDid, ensureDid, readDidSync } = await fresh("adopt-keep");
  await ensureDid();
  await adoptDid(NEW);
  expect(readDidSync()).toBe(OLD);
  expect(env.stores()).toEqual(all(OLD));
  expect(await ensureDid()).toEqual({ did: OLD, mask: 15 });
});

test("adoptDid during a settle compares with the token the settle lands on", async () => {
  // localStorage was cleared; IndexedDB still has the older token.
  const env = install({ idb: OLD, ls: { cherri_dev_hello: String(Date.now()) } }, (have) => ({
    status: 200,
    did: [...have].sort()[0] ?? MINTED,
  }));
  const { adoptDid, ensureDid } = await fresh("adopt-race");
  const settling = ensureDid();
  const adopting = adoptDid(NEW);
  await settling;
  await adopting;
  expect(env.stores()).toEqual(all(OLD));
  expect((await ensureDid()).did).toBe(OLD);
});

// The lock as another tab holds it: requests queue in order until release().
function heldLock() {
  let release!: () => void;
  let tail: Promise<unknown> = new Promise<void>((resolve) => (release = resolve));
  const request = (_: string, fn: () => unknown) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
  g.navigator = { locks: { request } };
  // ensureDid gives up on the lock after 20 s; here at once.
  const timer = setTimeout;
  g.setTimeout = ((fn: () => void, ms?: number) => timer(fn, ms === 20_000 ? 0 : ms)) as typeof setTimeout;
  return release;
}

describe("adoptDid never replaces an older id held in any store", () => {
  test("after a settle that timed out on another tab's lock", async () => {
    // localStorage was cleared; IndexedDB has the older token.
    const env = install({ idb: OLD, ls: { cherri_dev_hello: String(Date.now()) } }, (have) => ({
      status: 200,
      did: [...have].sort()[0] ?? MINTED,
    }));
    const release = heldLock();
    const { adoptDid, ensureDid, readDidSync } = await fresh("adopt-timeout");
    expect(await ensureDid()).toEqual({ did: "", mask: 0 });
    // A sign-in reply minted a newer one meanwhile.
    const adopting = adoptDid(NEW);
    release();
    await adopting;
    expect(env.stores()).toEqual(all(OLD));
    expect(readDidSync()).toBe(OLD);
    expect((await ensureDid()).did).toBe(OLD);
  });

  test("when that settle's hello failed too", async () => {
    const env = install({ idb: OLD, ls: { cherri_dev_hello: String(Date.now()) } }, () => ({ status: 503 }));
    const release = heldLock();
    const { adoptDid, ensureDid, readDidSync } = await fresh("adopt-timeout-offline");
    await ensureDid();
    const adopting = adoptDid(NEW);
    // Written at once, for a request made right after.
    expect(readDidSync()).toBe(NEW);
    release();
    await adopting;
    // The early write is taken back; nothing else is touched.
    expect(env.stores()).toEqual({ ls: OLD, idb: OLD, cache: undefined, cookie: undefined });
    expect((await ensureDid()).did).toBe(OLD);
  });

  test("before this tab has settled at all", async () => {
    const env = install({ idb: OLD });
    const { adoptDid, readDidSync } = await fresh("adopt-unsettled");
    await adoptDid(NEW);
    expect(env.calls).toEqual([]);
    expect(env.stores()).toEqual({ ls: OLD, idb: OLD, cache: undefined, cookie: undefined });
    expect(readDidSync()).toBe(OLD);
  });

  test("but takes an older one over every store", async () => {
    const env = install({ idb: NEW, cache: NEW });
    const { adoptDid, ensureDid } = await fresh("adopt-older");
    await adoptDid(OLD);
    expect(env.stores()).toEqual(all(OLD));
    expect((await ensureDid()).did).toBe(OLD);
  });
});
