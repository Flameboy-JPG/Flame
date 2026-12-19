import { afterAll, expect, test } from "bun:test";

// viewAs.ts does its work as it loads, so the fake window goes up first and the
// module is imported fresh (cloudSave.ts imports it too, with no window).
const g = globalThis as Record<string, unknown>;
const KEYS = ["window", "name", "opener", "sessionStorage", "localStorage", "indexedDB", "addEventListener"];
const saved = KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(g, key)] as const);
afterAll(() => {
  for (const [key, desc] of saved) {
    delete g[key];
    if (desc) Object.defineProperty(g, key, desc);
  }
});

function storage(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    get length() {
      return m.size;
    },
  };
}

// An IndexedDB whose methods sit on its prototype, as the real one's do: the
// view renames there so that scramjet's wrapper in a proxied page calls it.
function fakeIndexedDB(calls: string[], names: string[] = []) {
  class Factory {
    open(n: string) {
      calls.push(`open ${n}`);
    }
    deleteDatabase(n: string) {
      calls.push(`delete ${n}`);
    }
    async databases() {
      return names.map((name) => ({ name }));
    }
  }
  return new Factory();
}

const view = { token: "view-token", username: "someone", expiresAt: "2999-01-01T00:00:00.000Z" };
const prefix = `view-as:${view.expiresAt}:`;
const session = storage({ copied_from_owner: "1" });
let mod: typeof import("./viewAs");

test("a view-as window gets storage of its own and leaves the owner's alone", async () => {
  const own = storage({ session_token: "owner-token" });
  const calls: string[] = [];
  Object.assign(g, {
    window: g,
    name: `cherri-view-as:${JSON.stringify(view)}`,
    opener: {},
    sessionStorage: session,
    localStorage: own,
    indexedDB: fakeIndexedDB(calls, ["owners_db", `${prefix}theirs`, "view-as:2020-01-01T00:00:00.000Z:stale"]),
    addEventListener: () => {},
  });

  mod = (await import(`./viewAs.ts?${"fresh"}`)) as typeof import("./viewAs");
  await Promise.resolve();
  // A view long expired is swept; this one, and the owner's own, are not.
  expect(calls).toEqual(["delete view-as:2020-01-01T00:00:00.000Z:stale"]);
  calls.length = 0;
  expect(mod.viewAs).toEqual(view);
  expect(g.name).toBe("");
  expect(g.opener).toBeNull();
  expect(g.localStorage).toBe(session);
  expect(session.getItem("copied_from_owner")).toBeNull();
  expect(session.getItem("session_token")).toBe("view-token");
  expect(own.getItem("session_token")).toBe("owner-token");

  const idb = g.indexedDB as IDBFactory;
  idb.open("theirs");
  idb.deleteDatabase("theirs");
  expect(calls).toEqual([`open ${prefix}theirs`, `delete ${prefix}theirs`]);
  expect((await idb.databases()).map((d) => d.name)).toEqual(["theirs"]);
});

test("a proxied page in the view reads their data, through scramjet's own renaming", () => {
  const calls: string[] = [];
  const page = {
    sessionStorage: session,
    localStorage: storage({ "game.com@save": "owner's" }),
    indexedDB: fakeIndexedDB(calls),
  };
  mod.isolateFrame(page as unknown as Window & typeof globalThis);
  expect(page.localStorage).toBe(session);
  // What scramjet's client then does to the page (client/shared/indexeddb.ts).
  const proto = Object.getPrototypeOf(page.indexedDB) as IDBFactory;
  const open = proto.open;
  proto.open = function (name, version) {
    return open.call(this, `https://game.com@${name}`, version);
  };
  page.indexedDB.open("save");
  expect(calls).toEqual([`open ${prefix}https://game.com@save`]);

  // Its own session store, which a clear does not take the local data with.
  const pageSession = page.sessionStorage as Storage;
  expect(pageSession).not.toBe(session);
  session.setItem("game.com@k", "local");
  pageSession.setItem("game.com@k", "session");
  expect(Object.keys(pageSession)).toEqual(["game.com@k"]);
  pageSession.clear();
  expect(pageSession.getItem("game.com@k")).toBeNull();
  expect(session.getItem("game.com@k")).toBe("local");
});
