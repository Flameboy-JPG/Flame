// Ad scripts mark the address with a hash of their own while an ad is up
// (#goog_rewarded, #google_vignette) and take it off again with history.back().
// Under a HashRouter that hash is a route nobody has, so the whole app was
// swapped for "Page not found" behind the ad. The hash has to stay in the
// address, because the ad script closes its ad when it goes; so it is the
// router that is kept from hearing about it.

export type HashWindow = Pick<Window, "location" | "history" | "addEventListener">;

/** A hash the router owns: none at all, or a path. */
export const isRouteHash = (hash: string) => hash === "" || hash === "#" || hash.startsWith("#/");

export function guardHashRoutes(win: HashWindow = window): void {
  // Opened or reloaded with such a hash already there: nothing is showing an
  // ad yet, so it is dropped and the app starts at its front page.
  if (!isRouteHash(win.location.hash)) {
    win.history.replaceState(win.history.state, "", win.location.pathname + win.location.search);
  }
  // Registered before the router mounts, and capturing, so this runs first.
  // ponytail: an ad script that clears its hash instead of going back lands
  // the app on the front page; remember the last route here if one ever does.
  win.addEventListener(
    "popstate",
    (e) => {
      if (!isRouteHash(win.location.hash)) e.stopImmediatePropagation();
    },
    true,
  );
}
