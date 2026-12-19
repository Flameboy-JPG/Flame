/** A JSON value out of localStorage. A missing or empty key, text that is not
 * JSON and a blocked localStorage all read as `fallback`. The parsed value is
 * returned as stored with no shape check (old clients and hand edits leave
 * anything there), so a caller that needs an array still tests for one. */
export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Throws exactly as setItem does when storage is full or blocked: whether a
 * failed save matters is the caller's call, so it is not swallowed here. */
export function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

/** Keys that name this device (the install ids, the signed device id and its
 * stamps, the anonymous presence id). They are minted per device, so cloud
 * save, export and import must neither carry them to another device nor let a
 * reset hand this one a new identity. `cherri_dev` is a prefix on purpose: it
 * covers cherri_device, cherri_device_synced and the stamps beside the signed
 * id. Mirrored by DEVICE_LOCAL_KEY_PREFIXES in server/lib/cloudSaves.ts. */
export function isDeviceKey(key: string): boolean {
  return key.startsWith("cherri_dev") || key === "cherri_visitor_token";
}
