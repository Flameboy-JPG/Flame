// Where Sapphire keeps what is installed: DB_NAME, EXT_STORE and that store's
// keyPath in @x8r/sapphire/src/db.ts. They are repeated here because importing
// that file pulls in the whole vendor-sapphire chunk, which is the download
// this check exists to avoid.
export const EXTENSIONS_DB = "sapphire_extensions";
export const EXTENSIONS_STORE = "extensions";
export const EXTENSIONS_KEY_PATH = "id";

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/**
 * Whether Sapphire has an extension to start. Every doubt answers true:
 * loading it for nothing costs a download, not loading it leaves an installed
 * extension dead until the user happens to open the Extensions page.
 */
export async function hasInstalledExtensions(
  idb: Pick<IDBFactory, "databases" | "open"> | undefined = globalThis.indexedDB,
): Promise<boolean> {
  try {
    // open() creates a database that is missing, so only databases() can say
    // it is not there. Browsers without it keep loading Sapphire on every boot.
    if (!idb?.databases) return true;
    if (!(await idb.databases()).some((d) => d.name === EXTENSIONS_DB)) return false;
    const db = await done(idb.open(EXTENSIONS_DB));
    try {
      return (await done(db.transaction(EXTENSIONS_STORE).objectStore(EXTENSIONS_STORE).count())) > 0;
    } finally {
      // Left open, this connection would block Sapphire's own version upgrade.
      db.close();
    }
  } catch {
    return true;
  }
}
