import { readJson, writeJson } from "./storage";

// Launcher and Games both read and write this list. The stored shape (a JSON
// array of launch strings under this key) rides in cloud saves, so it must not
// change.
const FAVS_KEY = "cherri_favorites";

// Launch ids of a game source that was removed can no longer open. Saved lists
// ride in cloud saves, so readers drop them instead of a migration rewriting the keys.
export function isRemovedLaunch(launch: unknown): boolean {
  return typeof launch === "string" && launch.startsWith("lumin:");
}

export function getFavs(): string[] {
  const favs = readJson<unknown>(FAVS_KEY, []);
  return Array.isArray(favs) ? favs.filter((f) => !isRemovedLaunch(f)) : [];
}

export function saveFavs(favs: string[]) {
  writeJson(FAVS_KEY, favs);
}
