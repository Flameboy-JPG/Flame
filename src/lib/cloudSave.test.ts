import { afterEach, expect, test } from "bun:test";
import { lastCloudSaveAt, pullCloudSave, pushCloudSave } from "./cloudSave";
import { markSettingsUnpushed, UNPUSHED_SETTINGS_KEY, WALLPAPER_KEY } from "./settingsSync";

// database -> store -> keyPath (null when rows are keyed from outside).
type Schema = Record<string, Record<string, string | null>>;
type Put = { db: string; store: string; key: unknown; value: unknown };

// Just enough IndexedDB for a restore: open, an upgrade when the database is
// new, and puts that reject a key on a store with a keyPath as a real one does.
function fakeIndexedDB(schema: Schema) {
  const puts: Put[] = [];
  const open = (name: string) => {
    const req = {
      result: undefined as unknown,
      error: null as unknown,
      onupgradeneeded: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null,
    };
    queueMicrotask(() => {
      const isNew = !(name in schema);
      const stores = (schema[name] ??= {});
      req.result = {
        objectStoreNames: { contains: (s: string) => s in stores },
        createObjectStore: (s: string, options?: { keyPath?: string }) =>
          void (stores[s] = options?.keyPath ?? null),
        transaction: (store: string) => {
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null,
            objectStore: () => ({
              put: (value: unknown, key: unknown) => {
                if (stores[store] !== null && key !== undefined) throw new Error("DataError");
                puts.push({ db: name, store, key, value });
              },
            }),
          };
          queueMicrotask(() => tx.oncomplete?.());
          return tx;
        },
        close: () => {},
      };
      if (isNew) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  };
  return { indexedDB: { open }, puts };
}

const g = globalThis as Record<string, unknown>;
const GLOBALS = ["window", "indexedDB", "location", "localStorage", "fetch"];
const original = GLOBALS.map((key) => [key, g[key]] as const);
// What Sapphire's own upgrade creates (@x8r/sapphire/src/db.ts).
const sapphireMade = () => ({
  extension_files: null,
  extension_state: null,
  extension_storage: null,
  extensions: "id",
});
const cloud = {
  sapphire_extensions: {
    version: 2,
    stores: {
      extension_files: [],
      extension_state: [],
      extension_storage: [{ key: "abc/local/theme", value: "dark" }],
      extensions: [{ key: "abc", value: { id: "abc" } }],
    },
  },
  game_saves: { version: 1, stores: { saves: [{ key: "slot1", value: { level: 4 } }] } },
};
const restored: Put[] = [
  { db: "sapphire_extensions", store: "extension_storage", key: "abc/local/theme", value: "dark" },
  { db: "game_saves", store: "saves", key: "slot1", value: { level: 4 } },
];

async function pull(schema: Schema) {
  const fake = fakeIndexedDB(schema);
  Object.assign(g, {
    window: { indexedDB: fake.indexedDB, dispatchEvent: () => true },
    indexedDB: fake.indexedDB,
    location: { origin: "https://app.test" },
    localStorage: { getItem: () => "token", setItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ ls: null, idb: cloud }) }),
  });
  // Forced: one pull per document is all an unforced call ever makes.
  await pullCloudSave(true);
  return fake.puts;
}

// Test files share one global object, and other files branch on whether
// `window` exists at all, so a key that was absent has to go back to absent.
afterEach(() => {
  for (const [key, value] of original) {
    if (value === undefined) delete g[key];
    else g[key] = value;
  }
});

test("a restore that creates Sapphire's database gives it the schema Sapphire would", async () => {
  const schema: Schema = {};
  expect(await pull(schema)).toEqual(restored);
  expect(schema).toEqual({ sapphire_extensions: sapphireMade(), game_saves: { saves: null } });
});

test("a restore into the database Sapphire made writes the same rows", async () => {
  const schema: Schema = { sapphire_extensions: sapphireMade() };
  expect(await pull(schema)).toEqual(restored);
});

// A fetch that counts its calls and answers each with the next queued result.
function countingFetch(token: string, ...ok: boolean[]) {
  const calls = { count: 0 };
  Object.assign(g, {
    window: { dispatchEvent: () => true },
    location: { origin: "https://app.test" },
    localStorage: { getItem: () => token, setItem: () => {} },
    fetch: async () => ({
      ok: ok[calls.count++] ?? true,
      json: async () => ({ ls: null, idb: null }),
    }),
  });
  return calls;
}

test("pages that each ask for a pull share one download per document", async () => {
  const calls = countingFetch("shared");
  await Promise.all([pullCloudSave(), pullCloudSave(), pullCloudSave()]);
  await pullCloudSave();
  expect(calls.count).toBe(1);
});

test("a forced pull downloads again, and so does another login", async () => {
  const calls = countingFetch("first");
  await pullCloudSave();
  await pullCloudSave(true);
  expect(calls.count).toBe(2);
  // A listener's event argument is not a request to force.
  await pullCloudSave({ type: "focus" } as never);
  expect(calls.count).toBe(2);

  const other = countingFetch("second");
  await pullCloudSave();
  expect(other.count).toBe(1);
});

test("a pull that failed is tried again by the next caller", async () => {
  const calls = countingFetch("flaky", false, true);
  await pullCloudSave();
  await pullCloudSave();
  await pullCloudSave();
  expect(calls.count).toBe(2);
});

function memoryStorage(entries: Record<string, string>) {
  const m = new Map(Object.entries(entries));
  const storage = {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
  return { storage, m };
}

// A browser holding `local`, and an account whose cloud copy is `cloudLs`.
function browser(local: Record<string, string>, cloudLs: Record<string, string> = {}) {
  const { storage, m } = memoryStorage(local);
  const puts: { ls: Record<string, string> }[] = [];
  // `at` is the save time the server reports, on a read and on a stored write.
  const server = { status: 200, beforeReply: () => {}, at: null as string | null };
  Object.assign(g, {
    window: { dispatchEvent: () => true },
    location: { origin: "https://app.test" },
    localStorage: storage,
    fetch: async (_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PUT")
        return { ok: true, json: async () => ({ ls: cloudLs, idb: null, updatedAt: server.at }) };
      puts.push(JSON.parse(init.body ?? "{}"));
      server.beforeReply();
      return {
        ok: server.status === 200,
        status: server.status,
        json: async () => ({ success: true, updatedAt: server.at ?? undefined }),
      };
    },
  });
  return { m, puts, server };
}

const SETTINGS = "cherri_settings";

test("a pull leaves settings alone while a change made here is unpushed", async () => {
  const { m } = browser(
    { session_token: "unpushed", [SETTINGS]: "local", cherri_bookmarks: "local" },
    { [SETTINGS]: "cloud", cherri_bookmarks: "cloud" },
  );
  markSettingsUnpushed(SETTINGS);
  await pullCloudSave();
  expect(m.get(SETTINGS)).toBe("local");
  expect(m.get("cherri_bookmarks")).toBe("cloud");

  // The Restore button means it: the backup replaces settings too.
  await pullCloudSave(true);
  expect(m.get(SETTINGS)).toBe("cloud");
});

test("a new browser, a logged-out change and another login all take the account's settings", async () => {
  const fresh = browser({ session_token: "fresh" }, { [SETTINGS]: "cloud" });
  await pullCloudSave();
  expect(fresh.m.get(SETTINGS)).toBe("cloud");

  const loggedOut = browser({ [SETTINGS]: "local" }, { [SETTINGS]: "cloud" });
  markSettingsUnpushed(SETTINGS);
  expect(loggedOut.m.has(UNPUSHED_SETTINGS_KEY)).toBe(false);
  loggedOut.m.set("session_token", "after-login");
  await pullCloudSave();
  expect(loggedOut.m.get(SETTINGS)).toBe("cloud");

  const switched = browser({ session_token: "first-user", [SETTINGS]: "local" }, { [SETTINGS]: "cloud" });
  markSettingsUnpushed(SETTINGS);
  switched.m.set("session_token", "second-user");
  await pullCloudSave();
  expect(switched.m.get(SETTINGS)).toBe("cloud");
});

test("the wallpaper stays on the device it was uploaded on", async () => {
  const { m } = browser(
    { session_token: "wallpaper", [WALLPAPER_KEY]: "mine" },
    { [WALLPAPER_KEY]: "theirs", cherri_bookmarks: "cloud" },
  );
  await pullCloudSave();
  expect(m.get(WALLPAPER_KEY)).toBe("mine");
  expect(m.get("cherri_bookmarks")).toBe("cloud");
});

test("the cookie jar a removed feature left behind is neither uploaded nor restored", async () => {
  const { m, puts } = browser(
    { session_token: "jar", cherri_proxy_cookies: "here", cherri_bookmarks: "here" },
    { cherri_proxy_cookies: "cloud", cherri_bookmarks: "cloud" },
  );
  await pullCloudSave();
  expect(m.get("cherri_proxy_cookies")).toBe("here");
  expect(m.get("cherri_bookmarks")).toBe("cloud");
  await pushCloudSave();
  expect(puts.map((p) => p.ls)).toEqual([{ cherri_bookmarks: "cloud" }]);
});

test("the mark and the wallpaper are never uploaded, and the mark goes once a push has carried the settings", async () => {
  const { m, puts, server } = browser({
    session_token: "pusher",
    [SETTINGS]: "v1",
    [WALLPAPER_KEY]: "data:image/png;base64,AAAA",
  });
  markSettingsUnpushed(SETTINGS);
  server.status = 413;
  await pushCloudSave();
  expect(m.has(UNPUSHED_SETTINGS_KEY)).toBe(true);

  // Written again while the upload is in flight: the server has v2, not v3.
  m.set(SETTINGS, "v2");
  server.status = 200;
  server.beforeReply = () => m.set(SETTINGS, "v3");
  await pushCloudSave();
  expect(m.has(UNPUSHED_SETTINGS_KEY)).toBe(true);

  server.beforeReply = () => {};
  await pushCloudSave();
  expect(m.has(UNPUSHED_SETTINGS_KEY)).toBe(false);
  expect(puts.map((p) => p.ls)).toEqual([{ [SETTINGS]: "v1" }, { [SETTINGS]: "v2" }, { [SETTINGS]: "v3" }]);

  // Changed and changed back: nothing to upload, and the mark still goes.
  markSettingsUnpushed(SETTINGS);
  await pushCloudSave();
  expect(m.has(UNPUSHED_SETTINGS_KEY)).toBe(false);
  expect(puts).toHaveLength(3);
});

test("a push says whether the server has the data and when it was saved", async () => {
  const { m, puts, server } = browser({ session_token: "stamps", cherri_bookmarks: "a" });
  expect(lastCloudSaveAt()).toBeNull();

  server.at = "2026-10-01T10:00:00.000Z";
  await pullCloudSave();
  expect(lastCloudSaveAt()).toBe("2026-10-01T10:00:00.000Z");

  server.at = "2026-10-02T10:00:00.000Z";
  expect(await pushCloudSave()).toEqual({ ok: true, updatedAt: "2026-10-02T10:00:00.000Z" });
  expect(lastCloudSaveAt()).toBe("2026-10-02T10:00:00.000Z");
  // Nothing changed: no upload, and the answer is still that it is saved.
  expect(await pushCloudSave()).toEqual({ ok: true, updatedAt: "2026-10-02T10:00:00.000Z" });
  expect(puts).toHaveLength(1);

  // Too large, then asked again with the same data: refused, not "unchanged".
  m.set("cherri_bookmarks", "b");
  server.status = 413;
  expect(await pushCloudSave()).toEqual({ ok: false });
  expect(await pushCloudSave()).toEqual({ ok: false });
  expect(puts).toHaveLength(2);

  // A server that sends no time still stored it.
  m.set("cherri_bookmarks", "c");
  server.status = 200;
  server.at = null;
  expect(await pushCloudSave()).toEqual({ ok: true, updatedAt: undefined });

  // An older copy read back does not move the time backwards.
  server.at = "2026-09-01T10:00:00.000Z";
  await pullCloudSave(true);
  expect(lastCloudSaveAt()).toBe("2026-10-02T10:00:00.000Z");

  m.set("cherri_bookmarks", "d");
  g.fetch = async () => {
    throw new Error("offline");
  };
  expect(await pushCloudSave()).toEqual({ ok: false });

  // Another account's backup time is not this one's.
  m.set("session_token", "someone-else");
  expect(lastCloudSaveAt()).toBeNull();
  m.delete("session_token");
  expect(await pushCloudSave()).toEqual({ ok: false });
});

test("a save the API is certain to refuse is not uploaded at all", async () => {
  const { m, puts } = browser({ session_token: "big-save", cherri_bookmarks: "small" });
  expect((await pushCloudSave()).ok).toBe(true);
  expect(puts).toHaveLength(1);

  // Over 1 MiB once serialized: refused without a request, every time it changes.
  m.set("emulator_state", "x".repeat(1024 * 1024));
  expect(await pushCloudSave()).toEqual({ ok: false });
  m.set("emulator_state", "y".repeat(1024 * 1024));
  expect(await pushCloudSave()).toEqual({ ok: false });
  expect(await pushCloudSave()).toEqual({ ok: false });
  expect(puts).toHaveLength(1);

  // Small again: it syncs as before.
  m.delete("emulator_state");
  m.set("cherri_bookmarks", "smaller");
  expect((await pushCloudSave()).ok).toBe(true);
  expect(puts).toHaveLength(2);
});

test("calls made while an upload is in flight get that upload's answer", async () => {
  const { puts, server } = browser({ session_token: "joined", cherri_bookmarks: "joined" });
  server.at = "2026-10-03T10:00:00.000Z";
  const answers = await Promise.all([pushCloudSave(), pushCloudSave(), pushCloudSave()]);
  expect(puts).toHaveLength(1);
  const stored = { ok: true, updatedAt: "2026-10-03T10:00:00.000Z" };
  expect(answers).toEqual([stored, stored, stored]);
});

const DEVICE_KEYS = {
  cherri_dev: "id.sig",
  cherri_dev_hello: "1",
  cherri_dev_sync: "2",
  cherri_device: "legacy",
  cherri_device_synced: "1",
  cherri_visitor_token: "v.sig",
};

test("device ids are never uploaded", async () => {
  const { puts } = browser({ session_token: "dev-push", ...DEVICE_KEYS, cherri_bookmarks: "here" });
  await pushCloudSave();
  expect(puts.map((p) => p.ls)).toEqual([{ cherri_bookmarks: "here" }]);
});

test("a restore never writes a device id, even when the save holds one", async () => {
  const { m } = browser(
    { session_token: "dev-pull", cherri_dev: "mine.sig", cherri_device: "mine" },
    { ...DEVICE_KEYS, cherri_bookmarks: "cloud" },
  );
  await pullCloudSave(true);
  expect(m.get("cherri_bookmarks")).toBe("cloud");
  // Present here: kept. Absent here: not created.
  expect(m.get("cherri_dev")).toBe("mine.sig");
  expect(m.get("cherri_device")).toBe("mine");
  for (const k of ["cherri_dev_hello", "cherri_dev_sync", "cherri_device_synced", "cherri_visitor_token"])
    expect(m.has(k)).toBe(false);
});

test("the device id's IndexedDB database is neither restored nor read for a push", async () => {
  const fake = fakeIndexedDB({});
  Object.assign(g, {
    window: { indexedDB: fake.indexedDB, dispatchEvent: () => true },
    indexedDB: fake.indexedDB,
    location: { origin: "https://app.test" },
    localStorage: { getItem: () => "token", setItem: () => {} },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ls: null,
        idb: { ...cloud, cherri_dev: { version: 1, stores: { ids: [{ key: "did", value: "theirs.sig" }] } } },
      }),
    }),
  });
  await pullCloudSave(true);
  expect(fake.puts.map((p) => p.db)).toEqual(["sapphire_extensions", "game_saves"]);
});

test("a push does not read the device id's IndexedDB database", async () => {
  const opened: string[] = [];
  const indexedDB = {
    databases: async () => [{ name: "cherri_dev", version: 1 }, { name: "game_saves", version: 1 }],
    open: (name: string) => {
      opened.push(name);
      const req = { result: undefined as unknown, error: null, onsuccess: null as (() => void) | null, onerror: null };
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: ["s"],
          transaction: () => ({
            objectStore: () => ({
              openCursor: () => {
                const c = { result: null as unknown, onsuccess: null as (() => void) | null, onerror: null };
                queueMicrotask(() => c.onsuccess?.());
                return c;
              },
            }),
          }),
          close: () => {},
        };
        req.onsuccess?.();
      });
      return req;
    },
  };
  const { puts } = browser({ session_token: "dev-idb" });
  Object.assign(g, { indexedDB, window: { indexedDB, dispatchEvent: () => true } });
  await pushCloudSave();
  expect(opened).toEqual(["game_saves"]);
  expect(Object.keys((puts[0] as unknown as { idb: object }).idb)).toEqual(["game_saves"]);
});
