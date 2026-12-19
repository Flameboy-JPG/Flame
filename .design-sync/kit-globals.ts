// The build-time globals vite.config.ts defines, set at runtime because the
// design-sync converter bundles with its own esbuild and takes no `define`.
// Imported first by kit.tsx so they exist before any app module evaluates.
//
// One bundle carries both homepages, so the brand flag can only be one value:
// Cherri's. Nothing either homepage draws at rest depends on it (the wordmarks
// are CSS, the shells are not in the kit); what does is listed in NOTES.md.
Object.assign(globalThis, {
  __FERN__: true,
  __FERN_BRAND__: false,
  __FERN_SHELL__: false,
  __PORTABLE__: false,
  __BUILD_ID__: "design-sync",
  __BUILD_TIME__: "",
  __API_URL__: "",
  __API_POOL__: [],
  __WISP_POOL__: [],
});
