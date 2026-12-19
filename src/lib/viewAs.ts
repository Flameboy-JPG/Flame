// An owner signed in as someone else (POST /api/mod/view-as), in a window of
// its own. localStorage and IndexedDB belong to the origin, so the
// owner's own tabs share them: a pull here would write that person's save over
// the owner's, and the owner's cloud save would then upload it. This window
// swaps in storage of its own before any other module reads it, which is why
// main.tsx imports this file first and it imports nothing.
//
// What the token may not do, because it would act on this browser rather than
// on their account, is viewAsRefused in server/lib/auth.ts.

export type ViewAs = { token: string; username: string; expiresAt: string };

// The token comes over in window.name, cleared as soon as it is read, and is
// kept only in this tab's sessionStorage, so a reload stays in the view.
const NAME_PREFIX = "cherri-view-as:";
const SESSION_KEY = "cherri_view_as";

/** Every view-as window's IndexedDB databases start with this; the owner's
 * own cloud save skips them. */
export const VIEW_AS_DB_PREFIX = "view-as:";

// Whether this load is the one window.open made, not a reload.
let fresh = false;

function read(): ViewAs | null {
  try {
    if (window.name.startsWith(NAME_PREFIX)) {
      fresh = true;
      // window.open copied the owner's sessionStorage into this tab.
      sessionStorage.clear();
      sessionStorage.setItem(SESSION_KEY, window.name.slice(NAME_PREFIX.length));
      window.name = "";
      window.opener = null;
    }
    const v = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as ViewAs | null;
    return v && typeof v.token === "string" && typeof v.username === "string" ? v : null;
  } catch {
    return null;
  }
}

export const viewAs = read();

// Databases are renamed per view, so two views never share one and a view
// never opens the owner's.
const dbPrefix = viewAs ? `${VIEW_AS_DB_PREFIX}${viewAs.expiresAt}:` : "";
// What this view has opened, up here or in a proxied page, for pagehide.
const opened = new Set<string>();
const renamed = new WeakSet<object>();

// On the prototype, not the instance: in a proxied page scramjet wraps
// IDBFactory.prototype.open to put the site's origin in front of the name,
// and its wrapper has to end up here or the page opens the owner's copy.
function renameDatabases(proto: IDBFactory): void {
  if (renamed.has(proto)) return;
  renamed.add(proto);
  const { open, deleteDatabase, databases } = proto;
  proto.open = function (name, version) {
    opened.add(name);
    return open.call(this, dbPrefix + name, version);
  };
  proto.deleteDatabase = function (name) {
    return deleteDatabase.call(this, dbPrefix + name);
  };
  if (databases) {
    proto.databases = async function () {
      return (await databases.call(this)).flatMap((d) =>
        d.name?.startsWith(dbPrefix) ? [{ ...d, name: d.name.slice(dbPrefix.length) }] : [],
      );
    };
  }
}

// Its keys are its own enumerable properties, as a real Storage's are:
// scramjet's wrapper finds a page's keys with Object.keys.
class MemoryStorage {
  [key: string]: unknown;
  getItem(key: string): string | null {
    return Object.hasOwn(this, key) ? String(this[key]) : null;
  }
  setItem(key: string, value: string): void {
    this[key] = String(value);
  }
  removeItem(key: string): void {
    delete this[key];
  }
  clear(): void {
    for (const key of Object.keys(this)) delete this[key];
  }
  key(index: number): string | null {
    return Object.keys(this)[index] ?? null;
  }
  get length(): number {
    return Object.keys(this).length;
  }
}

// Proxied pages' sessionStorage, shared by every page in this window while it
// is open. Not the tab's real one, which holds the view's localStorage:
// scramjet keys both as host@key, so a page clearing its session would have
// cleared its local data too.
let pageSession: MemoryStorage | null = null;

/** Hands a proxied page in a view-as window that person's data. Called from
 * lib/proxy/boot.ts on every page, before scramjet wraps the page's storage
 * and IndexedDB; does nothing in any other window. */
export function isolateFrame(w: Window & typeof globalThis): void {
  if (!viewAs) return;
  pageSession ??= new MemoryStorage();
  Object.defineProperty(w, "localStorage", { value: w.sessionStorage, configurable: true, writable: true });
  Object.defineProperty(w, "sessionStorage", { value: pageSession, configurable: true, writable: true });
  renameDatabases(Object.getPrototypeOf(w.indexedDB) as IDBFactory);
}

if (viewAs) {
  // sessionStorage stands in for localStorage: it is this tab's alone, lasts
  // across a reload, and an /embed frame of the app inside this tab reads the
  // same one, so it is in the view too.
  const own = window.localStorage;
  Object.defineProperty(window, "localStorage", { value: sessionStorage, configurable: true });
  localStorage.setItem("session_token", viewAs.token);
  // Another tab of the owner's signing in or out must not reach this one.
  window.addEventListener(
    "storage",
    (e) => {
      if (e.storageArea === own) e.stopImmediatePropagation();
    },
    true,
  );

  // Dropped when the window goes; one a crash leaves behind is skipped by the
  // owner's cloud save and reused by nothing.
  const idb = window.indexedDB as IDBFactory | undefined;
  if (idb) {
    const drop = idb.deleteDatabase.bind(idb);
    const list = idb.databases?.bind(idb);
    renameDatabases(Object.getPrototypeOf(idb) as IDBFactory);
    window.addEventListener("pagehide", () => {
      for (const name of opened) drop(dbPrefix + name);
    });
    // A window that went without a pagehide (a crash, a killed tab) left its
    // copies behind; each new view drops every one whose hour is up.
    if (fresh && list) {
      void list().then((dbs) => {
        for (const { name } of dbs) {
          const until = name && /^view-as:(.+?Z):/.exec(name)?.[1];
          if (until && Date.parse(until) < Date.now()) drop(name);
        }
      });
    }
  }
}

/** Opens what POST /api/mod/view-as returned in a new window at `url`; false
 * when the browser blocked it. */
export function openViewAs(view: ViewAs, url: string): boolean {
  return !!window.open(url, NAME_PREFIX + JSON.stringify(view));
}
