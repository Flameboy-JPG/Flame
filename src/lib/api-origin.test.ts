import { afterAll, beforeAll, expect, test } from "bun:test";

// api-origin.ts reads build-time globals when it is evaluated.
Object.assign(globalThis, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
const { firstReachable } = await import("./api-origin");

type Mirror = { after?: number; status?: number; body?: unknown; hang?: boolean; fail?: boolean };
let mirrors: Record<string, Mirror> = {};
let asked: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = ((url: string) => {
    const host = url.replace("/api/ping", "");
    asked.push(host);
    const m = mirrors[host] ?? {};
    // Stands in for a black-holed host: nothing until the 4 s timeout.
    if (m.hang) return new Promise(() => {});
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        if (m.fail) reject(new TypeError("Failed to fetch"));
        else {
          const text = typeof m.body === "string" ? m.body : JSON.stringify(m.body ?? { ok: true });
          resolve(new Response(text, { status: m.status ?? 200 }));
        }
      }, m.after ?? 0),
    );
  }) as unknown as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

async function pick(pool: Record<string, Mirror>, preferred = "") {
  mirrors = pool;
  asked = [];
  const started = performance.now();
  const promise = firstReachable(Object.keys(pool), preferred);
  const askedAtOnce = [...asked];
  return { base: await promise, ms: performance.now() - started, askedAtOnce };
}

test("every mirror is probed at once, so a dead one does not hold up a live one", async () => {
  const r = await pick({ "https://dead": { hang: true }, "https://slow": { after: 80 }, "https://live": { after: 10 } });
  expect(r.askedAtOnce).toEqual(["https://dead", "https://slow", "https://live"]);
  expect(r.base).toBe("https://live");
  expect(r.ms).toBeLessThan(400);
});

test("the mirror already in use is kept on a tie", async () => {
  const pool = { "https://a": {}, "https://b": {}, "https://c": {} };
  expect((await pick(pool, "https://c")).base).toBe("https://c");
  expect((await pick(pool, "https://b")).base).toBe("https://b");
});

test("the mirror already in use is kept when it is only a little slower", async () => {
  const r = await pick({ "https://fast": { after: 5 }, "https://used": { after: 90 } }, "https://used");
  expect(r.base).toBe("https://used");
});

test("a blocked preferred mirror gives way without waiting for its timeout", async () => {
  const refused = await pick({ "https://used": { fail: true, after: 30 }, "https://b": { after: 5 } }, "https://used");
  expect(refused.base).toBe("https://b");
  expect(refused.ms).toBeLessThan(300);

  const blackHoled = await pick({ "https://used": { hang: true }, "https://b": { after: 5 } }, "https://used");
  expect(blackHoled.base).toBe("https://b");
  expect(blackHoled.ms).toBeLessThan(1500);
});

test("a block page, an error status or a wrong body is not an answer", async () => {
  const r = await pick({
    "https://html": { body: "<html>blocked</html>" },
    "https://down": { status: 502 },
    "https://nope": { body: { ok: false } },
    "https://gone": { fail: true },
  });
  expect(r.base).toBe("");
  expect((await pick({})).base).toBe("");
});

test("a pooled build starts on the mirror the last visit found, not the first in the pool", async () => {
  const g = globalThis as Record<string, unknown>;
  const realStorage = g.localStorage;
  const seeded = async (cached: string | null, tag: string) => {
    g.localStorage = { getItem: () => cached, setItem: () => {} };
    Object.assign(g, { __API_POOL__: ["https://a.test", "https://b.test"], __API_URL__: "https://a.test", __PORTABLE__: true });
    // A fresh copy of the module: the base is chosen when it is evaluated.
    const mod = (await import(`./api-origin.ts?${tag}`)) as typeof import("./api-origin");
    return mod.apiOrigin();
  };
  expect(await seeded("https://b.test", "cached")).toBe("https://b.test");
  expect(await seeded(null, "none")).toBe("https://a.test");
  // A mirror that has left the pool is not trusted from the cache.
  expect(await seeded("https://gone.test", "stale")).toBe("https://a.test");
  g.localStorage = realStorage;
  Object.assign(g, { __API_POOL__: [], __API_URL__: "", __PORTABLE__: false });
});
