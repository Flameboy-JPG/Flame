const DB_NAME = "cherri_roms";
const DB_VERSION = 1;
const STORE = "roms";

export interface StoredRom {
  id: string;
  name: string;
  system: string;
  filename: string;
  sizeBytes: number;
  createdAt: string;
  data: ArrayBuffer;
}

export type RomMeta = Omit<StoredRom, "data">;

const SYSTEM_BY_EXT: Record<string, string> = {
  nes: "nes",   fds: "nes",
  smc: "snes",  sfc: "snes",
  gb:  "gb",    gbc: "gb",
  gba: "gba",
  md:  "segaMD", gen: "segaMD", smd: "segaMD",
  gg:  "segaGG", sms: "segaMS",
  n64: "n64",   z64: "n64",    v64: "n64",
  nds: "nds",
  psx: "psx",   bin: "psx",    cue: "psx",
  pce: "pce",
  a26: "atari2600", a78: "atari7800",
};

export function systemFromFilename(filename: string): string | null {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return SYSTEM_BY_EXT[ext] ?? null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveRom(rom: StoredRom): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(rom);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listRoms(): Promise<RomMeta[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () =>
      resolve(req.result.map(({ data: _d, ...rest }) => rest));
    req.onerror = () => reject(req.error);
  });
}

export async function getRomBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => {
      if (!req.result) { resolve(null); return; }
      resolve(new Blob([req.result.data as ArrayBuffer], { type: "application/octet-stream" }));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRom(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
