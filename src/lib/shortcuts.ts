// The new tab's shortcut tiles: Flame's Home and Fern's new tab read and
// write the same saved list.
import { SCHEME, internalRest, isInternalUrl } from "./internalPages";
import { writeJson } from "./storage";
import { navigateShell, openInBrowserShell } from "./shellNavigate";
import { launchQuery } from "./assetUrl";

export type Shortcut = {
  id: string;
  label: string;
  url: string;
  favicon?: string;
  isInternal?: boolean;
};

// Shortcuts everyone gets, whatever their saved list says. They are merged in
// on load rather than only seeded into the defaults, because a saved list
// wins over the defaults and most people saved theirs long ago. Pinned
// entries have no remove button.
// A function, not a list: assetUrl() answers differently once the loader has
// named its image mirror, which can be after this module is evaluated.
const pinnedShortcuts = (): Shortcut[] => [];
export const PINNED_IDS = new Set(pinnedShortcuts().map((s) => s.id));

function withPinned(list: Shortcut[]): Shortcut[] {
  const pinned = pinnedShortcuts();
  // A saved copy is swapped for today's in its saved place: the icon address
  // in it belongs to the build that saved it.
  const fresh = list.map((s) => pinned.find((p) => p.id === s.id) ?? s);
  const missing = pinned.filter(
    (p) => !fresh.some((s) => s.id === p.id || s.url === p.url),
  );
  return missing.length ? [...fresh, ...missing] : fresh;
}

const OWN_PAGES: Shortcut[] = [
  { id: "games", label: "Games", url: `${SCHEME}g` },
  { id: "ai", label: "AI", url: `${SCHEME}assistant` },
  { id: "music", label: "Music", url: `${SCHEME}music` },
  // The icon comes from the page registry via getShortcutIcon, so nothing
  // else is needed here.
  { id: "chat", label: "Chat", url: `${SCHEME}chat` },
];

// Fern's are its old site's quick apps, most used first, less Roblox and
// Movies, which needed that site's own launch code. GeForce NOW sits beside
// Games. Only a visitor with nothing saved sees a change here.
const defaultShortcuts = () => withPinned(
  typeof __FERN_BRAND__ !== "undefined" && __FERN_BRAND__
    ? [
        { id: "yt", label: "YouTube", url: "https://youtube.com" },
        { id: "tt", label: "TikTok", url: "https://www.tiktok.com" },
        { id: "dc", label: "Discord", url: "https://discord.com/app" },
        { id: "tw", label: "Twitter/X", url: "https://x.com" },
        { id: "gl", label: "Google", url: "https://www.google.com" },
        { id: "gfn", label: "GeForce NOW", url: "https://play.geforcenow.com" },
        ...OWN_PAGES,
      ]
    : OWN_PAGES,
);

const STORAGE_KEY = "flame_shortcuts";

export function getFaviconUrl(url: string): string {
  try {
    const urlObj = new URL(url.startsWith("http") ? url : `https://${url}`);
    return `https://www.google.com/s2/favicons?domain=${urlObj.hostname}&sz=64`;
  } catch {
    return "";
  }
}

export function loadShortcuts(): Shortcut[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        const supported = parsed.filter(
          // Aether, TouStream, P-Stream and Hellfire were pinned shortcuts;
          // saved lists still carry them, and a pinned entry has no remove
          // button.
          (shortcut) =>
            shortcut?.url !== "flame://youtube" &&
            shortcut?.id !== "hellfire" &&
            shortcut?.id !== "aether" &&
            shortcut?.id !== "toustream" &&
            shortcut?.id !== "pstream",
        );
        if (supported.length > 0) return withPinned(supported);
      }
    }
  } catch (e) {
    console.error("Failed to load shortcuts:", e);
  }
  return defaultShortcuts();
}

export function saveShortcuts(shortcuts: Shortcut[]) {
  writeJson(STORAGE_KEY, shortcuts);
}

/** A typed-in shortcut; `id` keeps an edited one in its place. */
export function makeShortcut(label: string, url: string, id = Date.now().toString()): Shortcut {
  const isInternal = isInternalUrl(url);
  return { id, label, url, isInternal, favicon: isInternal ? undefined : getFaviconUrl(url) };
}

function shortcutTarget(url: string) {
  const rest = internalRest(url);
  const rawUrl = rest !== null || url.startsWith("http") ? url : `https://${url}`;
  return { rest, rawUrl };
}

export function openShortcut(url: string, navigate: (to: string) => void): void {
  if (!url) return;
  const { rest, rawUrl } = shortcutTarget(url);
  navigateShell(rawUrl, () => navigate(rest !== null ? `/${rest}` : `/?${launchQuery(rawUrl)}`));
}

/** Home's tiles: the target opens in the shell's Browser tab, so the Home
 * tab itself is left alone. With no shell it goes where openShortcut goes. */
export function openShortcutInBrowser(url: string, navigate: (to: string) => void): void {
  if (!url) return;
  const { rest, rawUrl } = shortcutTarget(url);
  openInBrowserShell(rawUrl, () => navigate(rest !== null ? `/${rest}` : `/?${launchQuery(rawUrl)}`));
}
