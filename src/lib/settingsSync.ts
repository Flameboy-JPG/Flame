// What settings.ts and cloudSave.ts have to agree on. Its own file so cloud
// save does not import settings.ts: that module reads build-time constants as
// it loads, and the first test file to reach it would fix them for the rest.

import { getSessionToken } from "./session";
import { hash64 } from "./stableHash";

/**
 * Present while this browser holds settings the cloud copy does not. A pull
 * restores every key from a copy up to two minutes old, so without it a
 * reload right after changing the theme or muting a channel put the old value
 * back.
 */
export const UNPUSHED_SETTINGS_KEY = "cherri_settings_unpushed";

/**
 * The uploaded wallpaper, as a data URL. It stays on the device it was
 * uploaded on: a 3 MB image is a 4 MB string, and inside the settings blob it
 * was parsed and rewritten on every settings change and put every cloud save
 * over the API's 1 MiB body limit, game saves included.
 */
export const WALLPAPER_KEY = "cherri_wallpaper";

// Which login wrote them, and under which key (it is salted per build).
function mark(settingsKey: string): string | null {
  const token = getSessionToken();
  return token ? `${hash64(token)} ${settingsKey}` : null;
}

/**
 * Called on every settings write. Logged out there is no cloud copy to be
 * ahead of, and a mark left then would make the first pull after logging in
 * keep this browser's settings over the account's.
 */
export function markSettingsUnpushed(settingsKey: string): void {
  try {
    const value = mark(settingsKey);
    if (value) localStorage.setItem(UNPUSHED_SETTINGS_KEY, value);
  } catch {
    // The settings themselves are already saved; a full store only costs the
    // protection, and must not make that write look like it failed.
  }
}

/**
 * The settings key a pull has to leave alone, or null. A mark from another
 * login does not count: that pull is the new session's first, and it takes
 * the account's settings.
 */
export function unpushedSettingsKey(): string | null {
  const value = localStorage.getItem(UNPUSHED_SETTINGS_KEY);
  const key = value?.split(" ")[1];
  return key && value === mark(key) ? key : null;
}

/**
 * The server now holds `pushed`. The mark goes, unless settings were written
 * again while that upload was in flight.
 */
export function settingsPushed(pushed: Record<string, string>): void {
  const key = unpushedSettingsKey();
  if (key && localStorage.getItem(key) === (pushed[key] ?? null)) {
    localStorage.removeItem(UNPUSHED_SETTINGS_KEY);
  }
}
