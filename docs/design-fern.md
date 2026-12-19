# Fern: design

How Fern looks, and the class strings that make it look that way. This is the one place Fern's look is written down: `CLAUDE.md` imports this file, and `src/lib/ui.test.ts` fails if the tables below and `FERN_UI` / the `FERN_*` constants in `src/lib/ui.ts` disagree, so change both together.

Fern is the same tree as Cherri built with `BRAND=fern`: the same features, backend, accounts and tokens under a different shell and skin. Cherri's look is in `docs/design-cherri.md`. Rules that hold on both sites (tokens only, status colors, icons, dialogs, phones, the shadow root, performance) are in `CLAUDE.md` and are not repeated here.

## Character
Soft and roomy. Controls are pills, cards are large-radius and borderless, and one pastel accent fills whatever is selected: the active tab, the picked option, the primary button. A mint-tinted near-black with mint by default. The shell is a sidebar of tabs and links, a slim top bar with the address pill in its middle, and one rounded content panel. Things move on a spring. The new tab is a script wordmark, a search pill and a dock of shortcuts over a starfield, and nothing else: no AI button, no widgets.

## How Fern gets its look
Five mechanisms, in the order to reach for them. The further down the list, the more there is to maintain.

1. **Tokens.** Fern's theme block in `src/App.css` (`[data-theme="mint"]`: the page never carries the site's name as a theme, see `FERN_THEME_ATTR` in `src/lib/settings.ts`) sets the same 15 tokens every Cherri theme sets. Fern code uses tokens only, which is why every Cherri theme also works in Fern.
2. **Radius remap.** `rounded-md` / `-lg` / `-xl` / `-2xl` compile to CSS variables, and the Fern build sets four larger values on the shadow host (`src/main.tsx`: .875rem, 1.125rem, 1.5rem, 2rem). Every shared page is re-rounded with no edit. Leave existing `rounded-*` classes in shared files alone.
3. **Recipes.** In a Fern build the exports of `src/lib/ui.ts` are the strings below. Shared code that imports a recipe gets the right one for free.
4. **A class ternary** in a shared file, for the few places 1 to 3 do not reach: `__FERN__ ? "…" : "…"`, the Cherri side unchanged byte for byte.
5. **A Fern layout.** A module in `src/v2/` (neutral file name), picked with the build-time global and a lazy import so Cherri's bundle drops it: `const Shell = __FERN__ ? lazy(() => import("./v2/Shell")) : null`. Never gate a layout on a constant imported from `src/lib/brand.ts`; that ships both sites' code to both.

A change that only Fern should see is made with one of these and never by editing what Cherri renders.

## Color
The default theme, `fern`:

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | hsl(150 34% 3%) | the frame: sidebar, top bar |
| `--bg-1` | hsl(150 34% 5%) | the content panel |
| `--bg-2` | hsl(150 34% 8%) | card, pill, input |
| `--bg-3` | hsl(150 34% 11%) | hover, a control on a card |
| `--bg-4` | hsl(150 34% 15%) | hover of a control on a card |
| `--bright-text` | hsl(150 30% 98%) | headings, values |
| `--text` | hsl(150 18% 84%) | body |
| `--text-muted` | hsl(150 13% 62%) | labels, hints |
| `--accent` | #c2ffe0 | fills take black text |
| `--border-4` | rgba(194, 255, 224, 0.06) | the default border, where there is one |

- The whole theme is derived from its accent, the way the custom theme derives one: surfaces and text carry a little of the accent's hue (`fernThemeVars()` in `src/lib/settings.ts`). The block in `src/App.css` is that derivation for the default accent, and a test keeps the two together, so change the function and not the block.
- Twelve accents (`FERN_ACCENTS`), Mint the default. Picking one re-derives every token; the accent itself cross-fades.
- The accent is a fill with black text, or text on a dark surface. Tints are `bg-(--accent)/10` and `/15`.
- Inside the content panel a page's own `bg-(--bg)` is the panel's color: the panel sets `--bg` to `--bg-1` for what is in it.

## Type
- Google Sans Flex from Google Fonts, falling back to the system font where that is blocked. The font setting still overrides it.
- `text-[13px]` is the UI size: rows, buttons, inputs, chips. `text-[15px]` for the new-tab input, `text-xs` for hints and tooltips, `text-sm` for a card's heading, `text-2xl font-semibold tracking-tighter` for a page title.
- The selected item is `font-semibold`; buttons are `font-medium`.
- The script face is Euphoria Script, loaded from Google Fonts with only the letters a word needs (`&text=`). It is for the "fern" wordmark and a page's one script title ("settings"). Never for body text.

## Shape and depth
- `rounded-pill` for a button, an input and a search bar; `rounded-chip` for what is 32px tall or less: an icon button, a menu row, a chip, a tooltip. Both are a full pill on Fern. They read `--radius-pill` and `--radius-chip`, which only Cherri sets (`src/main.tsx`: .75rem and .5rem, with its cards at 1rem and dialogs at 1.25rem), so Cherri wears the look squarer with no edit here. A control nested in another takes the smaller one (the send button in the search bar, a step in the tour's track). `rounded-full` is for what is round on both sites: avatars, switches, dots, count badges. A tag is `rounded-md`. `rounded-3xl` cards and popovers, `rounded-4xl` dialogs, `rounded-[10px]` for the content panel, `rounded-[18px]` for a two-line tile (a pill that tall turns into a stadium).
- Cards have no border. A surface is told from the one under it by its fill, one step up the ladder.
- One shadow, for what floats (popover, dialog, toast): `shadow-[0_14px_32px_rgb(0_0_0/0.4)]`. Floating panels are `bg-(--bg-base)/90` with `backdrop-blur-xl`.
- Selected is the accent fill with black text, or `ring-1 ring-(--accent)` on a tile.

## Recipes (copy these exactly)

| Element | className |
| --- | --- |
| Primary button | `h-9 px-4 rounded-pill bg-(--accent) text-[13px] font-medium text-black hover:opacity-85 transition-[opacity,scale] active:scale-95 disabled:opacity-50 disabled:pointer-events-none` |
| Secondary button | `h-9 px-4 rounded-pill bg-(--bg-2) border border-(--border-4) text-[13px] font-medium text-(--bright-text) hover:bg-(--bg-3) transition-[background-color,scale] active:scale-95 disabled:opacity-50 disabled:pointer-events-none` |
| Danger button | `h-9 px-4 rounded-pill bg-rose-500/15 text-[13px] font-medium text-rose-400 hover:bg-rose-500/25 transition-[background-color,scale] active:scale-95 disabled:opacity-50` |
| Ghost / icon button | `flex size-8 shrink-0 items-center justify-center rounded-chip text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-[background-color,color,scale] active:scale-90` |
| Text input | `w-full h-9 px-4 rounded-pill bg-(--bg-2) border border-(--border-4) text-[13px] text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)` |
| Textarea | same as input, replace `h-9 px-4 rounded-pill` with `px-4 py-3 resize-none rounded-3xl` |
| Field label | `mb-1.5 block px-1 text-xs font-medium text-(--text-muted)` |
| Card / panel | `rounded-3xl bg-(--bg-2) p-4` |
| Menu / list row | `flex w-full items-center gap-2.5 rounded-chip px-2.5 py-1.5 text-left text-[13px] text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors active:scale-[0.98]` |
| Error banner | `rounded-3xl bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-300` |
| Count badge | `rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white` |
| Accent tag | `rounded-md bg-(--accent)/15 px-2 py-0.5 text-[10px] font-semibold text-(--accent)` |
| Modal backdrop | `fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-sm` |
| Modal panel | `w-full max-w-md rounded-4xl border border-(--border-4) bg-(--bg) shadow-[0_14px_32px_rgb(0_0_0/0.4)]` |

Button heights: `h-8` inside toolbars and dense rows, `h-9` default, `h-10 px-5 text-sm` for a page-level call to action. `btnDense()` and `btnCta()` handle both sites. A transition beside `active:scale-*` names `scale`, not `transform`: Tailwind 4 sets the `scale` property.

Page patterns (Fern-only code; exported from `src/lib/ui.ts`)

| Constant | className |
| --- | --- |
| FERN_PAGE | `mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 p-6` |
| FERN_PAGE_WIDE | `mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 p-6` |
| FERN_PAGE_TITLE | `text-2xl font-semibold tracking-tighter text-(--bright-text)` |
| FERN_SEARCH | `flex h-10 items-center gap-2.5 rounded-pill bg-(--bg-2) px-4 text-(--text-muted) transition-colors focus-within:bg-(--bg-3)/60` |
| FERN_SECTION | `overflow-hidden rounded-3xl bg-(--bg-2)` |
| FERN_CHIP | `flex h-8 shrink-0 items-center gap-1.5 rounded-chip bg-(--bg-2) px-3 text-[13px] text-(--text) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)` |
| FERN_CHIP_ON | `flex h-8 shrink-0 items-center gap-1.5 rounded-chip bg-(--accent) px-3 text-[13px] font-semibold text-black` |

**On a card, everything moves one step up.** The recipes are drawn for the page (`--bg-2` at rest, `--bg-3` on hover). A control that sits on a card would be the card's own color, so there it is `--bg-3` at rest and `--bg-4` on hover, and filled where the page version is outlined: an outline on a card of its own color reads as an empty box. Settings is the reference (`F_CARD`, `F_TILE`, `F_FIELD`, `onCard()` at the top of `src/components/Settings.tsx`). When a second page needs these, move them to `src/lib/ui.ts` and add them to the table above; do not copy them.

**Held, not confirmed.** Where a dialog would only repeat what the button says, the button is held down instead (`src/v2/Hold.tsx`): the fill runs across while it is pressed, the action happens when it reaches the end, and letting go early or a plain click does nothing. `<Hold onHold={…} tone="accent" | "danger" holdMs={1000} className="h-9 rounded-pill px-4 text-[13px] font-medium">Hold to clear</Hold>`; the label says "Hold to …". It is on the Marketplace's Buy (0.9s), Settings' clear and reset (reset takes 2s), and the site popover's clear. Keep the dialog when it tells the person something they need (what deleting an account does, what an extension is asking for), for anything started from a menu row, and for every staff action.

**A choice of two to four** is the elastic slider, `src/components/ElasticSlider.tsx`. More than four, or labels too long for it on a phone, is a row of chips. An on/off is the switch in Settings.

## The shell
`src/v2/Shell.tsx`, `TopBar.tsx`, `MediaPill.tsx`.
- **Top bar**, 44px: sidebar toggle, back, forward, reload, the media pill, the address pill centred at two fifths of the width, then bookmark, extensions, menu and the account pill (their picture and name on the accent; the picture alone in a narrow window). The first three enabled extensions, by name, have a button of their own before the Extensions button, with the extension's icon and badge; the Extensions button lists all of them. Below `lg` only that button shows. Tool buttons are 32px circles with 16px icons, and take `aria-label` plus the `tip` tooltip utility instead of `title`.
- **Sidebar**, 248px by default, dragged between 200 and 400, or a 56px rail of icons: New Tab, the open tabs, then the links (Fern AI, Chat, Music, Games, Marketplace, Settings, and Mod for staff). The active tab is an accent pill. Everything else is in the top-bar menu.
- **Content panel**: every tab stays mounted; the panel is the only thing between the bars and the page.
- **Media pill**: cover, a title that loops if it is too long, the position as a stroke round the pill's outline, controls that open on hover, lyrics in a popout. It follows the player or a tab's own audio or video.
- **Settings** is a page in a tab (`fern://settings`), not a modal. **Sign-in** is a dialog, never a page in a tab.
- **The first-run tour** is a numbered stepper (`src/v2/Tour.tsx`): a track of steps with the accent pill sliding to the current one and showing its name, a tick drawn on each finished step, the text sliding across while the card eases to its new height, Back and Next below. What the steps say, and when the tour opens, is shared with Cherri in `src/components/Onboarding.tsx`. Reach for the same pattern for any short sequence of screens.
- **Phones**: below `sm` the tab list is a strip under the top bar and the links are the bottom bar. Same markup, `max-sm:` classes.

## Page layouts
- **Centred pages** (Games, Marketplace, Profile, Members, Tools, Extensions, Changelog, Achievements): `FERN_PAGE` or `FERN_PAGE_WIDE`, a title, a `FERN_SEARCH` pill, chips with counts for categories, then `rounded-3xl` cards. List pages use `max-w-2xl`; grids take the wide column.
- **Settings**: a script title, a 220px section list beside one open section (`?s=` in the address), groups as cards. Below `sm` the list is a chip row.
- **Fern AI**: a conversation rail (264px, or 56px), a centred 48rem column, a pill composer.
- **Chat, Music, Profile**: Cherri's layouts, kept as they are. They get Fern's look from the tokens, the radius remap and the recipes, and are not redesigned (the owner looked at them on the beta and called them fine). A change to one of them is a change to both sites.
- **Mod panel, Activity**: stay wide and dense; only surfaces change.

## Motion
- Springs: `{ type: "spring", duration: 0.45, bounce: 0.18 }` for rows, pills, switches and highlights; `{ duration: 0.5, bounce: 0.2 }` for the sidebar. Eases are `[0.2, 0, 0, 1]`.
- A page enters once: its blocks fade down from `y: -6` on a 0.065s stagger. Nothing loops except the starfield, a title too long for the media pill, and the lattice loader while something is being waited for.
- Press feedback is `active:scale-95` (`90` on icon buttons, `[0.98]` on rows). Hover on an accent fill is `hover:opacity-85`.
- Reduced motion is respected everywhere (`useReducedMotion`, `MotionConfig`).
- An animation in the shell that changes layout (a width, a height) makes the browser rebuild the layers of whatever page is in front on every frame. Prefer transform and opacity, and when a size has to animate, keep what depends on it (a scrolling title, a stroke) from being re-timed per frame.

Nine small effects and no others. They live in `src/v2/Fx.tsx`, `src/v2/Dock.tsx` and two CSS utilities, animate only on interaction or once on entry, and have no top-level side effects. Do not add an animated-component library, a looping decoration, a WebGL background, tilt or magnet effects.

One thing loops while it is on screen, because it stands for waiting: the lattice loader (`src/v2/Lattice.tsx`), Fern AI's "working on it". Nine dots with a wave going round them, the word, and a stopwatch; when the answer lands the wave becomes a tick and the time it took, and a cross if it failed. `<Lattice status="working" | "done" | "error" />`. Use it for a wait the user is watching that takes seconds; for a label that is merely loading, `shimmer` is enough.

| Effect | Use | Where |
| --- | --- | --- |
| Sliding highlight | `{on && <Glide id="games-view" />}` as the first child of the selected item; the item is `relative`, its label `relative z-10`; `id` is unique per group on the page | chip rows, section lists |
| Cursor spotlight | `const grid = useSpotlight<HTMLDivElement>()`, `<div ref={grid}>`, each card gets the class `spot` (`spot spot-over` on a card whose surface is an image) | card grids. Not on an element that already uses `::after` (`tip`) |
| Rolling number | `<RollingNumber value={coins} />` (optional `format`) | coin balance, counts |
| Spring pop | `<Pop on={liked}><Heart size={16} /></Pop>` | favourite, check and bookmark toggles |
| Status ring | `<StatusRing state={saving ? "running" : "done"} />`; states `idle` (renders nothing), `running`, `done`, `error` | save, buy and install buttons |
| Shimmer | `<span className="shimmer">Thinking…</span>` | a label shown only while something is loading |
| Dock | `<Dock items={[{ key, label, icon, onClick }, { key, separator: true }]} />`: round icons on a pill that grow as the mouse nears them (after React Bits' Dock), labelled with `tip`, wrapped onto rows below `sm` | the new tab's shortcuts |
| Wordmark blur-in | already in `src/v2/NewTab.tsx` | new tab |
| Accent cross-fade | already in `src/main.tsx` | whole app |

In a file both sites share, gate each use on the build-time global so Cherri's bundle drops the kit: `{__FERN__ && on && <Glide id="..." />}`, `className={__FERN__ ? "spot ..." : "..."}`.

## What Fern-only code may write that Cherri's rules forbid
- `text-[13px]` for UI and `text-[15px]` for the new-tab input.
- `rounded-pill` and `rounded-chip` controls, `rounded-3xl` cards, `rounded-4xl` dialogs, `rounded-[10px]` and `rounded-[18px]` as above.
- `hover:opacity-85` on accent fills, `active:scale-*` for press feedback, `size-*` on buttons.
- The floating shadow above, and cards and sections without a border.
- Top-bar and dock buttons with `aria-label` and `tip` in place of `title`; every other icon-only button still needs both.

Tokens, status colors, `text-black` on a `bg-(--accent)` fill and `disabled:opacity-50` are the same on both sites.

## Do
- Reach for the mechanisms in order: tokens, the radius remap and the recipes cover most of a page before any Fern-only class is written.
- Give a page one title, one search pill and cards; put choices in chips or the slider.
- Say "Fern" through `NAME` from `src/lib/brand.ts`, and the scheme through `SCHEME` / `isInternalUrl()` from `src/lib/internalPages.ts`. Both sites accept `fern://` and `cherri://`. No screen on Fern names Cherri, apart from the theme called Cherri and the bot called CherriBot: text the server sends with the other name in it (shop item names) goes through a helper like `shopText()` in `src/lib/shop.ts`, and a list that is one site's own (the changelog) is picked with `__FERN__`.

## Do not
- Do not put a border on a card, or an outline-only control on one.
- Do not write a `rounded-md` to `rounded-2xl` in Fern-only code expecting Cherri's size; it is remapped. Write the Fern radius you mean.
- Do not rename `cherri_*` storage keys, `cherri:*` events or `__cherri*` globals. They are contracts with the server and saved data, on both sites.
- Do not put "fern" or "cherri" in a file, chunk or asset name.
- Do not put `{NAME}` in the middle of JSX text that Cherri also renders: it splits the text node and shifts Cherri's pixels. Build the sentence as one template string.
