import { expect, test } from "bun:test";
import { EXTENSIONS_DB, hasInstalledExtensions } from "./installedExtensions";

type Idb = NonNullable<Parameters<typeof hasInstalledExtensions>[0]>;

// An IDBRequest that settles on the next microtask, as a real one settles later.
function request(outcome: unknown) {
  const req = {
    result: undefined as unknown,
    error: null as unknown,
    onsuccess: null as (() => void) | null,
    onerror: null as (() => void) | null,
  };
  queueMicrotask(() => {
    if (outcome instanceof Error) {
      req.error = outcome;
      req.onerror?.();
    } else {
      req.result = outcome;
      req.onsuccess?.();
    }
  });
  return req;
}

// `dbs` maps a database name to its stores, each store to its row count.
function fakeIdb(dbs: Record<string, Record<string, number>>, openError?: Error) {
  const seen = { opened: [] as string[], closed: 0 };
  const idb = {
    databases: async () => Object.keys(dbs).map((name) => ({ name, version: 2 })),
    open: (name: string) => {
      seen.opened.push(name);
      return request(
        openError ?? {
          transaction: (store: string) => {
            if (!(store in dbs[name])) throw new Error("NotFoundError");
            return { objectStore: () => ({ count: () => request(dbs[name][store]) }) };
          },
          close: () => void seen.closed++,
        },
      );
    },
  };
  return { idb: idb as unknown as Idb, seen };
}

test("reads Sapphire's real database and store", async () => {
  const { idb, seen } = fakeIdb({ sapphire_extensions: { extensions: 1 } });
  expect(EXTENSIONS_DB).toBe("sapphire_extensions");
  expect(await hasInstalledExtensions(idb)).toBe(true);
  expect(seen).toEqual({ opened: ["sapphire_extensions"], closed: 1 });
});

test("no database means nothing installed, and it is not opened into existence", async () => {
  const { idb, seen } = fakeIdb({ cherri_roms: { roms: 3 } });
  expect(await hasInstalledExtensions(idb)).toBe(false);
  expect(seen.opened).toEqual([]);
});

test("an empty extensions store means nothing installed", async () => {
  const { idb, seen } = fakeIdb({ [EXTENSIONS_DB]: { extensions: 0, extension_storage: 9 } });
  expect(await hasInstalledExtensions(idb)).toBe(false);
  expect(seen.closed).toBe(1);
});

test("every doubt answers true, so an installed extension is never left unstarted", async () => {
  expect(await hasInstalledExtensions(undefined)).toBe(true);
  // Firefox before 126 and older Safari have no databases().
  expect(await hasInstalledExtensions({ open: () => request({}) } as unknown as Idb)).toBe(true);

  const listing = fakeIdb({ [EXTENSIONS_DB]: { extensions: 0 } });
  listing.idb.databases = () => Promise.reject(new Error("SecurityError"));
  expect(await hasInstalledExtensions(listing.idb)).toBe(true);

  const opening = fakeIdb({ [EXTENSIONS_DB]: { extensions: 0 } }, new Error("UnknownError"));
  expect(await hasInstalledExtensions(opening.idb)).toBe(true);

  const noStore = fakeIdb({ [EXTENSIONS_DB]: {} });
  expect(await hasInstalledExtensions(noStore.idb)).toBe(true);
  expect(noStore.seen.closed).toBe(1);
});
