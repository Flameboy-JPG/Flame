# Building with Cherri & Fern

Two sites, one codebase: **Cherri** (warm near-black, rose accent, squarer corners) and **Fern** (mint, full pills). This system holds each site's whole home screen as built markup, each new-tab page as the real compiled component, the parts they are made of, every colour theme, and the class recipes both sites draw their controls from.

## Always wrap in `SiteFrame`

Everything on `window.CherriFern` renders inside one `SiteFrame`, except the two built screens (below), which carry their own. It sets the site's theme (`data-theme`), corner radii and font on a `<div>` and supplies the router. Without it the homepages throw and nothing is themed.

```jsx
const { SiteFrame, CherriHome, FernNewTab } = window.CherriFern;

<SiteFrame site="cherri" style={{ height: 800 }}><CherriHome /></SiteFrame>
<SiteFrame site="fern" style={{ height: 800 }}><FernNewTab /></SiteFrame>
```

- `site="cherri" | "fern"` picks radii and font; `theme` picks colours (22 ids: `cherri`, `mint`, `light`, `mono`, `midnight`, `nord`, ... all listed in `components/SiteFrame/README.md`). Every theme works on both sites.
- The frame is the containing block for the pages' `fixed` layers, and is `100vh` tall unless `style` gives a height. Never nest two frames.
- For a still picture (a thumbnail, a board of screens) set `window.CherriFern.MotionGlobalConfig.skipAnimations = true` first: `FernNewTab` otherwise fades in from invisible.

## Styling: Tailwind classes over 15 tokens

The stylesheet is **precompiled**: a class works only if it already appears in `components/bundle.css`. There is no Tailwind at runtime, so an invented class silently does nothing. Use the classes below and the ones in the page sources; for anything else write an inline `style` with the tokens (`style={{ background: "var(--bg-2)" }}`).

| Use | Classes |
| --- | --- |
| Surfaces, low to high | `bg-(--bg)` page, `bg-(--bg-1)` pane or dialog, `bg-(--bg-2)` card or input, `bg-(--bg-3)` hover, `bg-(--bg-4)` pressed |
| Text | `text-(--bright-text)` headings and values, `text-(--text)` body, `text-(--text-muted)` labels and hints |
| Border | `border border-(--border-4)` default, `border-(--border-2)` selected or focused |
| Accent | `bg-(--accent)` with `text-black` (never white), `text-(--accent)`, tint `bg-(--accent)/15` |
| Corners | `rounded-pill` buttons, inputs, search bars; `rounded-chip` anything 32px or less; `rounded-3xl` cards; `rounded-4xl` dialogs; `rounded-full` avatars and dots |
| Type | `text-[13px]` controls and rows, `text-xs` hints, `text-sm` card headings and body, `font-medium` buttons, `font-semibold` selected or headings |
| Status | `text-rose-400` / `bg-rose-500` danger, `text-emerald-400` success, `text-amber-400` warning. No other raw colours, no hex |

Never write a colour value: a theme swap changes all 15 tokens (`--bg` `--bg-1` `--bg-2` `--bg-3` `--bg-4` `--text` `--text-muted` `--bright-text` `--border` `--border-2` `--border-3` `--border-4` `--accent` `--accent-2` `--accent-glow`).

**Recipes.** `window.CherriFern.FERN_UI` holds the ready class strings both sites use: `BTN_PRIMARY`, `BTN_SECONDARY`, `BTN_DANGER`, `BTN_ICON`, `INPUT`, `TEXTAREA`, `FIELD_LABEL`, `CARD`, `MENU_ROW`, `ERROR_BANNER`, `COUNT_BADGE`, `ACCENT_TAG`, `MODAL_BACKDROP`, `MODAL_PANEL`. Use them verbatim (`<button className={FERN_UI.BTN_PRIMARY}>`); inside `site="cherri"` the same strings come out squarer. `CHERRI_UI` is Cherri's older, classic look: use it only when asked for that.

Icons are lucide, 16px beside `text-sm`, 14px beside `text-xs`; they are not exported here, so bring lucide or inline SVG. Icon-only buttons need `aria-label` and `title`.

## Redesigning a home screen: start from the built page

`CherriHomePage` and `FernHomePage` are each site's **whole home screen, already built**: browser shell and new tab, the exact markup the site's build renders at 1440x900. Render one to show the screen as it is today. To redesign it, copy its markup and change it:

- `guidelines/docs/homepage-source/cherri-built.md` and `guidelines/docs/homepage-source/fern-built.md`: the flat HTML, real class strings included. It needs this stylesheet and no script; its outer `<div>` already carries the theme, radii and font, so it takes no `SiteFrame`.
- Live parts to drop back in: `Dock`, `Starfield` (Fern); `HomeWidgets`, `Testimonials`, `DotGrid`, `LatencyDisplay` (Cherri). These do go inside a `SiteFrame`.
- Wordmarks are CSS on an empty heading: `<h1 class="home-wordmark ...">` draws "cherri", `<h1 class="home-wordmark-script ...">` draws "fern".
- `CherriHome` and `FernNewTab` are the working new-tab pages without a shell (they take typing and clicks); their source is in `cherri-home.md` and `fern-new-tab.md` beside the built pages.
- `guidelines/docs/design-cherri.md` and `guidelines/docs/design-fern.md`: each site's character, layout and motion rules. Read the one for the site you are changing.

```jsx
const { SiteFrame, Starfield, Dock, FERN_UI } = window.CherriFern;

<SiteFrame site="fern" style={{ height: 800 }}>
  <div className="relative flex min-h-full flex-col items-center justify-center p-6">
    <Starfield />
    <div className="relative flex w-full flex-col items-center gap-8">
      <h1 aria-hidden="true" className="home-wordmark-script h-[1em] text-6xl font-bold text-(--bright-text)" />
      <input className={FERN_UI.INPUT + " max-w-xl"} placeholder="Search" />
      <Dock items={[{ key: "games", label: "Games", icon: <GamesIcon />, onClick: () => {} }]} />
    </div>
  </div>
</SiteFrame>
```

## Where the truth is

`components/bundle.css` (every class and theme), `tokens.css` / `tokens.json`, `components/<Name>/README.md` (usage), `components/index.d.ts` (props), and the `guidelines/docs/` pages above.
