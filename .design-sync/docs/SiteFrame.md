---
category: Setup
---
The wrapper every other component in this system must render inside: it sets one site's theme, corner radii and font on a `<div>` and supplies the router the pages read.

```jsx
const { SiteFrame, FlameHome, FernNewTab } = window.FlameFern;

<SiteFrame site="flame" style={{ height: 800 }}><FlameHome /></SiteFrame>
<SiteFrame site="fern" style={{ height: 800 }}><FernNewTab /></SiteFrame>
```

- `site` picks the look. `"flame"`: theme `flame` (warm near-black, rose accent) and squarer corners (`--radius-pill` .75rem, `--radius-chip` .5rem). `"fern"`: theme `mint`, full pills and larger card radii. Both set in Google Sans Flex, loaded from Google Fonts.
- `theme` overrides the colours with any `[data-theme]` id in `components/bundle.css`: `flame`, `midnight`, `darker`, `forest`, `sunset`, `nord`, `mono`, `light`, `abyss`, `matcha`, `ember`, `glacier`, `void`, `peach`, `synthwave`, `fall`, `christmas`, `winter`, `frost`, `mistletoe`, `candycane`, `mint`. Every theme works on both sites.
- The frame is a containing block: the homepages' `fixed inset-0` layers fill the frame, not the window. Its height defaults to `100vh`; pass `style={{ height }}` to put a homepage inside a mock-up.
- Without it nothing is themed (tokens resolve to the default `flame` values on `:root`, radii to Tailwind's defaults) and `FlameHome` / `FernNewTab` throw, because they call `useNavigate()`.
- Do not nest one inside another: each holds its own router.
- The two built screens, `FlameHomePage` and `FernHomePage`, are the exception: they carry their own frame.
