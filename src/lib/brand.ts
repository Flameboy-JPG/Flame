// The server's type-check reaches this file through src/lib/permissions.ts
// without including src/*.d.ts, so the global's declaration is pulled in here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an import would have to resolve at run time, and the file is declarations only
/// <reference path="../build-id.d.ts" />

// Strings and small class choices only. A branch on these exports does not let
// the bundler drop the other brand's code, so a layout or an `import()` is
// gated on the global `__FERN__` itself, in that file, with both sides lazy.
// `typeof` because bun tests have no `define`: they run as Cherri.
const F = typeof __FERN__ !== "undefined" && __FERN__;
const B = typeof __FERN_BRAND__ !== "undefined" && __FERN_BRAND__;

/** The look: Fern's shell, layouts, face and shapes. Cherri can wear it. */
export const FERN: boolean = F;
/** Which set of pages and which default theme go with that look. */
export const LOOK: "cherri" | "fern" = F ? "fern" : "cherri";
/** Whose site it is. Names, the scheme, the accent and anything a visitor
 * would read as the brand go by these, never by FERN. */
export const FERN_BRAND: boolean = B;
export const BRAND: "cherri" | "fern" = B ? "fern" : "cherri";
export const NAME = B ? "Fern" : "Cherri";
