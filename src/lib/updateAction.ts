// Hosts that serve the official repo. jsDelivr's other hostnames are the same
// files from the same push, so a copy on one of them is still "the official
// link" and reloading it is the whole fix.
const OFFICIAL_HOSTS = new Set(["cdn.jsdelivr.net", "fastly.jsdelivr.net", "gcore.jsdelivr.net"]);

export type UpdateAction = "none" | "reload" | "official";

export function updateAction(current: string, latest: unknown, href: string, base: string): UpdateAction {
  // A dirty or dev build has no meaningful id to compare, and a malformed
  // answer must never nag anyone.
  if (typeof latest !== "string" || !latest || current === latest || current === "dev" || current.endsWith("-dirty"))
    return "none";
  let here: URL;
  let official: URL;
  try {
    here = new URL(href);
    official = new URL(base);
  } catch {
    return "none";
  }
  const repo = official.pathname.split("@")[0];
  return OFFICIAL_HOSTS.has(here.hostname) && here.pathname.startsWith(repo) ? "reload" : "official";
}

export const RELOAD_GUARD_MS = 60_000;

/** Loop guard so an automatic or forced reload cannot spin if a stale cache
 * serves the same build back immediately after reloading. */
export function canAutoReload(lastAt: number, now = Date.now()): boolean {
  return !Number.isFinite(lastAt) || lastAt <= 0 || now - lastAt >= RELOAD_GUARD_MS;
}
