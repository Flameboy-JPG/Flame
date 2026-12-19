// src/lib/externals.ts loads Google Analytics a moment after it is imported,
// in every build, and NewTab.tsx imports it (for loadStyle). Left alone, every
// design drawn with this kit would report a page view to the site's property.
// Its loader skips a script whose address is already in <head>, so each tag's
// address is put there first, on a script the browser never fetches (a
// text/plain one is a data block). The addresses are read out of externals.ts
// by build-docs.mjs, which fails if it finds none: nothing to keep in step.
// Ads need nothing: they are off outside a production build.
import { ANALYTICS_TAGS } from "./pages/pages.generated";

for (const src of ANALYTICS_TAGS) {
  const held = document.createElement("script");
  held.type = "text/plain";
  held.setAttribute("src", src);
  document.head.append(held);
}
