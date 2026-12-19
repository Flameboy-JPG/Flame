// Generic cloud save sync: dumps this frame's localStorage + IndexedDB and
// syncs it to the user's account so it follows them across devices/browsers.
// Only ever sees storage belonging to the origin this code runs in — a
// cross-origin game iframe's storage isn't reachable from here at all
// (browser same-origin policy), so this only covers Cherri's own origin and
// anything proxied to look same-origin (e.g. via Riptide).

import {
  EXTENSIONS_DB,
  EXTENSIONS_KEY_PATH,
  EXTENSIONS_STORE,
} from "./installedExtensions";
import {
  settingsPushed,
  unpushedSettingsKey,
  UNPUSHED_SETTINGS_KEY,
  WALLPAPER_KEY,
} from "./settingsSync";
import { authHeaders, getSessionToken } from "./session";
import { stableHash } from "./stableHash";
import { isDeviceKey } from "./storage";
import { VIEW_AS_DB_PREFIX, viewAs } from "./viewAs";

// chat_last_channel changes on every channel click, so a pull (up to 2 min
// stale) would put you back in an old channel.
// cherri_proxy_cookies is a proxied-site cookie jar frozen in early September,
// when the code that kept it current was dropped: nothing reads it, and unless
// it is skipped every push uploads it again and every pull puts it back.
const SKIP_KEYS = new Set([
  "session_token",
  "chat_last_channel",
  "cherri_proxy_cookies",
  UNPUSHED_SETTINGS_KEY,
  WALLPAPER_KEY,
]);
// The music queue is rewritten constantly and can run to hundreds of KB; it
// pushed saves over the body limit so they silently stopped updating.
// Mirrored by DEVICE_LOCAL_KEY_PREFIXES in server/lib/cloudSaves.ts.
const SKIP_KEY_PREFIXES = ["cherri_music_queue"];
// Device ids are minted per device: a save that carried one would hand an
// account's id to its other devices and to every shared PC it signs in on.
const skipKey = (key: string) =>
  SKIP_KEYS.has(key) || SKIP_KEY_PREFIXES.some((p) => key.startsWith(p)) || isDeviceKey(key);

// Binary stores can't be synced: JSON turns an ArrayBuffer into {} and a
// Uint8Array into one key per byte. They were still read in full every two
// minutes and on every tab hide (the user's whole ROM library among them) and
// fed through the hash, which on a Chromebook with one ROM loaded stalled the
// page for seconds. Skipped by name so they aren't even opened; any other
// binary record is dropped by hasBinary below.
// cherri_dev is the device id's own copy; see skipKey. Cache Storage is not
// synced at all, so its cherri_dev cache needs no entry.
// A view-as window's databases are someone else's save (see viewAs.ts). In
// that window the extensions are left out: an installed extension is code
// anyone can load from a file, and it would run in the owner's browser.
const SKIP_DBS = new Set(["cherri_roms", "cherri_dev"]);
const skipDb = (name: string) =>
  SKIP_DBS.has(name) ||
  name.startsWith("EmulatorJS") ||
  name.startsWith(VIEW_AS_DB_PREFIX) ||
  (!!viewAs && name === EXTENSIONS_DB);

function hasBinary(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== "object") return false;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof Blob) return true;
  if (depth > 8) return false;
  for (const v of Object.values(value)) if (hasBinary(v, depth + 1)) return true;
  return false;
}

/** Fired after a pull has written restored data back into this frame, so UI
 * that read localStorage on mount can re-check it. */
export const CLOUD_SAVE_RESTORED = "cherri:cloudsave-restored";

function dumpLocalStorage(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || skipKey(key)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) out[key] = value;
  }
  return out;
}

// `keep` is one key the cloud copy must not overwrite.
function restoreLocalStorage(data: Record<string, string> | null, keep: string | null) {
  if (!data) return;
  for (const [key, value] of Object.entries(data)) {
    if (skipKey(key) || key === keep) continue;
    localStorage.setItem(key, value);
  }
}

type IdbDump = Record<
  string,
  { version: number; stores: Record<string, { key: unknown; value: unknown }[]> }
>;

async function dumpIndexedDB(): Promise<IdbDump> {
  const out: IdbDump = {};
  if (!("indexedDB" in window) || !indexedDB.databases) return out;

  const dbInfos = await indexedDB.databases();
  for (const info of dbInfos) {
    if (!info.name || skipDb(info.name)) continue;
    let db: IDBDatabase | null = null;
    try {
      db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(info.name!);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const stores: Record<string, { key: unknown; value: unknown }[]> = {};
      for (const storeName of Array.from(db.objectStoreNames)) {
        const records: { key: unknown; value: unknown }[] = await new Promise(
          (resolve, reject) => {
            const tx = db!.transaction(storeName, "readonly");
            const store = tx.objectStore(storeName);
            const items: { key: unknown; value: unknown }[] = [];
            const cursorReq = store.openCursor();
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor) {
                if (!hasBinary(cursor.value)) items.push({ key: cursor.key, value: cursor.value });
                cursor.continue();
              } else resolve(items);
            };
            cursorReq.onerror = () => reject(cursorReq.error);
          },
        );
        stores[storeName] = records;
      }
      out[info.name] = { version: info.version ?? 1, stores };
    } catch {
      // best-effort; skip databases we can't read
    } finally {
      db?.close();
    }
  }
  return out;
}

async function restoreIndexedDB(data: IdbDump | null) {
  if (!data || !("indexedDB" in window)) return;
  for (const [dbName, { version, stores }] of Object.entries(data)) {
    // Copies uploaded before SKIP_DBS hold `{}` where the ROM bytes were;
    // restoring them would overwrite real data with nothing.
    if (skipDb(dbName)) continue;
    try {
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName, version);
        req.onupgradeneeded = () => {
          const upgradeDb = req.result;
          for (const storeName of Object.keys(stores)) {
            if (!upgradeDb.objectStoreNames.contains(storeName)) {
              // Sapphire saves an extension without passing a key, so a store
              // made here with no keyPath failed every later install with a
              // DataError. That took this restore beating Sapphire's load on
              // boot; now that Sapphire loads on demand, a restore is normally
              // what creates the store.
              const sapphireStore =
                dbName === EXTENSIONS_DB && storeName === EXTENSIONS_STORE;
              upgradeDb.createObjectStore(
                storeName,
                sapphireStore ? { keyPath: EXTENSIONS_KEY_PATH } : undefined,
              );
            }
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      for (const [storeName, records] of Object.entries(stores)) {
        if (!db.objectStoreNames.contains(storeName)) continue;
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        for (const { key, value } of records) {
          store.put(value, key as IDBValidKey);
        }
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      }
      db.close();
    } catch {
      // best-effort; skip databases we can't restore
    }
  }
}

// The newest save time the server has reported to this document, and the login
// it was reported to. Profile shows "Last backed up", and downloaded the whole
// save again to read this one field.
let seen: { token: string; at: string } | null = null;

function sawSaveAt(at: unknown): string | undefined {
  const token = getSessionToken();
  if (typeof at !== "string" || !at || !token) return undefined;
  // ISO strings off the server's clock, so they order as text.
  if (seen?.token !== token || at > seen.at) seen = { token, at };
  return at;
}

/**
 * When the cloud copy was last written, as far as a push or a pull has told
 * this document. Null until one has answered, for an account with no save,
 * and after another login.
 */
export function lastCloudSaveAt(): string | null {
  return seen && seen.token === getSessionToken() ? seen.at : null;
}

// The pull this document has made, or is making, for the login it was made
// under. The shell pulls at boot and Games, Launcher and Emulator each pulled
// again on mount: a full download and a rewrite of every key per visit, which
// also put back anything changed since the last push.
let pull: { token: string; done: Promise<boolean> } | null = null;

/** `force` is for an explicit "restore from cloud": it downloads again even
 * though this document has already pulled, and replaces settings this browser
 * has not pushed yet, which any other pull leaves alone. */
export async function pullCloudSave(force?: boolean): Promise<void> {
  const token = getSessionToken();
  if (!token) return;
  // `=== true` so the function can be handed to a listener, whose event
  // argument would otherwise read as force.
  if (force !== true && pull?.token === token) return void (await pull.done);
  const mine = { token, done: restoreFromCloud(force === true) };
  pull = mine;
  // A failed pull is forgotten, so the next page to ask tries again.
  if (!(await mine.done) && pull === mine) pull = null;
}

async function restoreFromCloud(force: boolean): Promise<boolean> {
  try {
    // A view-as window takes the copy from every address they have used the
    // site at, not only this one's. The server lists them oldest first, so
    // the newest wins a key two of them hold.
    const res = await fetch(
      viewAs ? "/api/saves" : `/api/saves?origin=${encodeURIComponent(location.origin)}`,
      { headers: authHeaders() },
    );
    if (!res.ok) return false;
    const data = await res.json();
    sawSaveAt(data.updatedAt);
    const copies: { ls: Record<string, string> | null; idb: IdbDump | null }[] = viewAs
      ? Object.keys(data.ls ?? {}).map((origin) => ({ ls: data.ls[origin], idb: data.idb?.[origin] ?? null }))
      : [data];
    for (const copy of copies) {
      restoreLocalStorage(copy.ls, force ? null : unpushedSettingsKey());
      await restoreIndexedDB(copy.idb);
    }
    window.dispatchEvent(new Event(CLOUD_SAVE_RESTORED));
    return true;
  } catch {
    // offline / server unreachable — not fatal, keep local state
    return false;
  }
}

// The digest of the last payload the server accepted. The interval and the
// tab-hide/unload hooks all call pushCloudSave; without this each one shipped
// (and the server parsed and rewrote) the whole dump whether or not anything
// had changed.
let lastPushedHash: string | null = null;
// The last payload the server stored, as opposed to refused as too large.
let lastStoredHash: string | null = null;
/** `ok`: the server holds what this browser had when the upload was made. */
export type CloudPush = { ok: boolean; updatedAt?: string };
let pushing: Promise<CloudPush> | null = null;

// fetch keepalive (what lets an unload-time request outlive the page) caps the
// body at 64 KB across all in-flight keepalive requests; a larger body is
// rejected outright. Bigger dumps go as a normal request, which the earlier
// tab-hide push will usually have sent already.
const KEEPALIVE_MAX_BYTES = 60 * 1024;
// What PUT /api/saves accepts: no bodyLimit is set on the route, so this is
// the server's default. If the route is ever given a larger one, raise this
// with it, or saves between the two sizes are never sent.
const API_BODY_LIMIT_BYTES = 1024 * 1024;

export function pushCloudSave(): Promise<CloudPush> {
  // A view-as window holds every address's copy laid together; uploaded, it
  // would replace their copy for this one address with all of them.
  if (!getSessionToken() || viewAs) return Promise.resolve({ ok: false });
  // A call made during an upload is answered by that upload. It used to
  // resolve at once having done nothing, which a "Back up now" pressed during
  // the two-minute autosave could not tell from a backup.
  pushing ??= upload().finally(() => {
    pushing = null;
  });
  return pushing;
}

async function upload(): Promise<CloudPush> {
  try {
    const ls = dumpLocalStorage();
    const idb = await dumpIndexedDB();
    const hash = stableHash({ ls, idb });
    if (hash === lastPushedHash) {
      // Refused as too large, and nothing has changed since.
      if (hash !== lastStoredHash) return { ok: false };
      // A setting changed and changed back never uploads, and its mark would
      // otherwise stay and hold off another device's newer settings.
      settingsPushed(ls);
      return { ok: true, updatedAt: lastCloudSaveAt() ?? undefined };
    }
    const body = JSON.stringify({ origin: location.origin, ls, idb, hash });
    // Already over the limit in characters, and bytes are never fewer, so the
    // 413 is certain. Sending it anyway uploaded megabytes to be turned away
    // every time a large save changed, which for an emulator is every autosave.
    if (body.length > API_BODY_LIMIT_BYTES) {
      lastPushedHash = hash;
      return { ok: false };
    }
    const res = await fetch("/api/saves", {
      method: "PUT",
      headers: authHeaders(true),
      body,
      keepalive: body.length <= KEEPALIVE_MAX_BYTES,
    });
    // A 413 comes back for this exact payload every time (the API's body limit
    // is 1 MiB), and retrying re-serialized and re-uploaded megabytes every two
    // minutes and on every tab hide. Wait for the data to change instead.
    if (res.ok || res.status === 413) lastPushedHash = hash;
    if (!res.ok) return { ok: false };
    lastStoredHash = hash;
    settingsPushed(ls);
    try {
      return { ok: true, updatedAt: sawSaveAt((await res.json())?.updatedAt) };
    } catch {
      // Stored all the same. Only the reply went unread, as it does when the
      // page is unloading.
      return { ok: true };
    }
  } catch {
    // best-effort
    return { ok: false };
  }
}
