/**
 * Pure helpers for cloud saves, kept apart from the route so they can be
 * tested without a database.
 */

export const MAX_BLOB_BYTES = 4 * 1024 * 1024;
export const MAX_ORIGIN_LENGTH = 200;

/** localStorage keys that are per-device state, not save data. The playback
 * queue is rewritten constantly and can run to hundreds of KB, which pushed
 * whole saves past the body limit so they stopped updating. The device ids
 * (cherri_dev* covers cherri_device, cherri_device_synced and the signed id;
 * cherri_visitor_token is the presence id) must not follow an account to other
 * devices, and rows uploaded before the client skipped them are scrubbed here
 * on read. Keep in sync with SKIP_KEY_PREFIXES and isDeviceKey in
 * src/lib/cloudSave.ts and src/lib/storage.ts. */
const DEVICE_LOCAL_KEY_PREFIXES = ["cherri_music_queue", "cherri_dev", "cherri_visitor_token"];

export function isDeviceLocalKey(key: string): boolean {
  return DEVICE_LOCAL_KEY_PREFIXES.some((p) => key.startsWith(p));
}

/** Drops device-local keys from a parsed localStorage dump, in place, so
 * copies uploaded before the client stopped sending them don't keep the row
 * oversized or get restored over a newer queue. */
export function stripDeviceLocalKeys<T>(ls: T): T {
  if (ls && typeof ls === "object" && !Array.isArray(ls))
    for (const key of Object.keys(ls)) if (isDeviceLocalKey(key)) delete (ls as Record<string, unknown>)[key];
  return ls;
}

/** A stored `ls` string, ready to be spliced into a response body. The stored
 * copy is JSON.stringify output, so sending it as it is gives the same bytes
 * as parsing it and letting Fastify stringify it again, without doing either
 * to a blob that can run to megabytes. Rows saved before uploads were stripped
 * can still hold a device-local key; only those are parsed. The substring test
 * also matches the name inside a value, which only costs that row the parse. */
export function lsForResponse(lsJson: string): string {
  if (!DEVICE_LOCAL_KEY_PREFIXES.some((p) => lsJson.includes(p))) return lsJson;
  return JSON.stringify(stripDeviceLocalKeys(JSON.parse(lsJson)));
}

export type OriginRow = {
  origin: string;
  ls: string;
  idb: string | null;
};

/**
 * Splits a legacy per-user blob (`{ [origin]: data }` for both columns) into
 * one row per origin. Origins that appear in either map get a row; a missing
 * side becomes `{}` / null so the row still round-trips.
 */
export function splitLegacyBlob(lsJson: string, idbJson: string | null): OriginRow[] {
  const lsMap = parseMap(lsJson);
  const idbMap = idbJson ? parseMap(idbJson) : {};
  const origins = new Set([...Object.keys(lsMap), ...Object.keys(idbMap)]);
  const rows: OriginRow[] = [];
  for (const origin of origins) {
    if (!origin || origin.length > MAX_ORIGIN_LENGTH) continue;
    rows.push({
      origin,
      ls: JSON.stringify(lsMap[origin] ?? {}),
      idb: origin in idbMap ? JSON.stringify(idbMap[origin]) : null,
    });
  }
  return rows;
}

function parseMap(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
