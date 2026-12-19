import { afterEach, expect, mock, test } from "bun:test";

// A query string gives each test its own module instance (and so its own cache).
// The specifier is built at runtime because tsc cannot resolve a path with a query.
const fresh = (tag: string): Promise<typeof import("./fingerprint")> => import(`./fingerprint?${tag}`);

let loads = 0;
let failLoad = false;
mock.module("@fingerprintjs/fingerprintjs", () => ({
  default: {
    load: async () => {
      loads++;
      if (failLoad) throw new Error("blocked");
      return { get: async () => ({ visitorId: "visitor-1" }) };
    },
  },
}));

// bun has no localStorage; a test that needs one installs this.
function fakeStorage(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  return store;
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  failLoad = false;
});

test("the library is only loaded when a fingerprint is computed, then cached", async () => {
  const { getFingerprint } = await fresh("cached");
  expect(loads).toBe(0);
  // No storage here, so no install id: the library id goes out unsalted.
  expect(await getFingerprint()).toBe("visitor-1");
  expect(await getFingerprint()).toBe("visitor-1");
  expect(loads).toBe(1);
});

test("a blocked library falls back to the coarse hash instead of throwing", async () => {
  failLoad = true;
  const { getFingerprint } = await fresh("blocked");
  const value = await getFingerprint();
  expect(value === "" || value.startsWith("fb_")).toBe(true);
});

test("the install id salts the fingerprint and is minted once", async () => {
  const store = fakeStorage();
  const { getDeviceIds } = await fresh("salted");
  const ids = await getDeviceIds();
  expect(ids.hardware).toBe("visitor-1");
  expect(ids.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(store.get("cherri_device")).toMatch(/^[0-9a-f]{32}$/);
  expect((await getDeviceIds()).fingerprint).toBe(ids.fingerprint);
});

test("two installs on identical hardware get different fingerprints, the same install the same one", async () => {
  const { saltFingerprint } = await fresh("pure");
  const a = await saltFingerprint("visitor-1", "install-a");
  const b = await saltFingerprint("visitor-1", "install-b");
  expect(a).not.toBe(b);
  expect(await saltFingerprint("visitor-1", "install-a")).toBe(a);
  expect(await saltFingerprint("visitor-1", "")).toBe("visitor-1");
  expect(await saltFingerprint("", "install-a")).toBe("");
});

test("a stored install id is reused rather than replaced", async () => {
  fakeStorage({ cherri_device: "deadbeef" });
  const { getDeviceIds, saltFingerprint } = await fresh("stored");
  expect((await getDeviceIds()).fingerprint).toBe(await saltFingerprint("visitor-1", "deadbeef"));
});
