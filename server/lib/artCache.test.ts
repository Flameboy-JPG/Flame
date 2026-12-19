import { afterAll, beforeAll, expect, test } from "bun:test";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

let dir: string;
let mod: typeof import("./artCache");

beforeAll(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "art-"));
  process.env.ART_CACHE_DIR = dir;
  mod = await import("./artCache");
});
afterAll(async () => {
  await fsp.rm(dir, { recursive: true, force: true });
});

test("a legacy flat entry is served and moved into its shard", async () => {
  const url = "https://resources.tidal.com/images/legacy.jpg";
  // Mirror cacheKey(): sha256 of the url, first 32 hex chars.
  const key = new Bun.CryptoHasher("sha256").update(url).digest("hex").slice(0, 32);
  await fsp.writeFile(path.join(dir, key), Buffer.from("jpegbytes"));
  await fsp.writeFile(path.join(dir, `${key}.type`), "image/jpeg");

  const art = await mod.getArt(url);
  expect(art.contentType).toBe("image/jpeg");
  expect(art.size).toBe(9);
  expect(art.file).toBe(path.join(dir, key.slice(0, 2), key));
  await expect(fsp.stat(path.join(dir, key))).rejects.toThrow();
  const again = await mod.getArt(url);
  expect(again.file).toBe(art.file);
});

test("a failed fetch is remembered and replayed without going upstream", async () => {
  const url = "https://resources.tidal.com/images/does-not-exist.jpg";
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response("nope", { status: 429 });
  }) as unknown as typeof fetch;
  try {
    await expect(mod.getArt(url)).rejects.toThrow("upstream 429");
    await expect(mod.getArt(url)).rejects.toThrow(mod.ArtUnavailableError);
    expect(calls).toBe(1);
    expect(mod.artCacheStats().negative).toBeGreaterThanOrEqual(1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

function artKey(url: string) {
  return new Bun.CryptoHasher("sha256").update(url).digest("hex").slice(0, 32);
}

test("a cover kept in the store comes back without going upstream", async () => {
  const url = "https://resources.tidal.com/images/stored.jpg";
  const { get } = mod.artStore;
  const realFetch = globalThis.fetch;
  let upstream = 0;
  globalThis.fetch = (async () => {
    upstream++;
    return new Response("nope", { status: 500 });
  }) as unknown as typeof fetch;
  mod.artStore.get = async (k) =>
    k === `art/${artKey(url)}` ? new Response("storedbytes", { headers: { "content-type": "image/png" } }) : null;
  try {
    const art = await mod.getArt(url);
    expect(art.contentType).toBe("image/png");
    expect(await fsp.readFile(art.file, "utf8")).toBe("storedbytes");
    expect(upstream).toBe(0);
  } finally {
    globalThis.fetch = realFetch;
    mod.artStore.get = get;
  }
});

test("a cover is put in the store on the request that makes it popular, once", async () => {
  const url = "https://resources.tidal.com/images/fresh.jpg";
  const { has, put } = mod.artStore;
  const realFetch = globalThis.fetch;
  const puts: [string, string, string][] = [];
  globalThis.fetch = (async () =>
    new Response("jpg", { headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  mod.artStore.has = async () => false;
  mod.artStore.put = async (k, body, type) => {
    puts.push([k, Buffer.from(body as Buffer).toString(), type]);
  };
  const flush = () => new Promise((r) => setTimeout(r, 20));
  try {
    for (let i = 1; i < mod.artHits.threshold; i++) await mod.getArt(url);
    await flush();
    expect(puts).toEqual([]);
    await mod.getArt(url);
    await flush();
    expect(puts).toEqual([[`art/${artKey(url)}`, "jpg", "image/jpeg"]]);
    await mod.getArt(url);
    await flush();
    expect(puts.length).toBe(1);
  } finally {
    globalThis.fetch = realFetch;
    mod.artStore.has = has;
    mod.artStore.put = put;
  }
});

test("a popular cover the store already holds is not put again", async () => {
  const url = "https://resources.tidal.com/images/already.jpg";
  const { has, put } = mod.artStore;
  const realFetch = globalThis.fetch;
  let puts = 0;
  globalThis.fetch = (async () =>
    new Response("jpg", { headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  mod.artStore.has = async () => true;
  mod.artStore.put = async () => void puts++;
  try {
    for (let i = 0; i < mod.artHits.threshold + 1; i++) await mod.getArt(url);
    await new Promise((r) => setTimeout(r, 20));
    expect(puts).toBe(0);
  } finally {
    globalThis.fetch = realFetch;
    mod.artStore.has = has;
    mod.artStore.put = put;
  }
});

test("a cover pulled from the store is never put back", async () => {
  const url = "https://resources.tidal.com/images/pulled.jpg";
  const { get, has, put } = mod.artStore;
  let puts = 0;
  mod.artStore.get = async (k) =>
    k === `art/${artKey(url)}` ? new Response("storedbytes", { headers: { "content-type": "image/png" } }) : null;
  mod.artStore.has = async () => false;
  mod.artStore.put = async () => void puts++;
  try {
    for (let i = 0; i < mod.artHits.threshold + 1; i++) await mod.getArt(url);
    await new Promise((r) => setTimeout(r, 20));
    expect(puts).toBe(0);
  } finally {
    mod.artStore.get = get;
    mod.artStore.has = has;
    mod.artStore.put = put;
  }
});
