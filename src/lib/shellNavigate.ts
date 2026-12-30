/** Sends the page somewhere through the browser shell, so the tab's address
 * bar and history follow, or runs `fallback` (the router's navigate, or a new
 * window) when there is no shell. The shell is `window.parent`: a shell tab is
 * its own parent, and a page in a frame inside the shell finds the shell
 * there. `target` is what the shell understands (flame://x or a search), and
 * is usually not the route the fallback goes to. */
export function navigateShell(target: string, fallback: () => void): void {
  if (window.parent?.__flameNavigate) window.parent.__flameNavigate(target);
  else fallback();
}

/** Like navigateShell, but the shell opens the target in its Browser tab
 * (reusing that tab when one is open) instead of navigating the current
 * tab, so Home stays where it is. Falls back the same way with no shell. */
export function openInBrowserShell(target: string, fallback: () => void): void {
  if (window.parent?.__flameOpenInBrowser)
    window.parent.__flameOpenInBrowser(target);
  else fallback();
}

// Ad creatives (a bad VAST in AnyClip's player) run in our window or a
// same-origin frame and can send this tab elsewhere with no click. Our own
// script navigations off the site call allowLeave() first; link clicks the
// user made go through. Opening a new tab is untouched. Browsers without the
// Navigation API are not guarded, and a creative in a cross-origin frame is
// already blocked by Chrome without a user gesture.
let leaving = false;

export function allowLeave(): void {
  leaving = true;
}

export function guardLeaving(): void {
  if (!("navigation" in window)) return;
  window.navigation.addEventListener("navigate", (e) => {
    if (leaving) {
      leaving = false;
      return;
    }
    if (e.userInitiated || new URL(e.destination.url).origin === location.origin) return;
    e.preventDefault();
  });
}

// The rewarded tag (public/rq.js) puts its settings on window.avConfig as it
// starts. The file sent on 2026-11-19 has `implicit: false`: the ad waits for
// a click on an element marked for it. The app has none, and the tag could not
// see one inside the shadow root, so as sent it would never show. This turns
// the flag on as the config is assigned, so the ad opens on page load as it
// did before, a replaced file needs no edit, and one that already opens on
// load is left as it is.
type AdConfig = { slots?: { type?: string; extraOptions?: { implicit?: boolean } }[] };

export function showRewardedOnLoad(target: object = window): void {
  let config: AdConfig | undefined;
  Object.defineProperty(target, "avConfig", {
    configurable: true,
    get: () => config,
    set(next: AdConfig | undefined) {
      for (const slot of next?.slots ?? []) if (slot.type === "rewarded") (slot.extraOptions ??= {}).implicit = true;
      config = next;
    },
  });
}

// The tag shows its ad once per request, so a page change asks again. The tag's
// own cookie (15s after a view in the 2026-11-19 file) decides whether the new
// request is made at all. Before the tag has loaded, and for staff and dev
// hosts where it never does, there is no window.av and this does nothing.
type AdSlot = { type?: string; lifecycle?: string; triggerRefresh?: () => void };

export function showRewardedAgain(target: { av?: { slots?: AdSlot[] } } = window as { av?: { slots?: AdSlot[] } }): void {
  try {
    for (const slot of target.av?.slots ?? []) {
      // A refresh tears the slot down, so not while its ad is on screen.
      if (slot.type === "rewarded" && slot.lifecycle !== "opened" && slot.lifecycle !== "granted") slot.triggerRefresh?.();
    }
  } catch {
    // Their code, called from a React effect: a throw here must not take the shell down.
  }
}
