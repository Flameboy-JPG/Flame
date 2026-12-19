# /design-sync notes: Cherri & Fern

What a future sync needs to know. This repo is an app, not a component library, so the "package" the converter bundles is a kit written for it.

## How it is put together

- **The kit is `.design-sync/kit.tsx`**, passed as the converter's `entry`. It re-exports the two homepages (`src/pages/Home.tsx` as `CherriHome`, `src/v2/NewTab.tsx` as `FernNewTab`), their parts, both recipe tables from `src/lib/ui.ts`, and motion's `MotionGlobalConfig`. Nothing in `src/` imports it. To add a page or part: one `export` line there, one `componentSrcMap` + `dtsPropsFor` entry in `config.json`, a doc in `.design-sync/docs/`, a preview in `.design-sync/previews/`.
- **`SiteFrame` is the only code written for the sync.** It does on a `<div>` what `src/main.tsx` does on the shadow host (radius remap) and what `applyTheme()` / `applyGoogleFont()` do on `<html>` (theme attribute, Fern's font), plus a `MemoryRouter`. `contain: layout` makes it the containing block for the pages' `fixed inset-0` layers.
- **Build-time globals** (`__FERN__`, `__FERN_BRAND__`, ...) are set at runtime by `.design-sync/kit-globals.ts`, imported first: the converter's esbuild takes no `define`. `import.meta.env` is covered by the converter itself.
- **Analytics is held back** by `.design-sync/no-analytics.ts`. `src/lib/externals.ts` loads Google Analytics a moment after it is imported, in every build, and `NewTab.tsx` imports it; without the guard every design drawn with the kit would report a page view to the site's property. `build-docs.mjs` reads the tag addresses out of `externals.ts` and fails if it finds none. Ads are off by themselves (`import.meta.env.PROD` is false in the converter's build). Checked 2026-12-05: the preview pages contact Google Fonts and nothing else. If `externals.ts` gains another unconditional load, it needs the same treatment.
- **One bundle, so one brand flag**: `__FERN__` true (the look, on for both sites), `__FERN_BRAND__` false (Cherri). Seen only in: default shortcuts (Fern's list of outside sites is not used), `SCHEME` in dialog placeholders (`cherri://`). Neither homepage's resting picture depends on it; the wordmarks are CSS.
- **`srcDir` is `.design-sync` and every `componentSrcMap` entry points at the kit** on purpose. A component's group otherwise comes from its source folder (`pages`, `v2`) and a doc's `category` is ignored; this way the groups are the docs' `Setup` / `Homepages` / `Parts`.
- **`buildCmd`** (`node .design-sync/build-docs.mjs`) writes each homepage's source into `docs/homepage-source/` (gitignored), shipped as guidelines. Run it before every build: it is how the published source pages stay true. They are guidelines and not component docs because a component doc is cut at 8,000 characters.
- **CSS**: the kit imports `src/index.css`, then `pages/app.generated.css`: `src/App.css` with its 30 `@font-face` blocks taken out by `build-docs.mjs`. The converter inlines fonts as data URIs, which made the stylesheet 3.2 MB (and everything published has to be read first); both sites set in Google Sans Flex from Google Fonts, so SF Compact Text and Adwaita Sans were fallbacks no frame names. The stylesheet is 190 KB without them. If a font ever has to ship, use `extraFonts` in the config.
- Converter deps are installed in `.ds-sync/` with `bun add` (repo rule: Bun only). **Playwright must be 1.64.x** to match the Chromium build cached on this machine (`chromium-1248`); the repo's own `playwright` 1.61.1 pins a build that is not cached.

## The built pages (added on the owner's request, 2026-12-05)

The owner looked at the `FernNewTab` card and said it was not the real screen (no shell, Cherri's shortcuts), and asked for "a fully built page" Claude Design can rebuild from. Hence:

- **`.design-sync/pages/<site>-home.html`** (committed) is each site's whole home screen, shell included, as the flat DOM its real build renders at 1440x900. `snapshot-pages.mjs` takes it: it opens a `vite build` of each brand in a browser, forces the shadow root open, inlines every picture, turns each canvas into a picture of itself, and drops `display:none` subtrees. Nothing is redrawn by hand.
- It is **not part of a sync**: it needs two site builds and a browser. Re-run it (the commands are at the top of the script) when a shell or a homepage changes; until then the built pages show the day they were taken. The version line in Cherri's reads `-dirty` because the tree had uncommitted sync files.
- `build-docs.mjs` turns them into `pages.generated.ts` (what `CherriHomePage` / `FernHomePage` render, via `dangerouslySetInnerHTML`) and into `docs/homepage-source/<site>-built.md` (readable: pictures emptied, the marquee and canvas named as parts).
- The online chip says `128 users online`: a stand-in the snapshot server answers with (`ONLINE` in the script), so the chip is drawn as visitors see it.
- The backdrop canvas (Fern's starfield, Cherri's dot grid) is not shipped as a picture: `builtPage()` in `kit.tsx` swaps the real component in where the canvas stood, through a `display:contents` holder. The `{ __html }` object must stay the same object across renders, or React writes the markup again and wipes the holder (it did). A picture repeated in the markup (the marquee's avatars) is stored once in `pages.generated.ts`.
- An `<svg>` child must be written self-closing (`<path ... />`): the HTML parser has no void elements inside an svg, and an unclosed one swallows the rest of the icon.
- The project's launcher (`preview_start`) could not run `bun` in this session (`getcwd: Operation not permitted`), so the real sites were built with `bunx vite build` into scratch folders and served as files.
- **Font**: both sites set in Google Sans Flex while `__FERN__` is on for both (`FERN_FONT` in `src/lib/settings.ts`). `SiteFrame` first gave Cherri the SF Compact stack; the live screenshot showed otherwise.

## Preview quirks (each cost a debugging cycle)

- **The capture harness hangs on `Testimonials`** (and so on `CherriHome`): it awaits `img.decode()` on every image with no timeout, and the marquee's avatars are `loading="lazy"`, mounted late and half of them clipped, so they never start loading. `previews/Testimonials.tsx` and `previews/CherriHome.tsx` wrap the story in `Eager`, which sets them eager as they mount. A full capture that never finishes means a new lazy image somewhere.
- **The capture harness freezes the clock**, so an entrance animation is photographed at its first frame. `FernNewTab` fades in from opacity 0 and came out blank; `previews/FernNewTab.tsx` sets `MotionGlobalConfig.skipAnimations = true`. Any new page with `initial` hidden needs the same.
- No `cfg.provider`: Cherri and Fern stories need different `SiteFrame` props, and two nested frames are two routers, which throws. Every story wraps itself.
- `LatencyDisplay` is `fixed`, so its card is `cardMode: single`.
- The built pages are exactly 1440x900 and a card has padding, so their card viewport is 1520x980.

## Publishing

- First published 2026-12-05: 38 files, 2.46 MB, to the artifact in `artifact.json` (private to its owner).
- Everything sent has to be read first, about 1.2 M tokens for a full send. Nine reader agents took the big files in chunks (React is 1.1 MB of that); on a re-sync only changed files go, so it is far less.
- Right after a publish the artifact's own page saves `design-system.json` again with its keys sorted, so the check says `NOT_CLEAN` once for that one file. A fresh plan then reads the page's copy and reports nothing to send. That is the end state, not a failure.
- `artifact-publish.mjs` forgets the saved listing on every fresh run, so each plan and check needs a new `list_files` answer written to `.design-sync/.cache/artifact/listing.json`.

## Known render warns

- `[RENDER_THIN] DotGrid: variants render identically`: benign. The three stories differ only in what a canvas draws, which the check does not measure.
- Testimonial avatars and the Hellfire shortcut icon show as broken images: they are files under `public/` served by the site (`assetUrl()`), which no artifact has. `globalThis.__cherriAssets` (an image base URL, see `src/lib/assetUrl.ts`) would fix it if the owner wants to name a mirror.
- The online chip reads "Checking who's online..." (no `/api`).
- Each story sits on a dark page: `src/App.css` paints `body` with `--bg`.

## Re-sync risks

- The built pages are a picture: they go stale silently when `src/v2/Shell.tsx`, `TopBar.tsx`, the shell in `src/App.tsx`, `Home.tsx` or `NewTab.tsx` change. Re-run `snapshot-pages.mjs`.
- `RADII`, the font URLs and stack in `kit.tsx` are **copies** of values in `src/main.tsx` and `src/lib/settings.ts`. A change there does not reach the kit by itself.
- The 22 theme ids are listed by hand in `config.json` (`dtsPropsFor.SiteFrame`), `docs/SiteFrame.md` and `conventions.md`. A new `[data-theme]` block in `src/App.css` needs adding in all three.
- `conventions.md` says `FERN_UI` is what both sites draw from. That holds while `__FERN__` is on for Cherri (`vite.config.ts`: off only with `LOOK=classic`).
- The stylesheet is precompiled Tailwind: a class Claude Design invents does nothing. The conventions say so; a redesign that needs new classes has to be ported into `src/` and rebuilt with `bun run tw` before it is real.
- `runtimeFontPrefixes` silences `[FONT_MISSING]` for Euphoria Script and Yanone Kaffeesatz (both loaded from Google Fonts at runtime by the app) and Arial Narrow (a system font).
- The bundle carries whatever the two homepages import, not only what they draw: `settings.ts` (the wisp addresses, the storage keys), `externals.ts` (analytics ids, the ad tags' configuration), `viewAs.ts`, `cloudSave.ts`, the page registry, and the 23 testimonials with their authors' handles. All of it already ships in the public site's own bundle; it is named here so nobody is surprised to find it in a design system. Everything published was read first (2026-12-05) and nothing was a credential.
- Not in the kit: either site's shell (Cherri's is inline in `src/App.tsx`), and every other page.
- Outside `.design-sync/` the sync touched three files: `.gitignore`, `eslint.config.js` (ignores) and `src/tailwind.src.css` (one `@source not`, so kit and preview classes never enter `src/index.css`; output verified byte-identical).
