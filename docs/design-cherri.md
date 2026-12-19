# Cherri: design

How Cherri looks, and the class strings that make it look that way. This is the one place Cherri's look is written down: `CLAUDE.md` imports this file, and `src/lib/ui.test.ts` fails if the recipe table below and `CHERRI_UI` in `src/lib/ui.ts` disagree, so change both together.

Fern, the second site built from this tree, has its own file, `docs/design-fern.md`. Rules that hold on both sites (tokens only, status colors, icons, dialogs, phones, the shadow root, performance) are in `CLAUDE.md` and are not repeated here.

**Every file both sites render is written to this file's rules.** Fern does not restyle shared markup by hand: it re-rounds it through four radius variables, recolors it through the same tokens, and swaps in its own recipes and layouts at build time. So a shared page that follows this file comes out right on both sites, and nothing in here is ever changed to suit Fern.

## Character
A browser inside a page: a thin icon sidebar, a tab strip, a toolbar with the address bar, a bookmarks bar, and the page below. It is dense and compact. Shapes are squared off with moderate rounding, every surface is drawn with a hairline border, and the accent is spent on the one thing that matters in a view (the primary button, the active item, a tag). Warm near-black with a rose accent by default.

## Color
Twenty-one themes and a custom one; each is a `[data-theme]` block in `src/App.css` that sets the same 15 tokens. The default, `cherri`:

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | #0c0405 | the page |
| `--bg-1` | #11070a | pane, modal |
| `--bg-2` | #170a0d | card, input |
| `--bg-3` | #1d0d11 | hover, nested |
| `--bg-4` | #261015 | pressed, nested hover |
| `--bright-text` | #fff5f7 | headings, values |
| `--text` | #f0d8dc | body |
| `--text-muted` | #b08791 | labels, hints, timestamps |
| `--accent` | #ff6b8b | fills take black text |
| `--accent-2` | #c4344f | the accent, a step darker |
| `--border-4` | rgba(255, 200, 210, 0.05) | the default border |

Never write one of these values in a component. The token rules, the ladders and the status colors are in `CLAUDE.md`.

## Type
- Adwaita Sans by default, bundled in `src/assets/`. The font setting swaps the family for the whole app through `--cherri-font`; Google Fonts families load when picked.
- Sizes: `text-[10px]` labels and badges, `text-[11px]` metadata, `text-xs` controls and secondary copy, `text-sm` body and inputs, `text-base`+ headings. No other arbitrary `text-[Npx]`.
- Controls are small on purpose: a default button is `h-9` with `text-xs`.
- The wordmark is lowercase "cherri", drawn by CSS on the new tab (`.home-wordmark` in `src/App.css`).

## Shape
- Radius: `rounded-2xl` modals and hero surfaces, `rounded-xl` cards/buttons/inputs, `rounded-lg` icon buttons and `h-8` controls, `rounded-md` menu rows and chips, `rounded-full` avatars and pills.
- A card is outlined, not lifted: `border border-(--border-4)` on a surface one step up the ladder. Shadows are for things that float over the page (modals, menus).
- A selected or focused thing takes `--border-2` or the accent as its outline; it does not change shape.

## Recipes (copy these exactly)

| Element | className |
| --- | --- |
| Primary button | `h-9 px-3 rounded-xl bg-(--accent) text-xs font-semibold text-black hover:brightness-110 transition disabled:opacity-50 disabled:pointer-events-none` |
| Secondary button | `h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none` |
| Danger button | `h-9 px-3 rounded-xl bg-rose-500/15 text-xs font-medium text-rose-400 hover:bg-rose-500/25 transition-colors disabled:opacity-50` |
| Ghost / icon button | `flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors` |
| Text input | `w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) placeholder:text-(--text-muted) outline-none transition-colors focus:border-(--accent)` |
| Textarea | same as input, replace `h-9 px-3` with `p-3 resize-none` |
| Field label | `mb-1 block text-[10px] uppercase tracking-wide text-(--text-muted)` |
| Card / panel | `rounded-xl border border-(--border-4) bg-(--bg-2) p-3` |
| Menu / list row | `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)` |
| Error banner | `rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300` |
| Count badge | `rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white` |
| Accent tag | `rounded bg-(--accent)/15 px-1.5 py-0.5 text-[10px] font-semibold text-(--accent)` |
| Modal backdrop | `fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm` |
| Modal panel | `w-full max-w-md rounded-2xl border border-(--border-4) bg-(--bg-1) shadow-2xl` |

Button heights: `h-8` inside toolbars and dense rows, `h-9` default, `h-10 px-4 text-sm` for a page-level call to action. Nothing else.

## Layout
- The shell is inline in `App()` in `src/App.tsx`: sidebar, tab strip, toolbar and address bar, bookmarks bar, then the tab panes. Below `sm` the sidebar is a bottom bar.
- Settings is a modal over the shell.
- Pages fill their pane edge to edge and bring their own header. Two-pane pages (Chat, Music) keep a fixed-width list beside the content.
- Spacing is tight: a card pads `p-3`, a default control is 36px tall.

## Motion
- A control answers a hover with a color change (`transition-colors`). It does not scale on press.
- A modal fades and scales in from 0.96 (`CLAUDE.md` has the exact props).
- Anything else that moves uses `motion/react`, and only to show a change of state (a thumb sliding to the picked option, a row entering a list).

## Do
- Import the recipes from `src/lib/ui.ts` instead of retyping them.
- Put a border on a card and step its surface up the ladder.
- Keep text on an accent fill black on every theme.

## Do not
- Do not reach for Fern's vocabulary in a Cherri-only or shared file: no `text-[13px]`, no `rounded-3xl` or `rounded-4xl`, no `active:scale-*`, no borderless cards.
- Do not change a class in a shared file to make Fern look right. If Fern needs a different class there, it is a `__FERN__` ternary whose Cherri side stays byte for byte.
- Do not add a decorative animation, a gradient surface or a second accent.
