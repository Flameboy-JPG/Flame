# Fern v2: brief for everyone working on it

Fern v2 is a second brand built from this tree: Cherri's features and backend, the UI of another site (Refract), themed like the old Fern site. One community, two sites. `bun run build` makes Cherri; the same source with `BRAND=fern` makes Fern. Read `CLAUDE.md` first; everything there still applies unless this file says otherwise.

What Fern looks like (its palette, shapes, recipes, shell, page layouts and motion) is in `docs/design-fern.md`, and that file is the one to keep current. This brief holds what building it needs on top of that: the rules for whoever is doing the work, and Refract's own class strings to translate from.

This file is excluded from Tailwind's scan (`@source not` in `src/tailwind.src.css`), so the foreign class names quoted below never reach `src/index.css`.

## Rules

1. Edit only the files you were given. Do not stage, commit, stash, run `bun run tw`, start servers, or touch `src/index.css`. The orchestrator commits by path.
2. **Cherri must not change.** Where a line differs by brand, the Cherri side is today's text byte for byte. No tidying, renaming, reformatting or reordering of anything you were not asked to change.
3. **Picking a layout or an `import()` by brand tests the build-time global `__FERN__` in that file**, with both sides lazy:
   ```tsx
   const Shell = __FERN__ ? lazy(() => import("./v2/Shell")) : null;
   ```
   Do not gate a layout on a constant imported from `src/lib/brand.ts`: that ships both brands to both sites. `brand.ts` (`FERN`, `BRAND`, `NAME`) is for strings and small class choices.
4. Fern-only modules live in `src/v2/` with neutral file names (`Shell.tsx`, `TopBar.tsx`). No file, chunk or asset name contains "fern" or "cherri".
5. Do not rename `cherri_*` storage keys, `cherri:*` events, `cherri:music:*` messages or `__cherri*` globals. They are contracts with the server and with saved data.
6. Colours are Cherri's tokens only, written `bg-(--bg-2)`. Text on an accent fill is `text-black`. Status colours are `rose` / `emerald` / `amber`. This is what lets every Cherri theme work inside Fern.
7. Motion is `motion/react`. No new dependencies.
8. `createPortal(node, appRoot())`. Refs, not `document.querySelector`. Outside-click listeners go on `appRoot()`, not `window` (the app is in a closed shadow root).
9. State that changes several times a second lives in a small store read by the leaf that draws it. A poll stops while its tab is hidden.
10. Phone layout is additive `max-sm:` classes on the same DOM, never a JS branch. A hover-only control also gets `touch:` classes.
11. Icon-only buttons need `aria-label` and `title`. The one exception is Fern's top-bar buttons, which use `aria-label` and the `tip` tooltip utility instead of `title`.
12. In your report, say which checks you ran, which you could not run, and anything you noticed outside your files.

## How Fern differs, mechanically

- **Tokens.** Fern's default theme is `[data-theme="mint"]` in `src/App.css` (the id in settings stays `fern`) (near-black `#111`, mint `#c2ffe0`).
- **Radius.** `rounded-md` / `-lg` / `-xl` / `-2xl` resolve through CSS variables, and the Fern build sets larger values for those four on the shadow host. Existing page code therefore already renders controls as pills and cards with large corners in Fern. Leave existing `rounded-*` classes alone. New Fern-only code writes `rounded-full`, `rounded-3xl`, `rounded-4xl` or `rounded-[10px]` directly.
- **Recipes.** `src/lib/ui.ts` exports resolve to Fern's strings in the Fern build. Import them; do not retype them.
- **Scheme.** Fern shows `fern://`, Cherri shows `cherri://`, both accept either. Use `SCHEME`, `internalRest()` and `isInternalUrl()` from `src/lib/internalPages.ts`; do not compare against a literal scheme.
- **Text sizes allowed in Fern-only code:** `text-[13px]` for UI, `text-[15px]` for the new-tab input, plus the sizes in `CLAUDE.md`.

## Motion: the effects kit

Fern has eight small effects and no others, in `src/v2/Fx.tsx`. How to use each, and where, is in `docs/design-fern.md` ("Motion"). Do not add an animated-component library, a looping animation, a WebGL or canvas background, tilt or magnet effects.

## Translating Refract's classes

Refract's source uses its own colour names. Write the right-hand side.

| Refract | Fern v2 writes |
| --- | --- |
| `bg-background`, `bg-black` (frame, sidebar, top bar) | `bg-(--bg)` |
| `bg-surface-raised`, `bg-surface` (content panel) | `bg-(--bg-1)` |
| `bg-surface-2` (pills, cards, inputs) | `bg-(--bg-2)` |
| `bg-surface-3` (hover, chips) | `bg-(--bg-3)` |
| `bg-black/90`, `bg-background/80` (popovers) | `bg-(--bg-base)/90`, `bg-(--bg-base)/80` |
| `text-ink`, `text-white` | `text-(--bright-text)` |
| `text-ink-secondary`, `text-white/75` | `text-(--text)` |
| `text-muted` | `text-(--text-muted)` |
| `bg-accent-surface text-black` | `bg-(--accent) text-black` |
| `bg-accent-surface/10`, `/15`, `/20`, `/45` | `bg-(--accent)/10` and so on |
| `text-accent-surface` | `text-(--accent)` |
| `var(--color-accent-surface)` | `var(--accent)` |
| `border-ink/10`, separator `bg-ink/10` | `border-(--border-4)`, `bg-(--border-4)` |
| `border-ink/25` | `border-(--bright-text)/25` |
| `hover:bg-ink/10` | `hover:bg-(--bright-text)/10` |
| `red-500`, `red-600` | `rose-400` text, `rose-500` fill |
| `shadow-[var(--shadow-1)]` | `shadow-[0_1px_3px_rgb(0_0_0/0.6)]` |
| `disabled:opacity-35`, `disabled:opacity-40` | `disabled:opacity-50` |
| `hover:!x` | `hover:x!` |
| `transform` inside a `transition-[...]` list that sits beside `active:scale-*` | `scale` (Tailwind 4 writes `active:scale-*` to the `scale` property, so a list naming `transform` never animates the press) |
| content panel `rounded-xl` | `rounded-[10px]` |

Popover, dialog and toast shadow: `shadow-[0_14px_32px_rgb(0_0_0/0.4)]`.

Motion values:
- `spring = { type: "spring", duration: 0.45, bounce: 0.18 }` for tab rows, pills, switches and `layoutId` highlights.
- `sidebar = { type: "spring", duration: 0.5, bounce: 0.2 }` for the sidebar width.
- `ease = [0.2, 0, 0, 1]`.
- Page enter: `{ opacity: 0, y: -10 }` to `{ opacity: 1, y: 0 }` over `0.45`, `staggerChildren: 0.065`, `delayChildren: 0.03`; each child `{ opacity: 0, y: -6 }` over `0.32`.

Accents (name, hex): Cloud `#ffffff`, Strawberry `#fecaca`, Tangerine `#fed7aa`, Banana `#fef08a`, Lime `#bbf7d0`, Mint `#c2ffe0` (default), Blueberry `#bfdbfe`, Grape `#c7d2fe`, Plum `#e9d5ff`, Bubblegum `#fbcfe8`, Raspberry `#fecdd3`, Slate `#e2e8f0`.

## Refract's shell, verbatim (translate with the table above)

```
frame        flex h-dvh w-full flex-col overflow-hidden bg-background text-ink        (enter {opacity:0,y:6} .2s)
top bar      relative z-10 flex h-11 shrink-0 items-center gap-0.5 px-2
left cluster flex h-full w-[calc(30%-0.5rem)] min-w-fit shrink-0 items-center gap-0.5   (toggle ml-1, back, forward, reload, media pill)
             then <span class="flex-1">, bookmark star, Extensions, Menu, Sign-in pill
tool button  flex size-8 shrink-0 items-center justify-center rounded-full outline-none active:scale-90 disabled:pointer-events-none disabled:opacity-35   (16px icons)
  neutral    text-ink-secondary transition-[background-color,color,opacity,transform] hover:bg-surface-2 hover:text-ink
  primary    bg-accent-surface text-black transition-[opacity,transform] hover:opacity-85
  accent     text-accent-surface transition-[background-color,opacity,transform] hover:bg-surface-2
  tonal      bg-surface-3 text-ink-secondary transition-[background-color,color,opacity,transform] hover:bg-ink/10 hover:text-ink
tooltip      origin-top rounded-full bg-accent-surface px-2.5 py-1 text-xs font-medium text-black shadow-sm, scale .9 and opacity 0 in and out over 150ms, 6px below the button

address wrap absolute left-1/2 top-1/2 z-10 w-2/5 min-w-0 -translate-x-1/2 -translate-y-1/2
address pill relative flex items-center gap-2 overflow-hidden rounded-full bg-surface-2 px-3 py-1.5 transition-colors focus-within:bg-surface-3/60
site-info    -my-0.5 flex h-6 shrink-0 items-center gap-1.5 rounded-full outline-none transition-[background-color,color,transform] enabled:active:scale-95 disabled:cursor-text
  secure     -mx-1 px-1 text-muted enabled:hover:bg-ink/10 enabled:hover:text-ink
  insecure   -ml-1.5 bg-red-500/10 px-1.5 text-red-500 enabled:hover:bg-red-500/20   (+ "Not secure" text-xs font-medium)
address input h-5 w-full min-w-0 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted
loading bar  pointer-events-none absolute inset-x-0 bottom-0 h-[2px] origin-left rounded-full bg-accent-surface
             shadow-[0_-2px_6px_color-mix(in_srgb,var(--color-accent-surface)_55%,transparent),0_-6px_16px_color-mix(in_srgb,var(--color-accent-surface)_22%,transparent)]
             scaleX .06 to .92 over 12s with ease [.05,.75,.2,1], then to 1 in .24s and fade
suggestions  absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-3xl bg-black/90 p-1.5 backdrop-blur-xl + popover shadow   (hidden {opacity:0,scaleY:.96,y:-4}, shown over .18s, stagger .022)
  row        group flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] outline-none transition-[background-color,color,transform] hover:bg-accent-surface hover:text-black active:scale-[0.98]   (selected: bg-accent-surface text-black)
site popover w-72 origin-top-left rounded-3xl bg-black/90 p-1.5 text-white backdrop-blur-xl + popover shadow

sidebar      relative flex shrink-0 flex-col bg-black    width animates: open ? w : 56; default 248, drag 200 to 400, double-click resets
  handle     group absolute inset-y-0 right-0 z-10 flex w-1.5 cursor-col-resize items-center
  handle bar h-9 w-[3px] rounded-full bg-accent-surface/20 transition-colors group-hover:bg-accent-surface/45
  sections   New Tab (px-2 pb-1.5) / tab list (min-h-0 flex-1 overflow-y-auto px-2 pb-2) / bottom links (px-2 pb-2, each mb-1)
nav row      flex items-center rounded-full text-white/75 transition-colors outline-none hover:bg-accent-surface/10 hover:text-white active:bg-accent-surface/15 disabled:pointer-events-none disabled:opacity-40 active:scale-[0.97]
  open       h-9 w-full gap-2 pr-1.5 pl-2.5 text-left text-[13px]        rail: mx-auto size-9 justify-center     (15px icon in a size-5 box; label fades over .18s)
tab wrapper  mt-1.5 first:mt-0, layout, enter {opacity:0,scale:.96}, exit {opacity:0,scale:.96,height:0,marginTop:0}, whileTap {scale:.98}
tab row      group flex w-full cursor-default select-none items-center gap-2 rounded-full py-1.5 pr-1.5 pl-2.5 text-left outline-none transition-[opacity,transform,box-shadow]
  active     bg-accent-surface text-black shadow-[var(--shadow-1)]
  inactive   text-white/75 hover:bg-accent-surface/10 hover:text-white active:bg-accent-surface/15
  title      min-w-0 flex-1 truncate text-[13px] transition-colors (+ font-semibold when active)
  close      flex size-6 shrink-0 items-center justify-center rounded-full outline-none transition-all opacity-0 group-hover:opacity-100 focus-visible:opacity-100, always visible on the active row   (x 13px; active: text-black hover:!bg-black/10; inactive: text-white hover:!bg-accent-surface/15)
  rail       mx-auto flex size-9 items-center justify-center rounded-full; active: bg-accent-surface text-black shadow-[var(--shadow-1)]; hover:bg-accent-surface/10
  favicon    relative flex size-5 shrink-0 items-center justify-center > img.size-4 rounded-sm   (cross-fades spinner / fallback / image)

content      h-full pr-2 pb-2 ; each tab absolute inset-0, hidden when inactive, kept mounted
  internal   h-full overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] rounded-xl bg-surface-raised
  web        h-full overflow-hidden rounded-xl bg-surface ; iframe size-full border-0

new tab      flex min-h-full flex-col items-center justify-center bg-surface-raised p-6 > flex w-full flex-col items-center gap-8
  form       flex w-full max-w-xl items-center gap-1 rounded-full bg-surface-2/80 p-2 pl-5 shadow-[var(--shadow-1)] transition-colors focus-within:bg-surface-3/70   (search icon 16 "mr-2 shrink-0 text-muted")
  input      h-9 min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted      ("Search or ask AI")
  sparkle    flex size-8 items-center justify-center rounded-full text-ink transition-transform active:scale-90
  submit     tool button "primary" (arrow-right 16)

sign-in pill signed out: flex h-7 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 text-[13px] font-medium text-ink outline-none transition-colors hover:bg-surface-3
             signed in:  the same with bg-accent-surface text-black transition-opacity hover:opacity-85      (spring scale .9 to 1, whileTap .95)
menu popup   w-60 origin-top-right rounded-3xl border border-ink/10 bg-background/80 p-1.5 backdrop-blur-xl outline-none + popover shadow   (scale .95 and opacity 0 in and out, 150ms)
  item       flex w-full cursor-pointer items-center gap-2.5 rounded-full px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-ink/10 active:scale-[0.98]     separator: mx-2 my-1 h-px bg-ink/10
dialog       backdrop: fixed inset-0 z-50 bg-black/30 backdrop-blur-sm ; card: rounded-4xl border border-ink/10 bg-background p-6 + popover shadow (max-w-sm)
page         flex min-h-full w-full flex-col gap-5 p-6 mx-auto max-w-2xl ; h2: text-2xl font-semibold tracking-tighter text-ink
  section    overflow-hidden rounded-3xl bg-surface-2
  search     flex h-10 items-center gap-2.5 rounded-full bg-surface-2 px-4 text-muted transition-colors focus-within:bg-surface-3/60
switch       relative h-6 w-11 shrink-0 rounded-full border transition-colors active:scale-95   (on: border-transparent bg-accent-surface ; off: border-ink/25 bg-transparent)

media pill   container: @container flex h-full min-w-0 flex-1 items-center justify-end pl-1 pr-2 > hidden max-w-full min-w-0 @min-[8rem]:flex
  pill       relative flex h-8 w-fit min-w-32 max-w-full cursor-pointer items-center overflow-hidden rounded-full bg-accent-surface/15 px-2.5 text-xs text-white outline-none   (enter {opacity:0,scale:.7} spring, exit {opacity:0,scale:.9} .12s, origin right)
  icon       music-2 14px mr-1.5 shrink-0 (playing ? text-accent-surface : text-ink-secondary)
  title      min-w-0 max-w-[10.5rem] overflow-hidden whitespace-nowrap font-medium   (scrolls at 28px/s after 1.5s when longer than 14 characters)
  controls   on hover, 82px wider: flex w-[82px] items-center gap-0.5 pl-1.5 ; button flex size-6 items-center justify-center rounded-full text-ink hover:bg-ink/10 active:scale-90 (12px filled icons)
  progress   absolute inset-x-0 bottom-0 h-[2px] origin-left rounded-full bg-accent-surface + the loading-bar glow ; scaleX = currentTime / duration
```

## Refract's pages (the reference for Fern's page layouts)

- **Games:** search pill; a segmented pill Browse / Recents / Favorites with a `layoutId` highlight; category chips with counts; grid `grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6` of `rounded-3xl` square cards; a game opens in its own tab with a fullscreen button.
- **Settings:** title, a "Search settings" pill, `rounded-3xl` sections each with a small round icon chip and a heading, options as 2-up or 4-up pill grids.
- **Marketplace:** title, search pill, category chips, cards.
- **AI:** a collapsible conversation rail (264px, or 56px icons), a centred column, a pill composer, suggestion chips.
- **Sign-in:** a dialog card with icon-led pill inputs and a full-width pill button.
- **Onboarding:** five steps, a row of progress dashes, Skip tour / Next.

## Fern's page layouts (decided by the owner)

In `docs/design-fern.md` ("The shell" and "Page layouts"), which is kept current as pages land.
